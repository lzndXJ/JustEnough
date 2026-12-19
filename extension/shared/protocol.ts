import type { Purpose } from '../../src/contracts/index.ts'

export const PROTOCOL_CHANNEL = 'justenough-edge-v1'
export const CHUNK_BYTE_SIZE = 256 * 1024

export interface OpenImagePayload {
  readonly name: string
  readonly mimeType: string
  readonly suggestedPurpose: Purpose
  readonly queueIndex: number
  readonly queueTotal: number
  readonly hostLabel: string
}

/** Content Script 与页内 iframe 编辑器之间的双向消息契约。 */
export type FrameMessage =
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'JE_READY'
      readonly sessionId: string
    }
  | ({
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'JE_OPEN_IMAGE'
      readonly sessionId: string
      readonly buffer: ArrayBuffer
    } & OpenImagePayload)
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'JE_CONFIRMED'
      readonly sessionId: string
      readonly name: string
      readonly mimeType: 'image/png'
      readonly buffer: ArrayBuffer
    }
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'JE_CANCELLED'
      readonly sessionId: string
    }
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'JE_ERROR'
      readonly sessionId: string
      readonly code: string
      readonly message: string
    }

/** 独立弹窗降级模式下，通过 chrome.runtime.Port 分片传输的消息契约。 */
export type PortMessage =
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'PORT_READY'
      readonly sessionId: string
    }
  | ({
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'PORT_IMAGE_START'
      readonly sessionId: string
      readonly totalChunks: number
      readonly byteLength: number
    } & OpenImagePayload)
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'PORT_IMAGE_CHUNK'
      readonly sessionId: string
      readonly direction: 'request' | 'response'
      readonly index: number
      readonly data: string
    }
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'PORT_RESULT_START'
      readonly sessionId: string
      readonly name: string
      readonly mimeType: 'image/png'
      readonly totalChunks: number
      readonly byteLength: number
    }
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'PORT_RESULT_DONE'
      readonly sessionId: string
      readonly direction: 'request' | 'response'
    }
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'PORT_CANCELLED'
      readonly sessionId: string
    }
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'PORT_ERROR'
      readonly sessionId: string
      readonly code: string
      readonly message: string
    }

/** Content Script / Popup 与 Background Service Worker 之间的轻量控制消息。 */
export type RuntimeControlMessage =
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'REPORT_TAB_STATUS'
      readonly active: boolean
      readonly host: string
    }
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'GET_TAB_HOST'
    }
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'PING_CONTENT'
    }
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'OPEN_WINDOW_SESSION'
      readonly sessionId: string
    }
  | {
      readonly channel: typeof PROTOCOL_CHANNEL
      readonly type: 'CLOSE_WINDOW_SESSION'
      readonly sessionId: string
    }

export interface ContentPingResponse {
  readonly alive: true
  readonly host: string
  readonly protected: boolean
  readonly fileInputCount: number
}

/** 判断消息是否属于 JustEnough 协议且命中预期 sessionId。 */
export function isFrameMessage(data: unknown, expectedSessionId: string): data is FrameMessage {
  if (!data || typeof data !== 'object') return false
  const record = data as Record<string, unknown>
  return record.channel === PROTOCOL_CHANNEL
    && typeof record.type === 'string'
    && record.sessionId === expectedSessionId
}

/** 仅拦截 JustEnough 支持的 JPEG 与 PNG 图片，避免误伤 PDF/压缩包等附件。 */
export function isSupportedImageFile(file: { readonly type: string; readonly name: string }): boolean {
  const mime = file.type.trim().toLowerCase()
  if (mime === 'image/jpeg' || mime === 'image/jpg' || mime === 'image/png') return true
  if (mime && mime !== 'application/octet-stream') return false
  return /\.(?:jpe?g|png)$/i.test(file.name.trim())
}

/** 生成规范、安全且以 .png 结尾的脱敏副本文件名。 */
export function buildSanitizedFileName(originalName: string): string {
  const cleaned = originalName
    .trim()
    .replace(/^.*[\\/]/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
  const withoutExt = cleaned.replace(/\.[^.]+$/, '').replace(/-justenough$/i, '').trim()
  const base = (withoutExt || 'screenshot').slice(0, 64)
  return `${base}-justenough.png`
}

/** 将二进制字节分片为 Base64 字符串，便于经由 chrome.runtime.Port 传输。 */
export function encodeBytesToChunks(bytes: Uint8Array, chunkSize = CHUNK_BYTE_SIZE): string[] {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength))
    let binary = ''
    for (let i = 0; i < slice.length; i += 0x8000) {
      const part = slice.subarray(i, Math.min(i + 0x8000, slice.length))
      binary += String.fromCharCode(...part)
    }
    chunks.push(btoa(binary))
  }
  return chunks
}

/** 将 Base64 分片重组为完整的 Uint8Array 字节缓冲。 */
export function decodeChunksToBytes(chunks: readonly string[], expectedBytes?: number): Uint8Array {
  const decodedParts: Uint8Array[] = []
  let total = 0
  for (const chunk of chunks) {
    const binary = atob(chunk)
    const part = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      part[i] = binary.charCodeAt(i)
    }
    decodedParts.push(part)
    total += part.byteLength
  }
  if (expectedBytes !== undefined && total !== expectedBytes) {
    throw new Error('CHUNK_LENGTH_MISMATCH')
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const part of decodedParts) {
    merged.set(part, offset)
    offset += part.byteLength
  }
  return merged
}
