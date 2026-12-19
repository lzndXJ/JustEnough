import type { CardRow, ConfirmedFile, Rect, SourceImage } from '../contracts/index.ts'

export { encodePng, renderAndVerify, cardRegions } from './png.ts'

export type RenderInput =
  | { readonly mode: 'original'; readonly source: SourceImage; readonly masks: readonly Rect[] }
  | { readonly mode: 'card'; readonly rows: readonly CardRow[] }

/** D 编码后重新解码，校验通过才返回新文件。失败要抛错，不能用原图兜底。 */
export type RenderAndVerify = (input: RenderInput, signal?: AbortSignal, photo?: ImageBitmap) => Promise<File>
export type Download = (file: ConfirmedFile) => void

export interface Preview {
  readonly file: File
  readonly requestId: number
  /** 仅用于当前任务核对已校验文件的字节身份，不写入图片。 */
  readonly sha256: string
}

const downloadable = new WeakSet<File>()

/** 只有当前确认的同一份文件能发起一次下载，失败后由用户重新预览确认。 */
export const download: Download = file => {
  if (!downloadable.delete(file)) throw new Error('UNCONFIRMED_FILE')
  const link = document.createElement('a')
  const url = URL.createObjectURL(file)
  try {
    link.href = url
    link.download = file.name
    link.click()
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
  // 浏览器异步读取下载地址。只表示已发起请求，无法判断用户最终是否保存。
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

function snapshot(input: RenderInput): RenderInput {
  if (input.mode === 'card') {
    const rows = input.rows.map(({ label, text, corrected }) => Object.freeze({ label, text, corrected }))
    return Object.freeze({ mode: 'card', rows: Object.freeze(rows) })
  }
  if (input.mode !== 'original') throw new Error('UNSUPPORTED_MODE')
  const { file, width, height } = input.source
  const source = Object.freeze({ file, width, height })
  const masks = input.masks.map(rect => Object.freeze({ ...rect }))
  return Object.freeze({ mode: 'original', source, masks: Object.freeze(masks) })
}

/** 每个任务一个实例。即使内容相同，也只接受最后一次生成的文件。 */
export function createOutput(renderAndVerify: RenderAndVerify) {
  let serial = 0
  let current: Preview | undefined
  let confirmed: File | undefined
  let pending: AbortController | undefined
  const seen = new WeakSet<File>()

  function invalidate() {
    serial++
    current = undefined
    if (confirmed) downloadable.delete(confirmed)
    confirmed = undefined
    pending?.abort()
    pending = undefined
  }

  async function preview(buildInput: () => RenderInput): Promise<Preview> {
    invalidate()
    const requestId = serial
    const input = snapshot(buildInput())
    const controller = new AbortController()
    pending = controller
    function ensureCurrent() {
      if (requestId !== serial) throw new Error('STALE_PREVIEW')
    }
    try {
      const file = await renderAndVerify(input, controller.signal)
      ensureCurrent()
      if (!(file instanceof File) || !file.size || file.type !== 'image/png' || seen.has(file)
        || (input.mode === 'original' && file === input.source.file)) throw new Error('INVALID_OUTPUT')
      seen.add(file)
      if (!globalThis.crypto?.subtle) throw new Error('DIGEST_UNAVAILABLE')
      const bytes = await file.arrayBuffer()
      ensureCurrent()
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      ensureCurrent()
      const sha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
      current = Object.freeze({ file, requestId, sha256 })
      return current
    } catch (error) {
      ensureCurrent()
      throw error
    } finally {
      if (pending === controller) pending = undefined
    }
  }

  function confirm(shown: Preview): ConfirmedFile {
    if (!current || current !== shown) throw new Error('STALE_PREVIEW')
    const file = current.file
    invalidate()
    confirmed = file
    downloadable.add(file)
    return file as ConfirmedFile
  }

  return { preview, confirm, invalidate }
}
