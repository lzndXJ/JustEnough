import type { ConfirmedFile } from '../contracts/index.ts'

export type AndroidAction = 'save' | 'share'

export interface AndroidPort {
  onmessage: ((event: MessageEvent<string | ArrayBuffer>) => void) | null
  postMessage(data: string | ArrayBuffer): void
}

interface NativeBridge {
  postMessage(data: string): void
}

const chunkSize = 256 * 1024
const maxInput = 15 * 1024 * 1024
const timeout = 30_000

// 原生 OCR 和 PNG 交付均逐片确认。只发送当前片，避免把整个文件复制到 JS 堆。
export async function androidFrame(file: File, id: number, offset: number) {
  const bytes = await file.slice(offset, offset + chunkSize).arrayBuffer()
  const frame = new ArrayBuffer(8 + bytes.byteLength)
  const header = new DataView(frame)
  header.setInt32(0, id)
  header.setInt32(4, offset)
  new Uint8Array(frame, 8).set(new Uint8Array(bytes))
  return frame
}

// 旧版系统 WebView 不支持 ArrayBuffer WebMessage 时，仅将单个 256 KiB 分块编码为短时帧，不拼接整图 Base64。
export function encodeFrame(frame: ArrayBuffer): string {
  const view = new Uint8Array(frame)
  let binary = ''
  for (let i = 0; i < view.length; i += 8192) {
    binary += String.fromCharCode(...view.subarray(i, i + 8192))
  }
  return 'B:' + btoa(binary)
}

export function decodeFrame(encoded: string): ArrayBuffer {
  const binary = atob(encoded.slice(2))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

export function isAndroidPage() {
  return typeof window !== 'undefined' && window === window.top && globalThis.location?.origin === 'https://appassets.androidplatform.net'
}

export function androidPort() {
  if (!isAndroidPage()) return
  const win = window as Window & { JustEnoughAndroid?: AndroidPort; JustEnoughNative?: NativeBridge }
  if (win.JustEnoughAndroid) return win.JustEnoughAndroid
  const native = win.JustEnoughNative
  if (!native) return
  const fallback: AndroidPort = {
    onmessage: null,
    postMessage(data) {
      native.postMessage(typeof data === 'string' ? data : encodeFrame(data))
    },
  }
  win.JustEnoughAndroid = fallback
  return fallback
}

interface Handlers {
  canImport(): boolean
  importing(active: boolean): void
  load(file: File): void
  error(message: string): void
  back(): boolean
}

interface Incoming {
  id: number
  parts: ArrayBuffer[]
  size: number
}

interface Outgoing {
  id: number
  file: ConfirmedFile
  offset: number
  binary: boolean
  phase: 'waiting' | 'reading' | 'committing'
  resolve(): void
  reject(reason: Error): void
}

// 系统分享传入负编号，确认后的 PNG 传出正编号。每个二进制块以大端 int32 编号和偏移开头。
export function connectAndroid(port: AndroidPort, handlers: Handlers) {
  let serial = 0
  let input: Incoming | undefined
  let output: Outgoing | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  function post(type: string, id = 0, detail = {}) {
    port.postMessage(JSON.stringify({ type, id, ...detail }))
  }

  function cancel() {
    clearTimeout(timer)
    const id = input?.id ?? output?.id
    if (input) handlers.importing(false)
    input = undefined
    output?.reject(new Error('ANDROID_TRANSFER_FAILED'))
    output = undefined
    if (id) post('cancel', id)
  }

  function fail() {
    if (input) handlers.error('读取相册图片失败，请重新分享一张不超过 15 MB 的 JPEG 或 PNG。')
    cancel()
  }

  function armTimeout() {
    clearTimeout(timer)
    timer = setTimeout(fail, timeout)
  }

  function requestChunk(task: Incoming) {
    armTimeout()
    post('next', task.id, { offset: task.size })
  }

  function receive(frame: ArrayBuffer) {
    if (!input || frame.byteLength < 4) return
    const header = new DataView(frame)
    if (header.getInt32(0) !== input.id) return
    const length = frame.byteLength - 8
    if (length <= 0 || length > chunkSize || header.getInt32(4) !== input.size
      || input.size + length > maxInput) return fail()
    input.parts.push(frame.slice(8))
    input.size += length
    requestChunk(input)
  }

  async function sendNext(task: Outgoing) {
    if (task.offset === task.file.size) {
      task.phase = 'committing'
      post('commit', task.id)
      return
    }
    task.phase = 'reading'
    const frame = await androidFrame(task.file, task.id, task.offset)
    if (output !== task) return
    task.offset += frame.byteLength - 8
    task.phase = 'waiting'
    port.postMessage(task.binary ? frame : encodeFrame(frame))
  }

  function control(message: string) {
    const { type, id, offset, size, binary }: {
      type: string; id: number; offset?: number; size?: number; binary?: boolean
    } = JSON.parse(message)
    if (type === 'back') {
      if (input) cancel()
      else if (!output && !handlers.back()) post('exit')
      return
    }
    if (!Number.isSafeInteger(id) || !id) return
    if (type === 'import' && id < 0) {
      if (input) cancel()
      if (output || !handlers.canImport()) {
        post('cancel', id)
        handlers.error('请先完成当前操作，再从相册分享图片。')
        return
      }
      input = { id, parts: [], size: 0 }
      handlers.importing(true)
      requestChunk(input)
    } else if (input?.id === id) {
      if (type !== 'end' || !input.size || size !== input.size) return fail()
      clearTimeout(timer)
      const parts = input.parts
      input = undefined
      handlers.importing(false)
      const png = new Uint8Array(parts[0]!)[0] === 0x89
      handlers.load(new File(parts, png ? '相册图片.png' : '相册图片.jpg', { type: png ? 'image/png' : 'image/jpeg' }))
    } else if (output?.id === id) {
      const task = output
      if (type === 'ack' && task.phase === 'waiting' && offset === task.offset) {
        if (binary === false) task.binary = false
        armTimeout()
        void sendNext(task).catch(() => { if (output === task) fail() })
      } else if (type === 'done' && task.phase === 'committing') {
        clearTimeout(timer)
        output = undefined
        task.resolve()
      } else fail()
    }
  }

  port.onmessage = event => {
    try {
      if (event.data instanceof ArrayBuffer) receive(event.data)
      else if (event.data.startsWith('B:')) receive(decodeFrame(event.data))
      else control(event.data)
    } catch {
      fail()
    }
  }
  post('ready')

  return {
    deliver(action: AndroidAction, file: ConfirmedFile, sha256: string) {
      return new Promise<void>((resolve, reject) => {
        if (input || output || !port.onmessage || !file.size || file.type !== 'image/png'
          || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('ANDROID_TRANSFER_UNAVAILABLE')
        output = { id: ++serial, file, offset: 0, binary: true, phase: 'waiting', resolve, reject }
        armTimeout()
        try {
          post('begin', output.id, { action, size: file.size, sha256 })
        } catch {
          fail()
        }
      })
    },
    close() {
      port.onmessage = null
      cancel()
    },
  }
}

export type AndroidBridge = ReturnType<typeof connectAndroid>
