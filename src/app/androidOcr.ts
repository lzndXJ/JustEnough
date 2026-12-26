import type { SourceImage } from '../contracts/index.ts'
import { extractFields, layoutLines, tesseractRecognizer, type OcrWord, type Recognizer } from '../ocr/index.ts'
import { androidFrame, encodeFrame, isAndroidPage, type AndroidPort } from './android.ts'

let serial = 0
const running = new WeakMap<AndroidPort, AbortController>()

export function androidOcrPort() {
  if (!isAndroidPage()) return
  const port = (window as Window & { JustEnoughOcr?: AndroidPort }).JustEnoughOcr
  return typeof port?.postMessage === 'function' ? port : undefined
}

// 选用途期间仅预热模型，不发图片。旧版本没有独立端口，仍走原来的本地流程。
export function prepareAndroidOcr(type: 'warmup' | 'release') {
  try {
    androidOcrPort()?.postMessage(JSON.stringify({ type, id: 0 }))
  } catch {
    // 预热失败不影响选图，正式识别时再尝试初始化。
  }
}

type Message = Record<string, unknown>

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('REVIEW_FIELD')
}

function record(value: unknown): value is Message {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// 只接收原图像素坐标。不得跳过错位框、截断越界框或让原生数据直接指定字段种类。
function checkedWords(message: Message, image: SourceImage): OcrWord[] {
  if (message.width !== image.width || message.height !== image.height) throw new Error('INVALID_SIZE')
  check(Array.isArray(message.words) && message.words.length <= 18_000)
  return message.words.map((word): OcrWord => {
    check(record(word) && record(word.bbox))
    const { text, confidence, uncertain } = word
    const { x0, y0, x1, y1 } = word.bbox
    check(typeof text === 'string' && text.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text))
    check(typeof confidence === 'number' && confidence >= 0 && confidence <= 100)
    check(uncertain === undefined || typeof uncertain === 'boolean')
    check(typeof x0 === 'number' && typeof x1 === 'number' && 0 <= x0 && x0 < x1 && x1 <= image.width)
    check(typeof y0 === 'number' && typeof y1 === 'number' && 0 <= y0 && y0 < y1 && y1 <= image.height)
    return {
      text: text.trim(), confidence, bbox: { x0, x1, y0, y1 },
      ...((uncertain || confidence < 75) && { uncertain: true }),
    }
  })
}

type Stats = Record<string, number | boolean>

function captureMetrics(stats: Stats, message: Message) {
  if (message.debug !== true) return
  stats.debug = true
  const metrics = message.metrics
  if (!record(metrics)) return
  // 禁止复制整条响应或打印原始错误，调试包也只允许约定的数值及布尔项。
  for (const key of ['readMs', 'decodeMs', 'loadMs', 'initMs', 'preprocessMs', 'detMs', 'recMs', 'retryMs',
    'mergeMs', 'nativeMs', 'tiles', 'boxes', 'threads']) {
    const value = metrics[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) stats[key] = value
  }
  if (typeof metrics.reused === 'boolean') stats.reused = metrics.reused
}

type Progress = (state: string) => void

function nativeWords(
  port: AndroidPort, image: SourceImage, stop: AbortSignal, progress: Progress, stats: Stats,
): Promise<OcrWord[]> {
  const { file, width, height } = image
  const id = ++serial
  stop.throwIfAborted()
  check(id <= 0x7fffffff && file.size > 0)
  return new Promise((resolve, reject) => {
    let offset = 0
    let binary: boolean | undefined
    let reading = false
    let finished = false

    function finish() {
      finished = true
      stop.removeEventListener('abort', abort)
      port.onmessage = null
    }

    function fail(reason: unknown, unavailable = false) {
      if (finished) return
      finish()
      if (unavailable) resolve([])
      else reject(reason)
      try {
        port.postMessage(JSON.stringify({ type: 'cancel', id }))
      } catch {
        // 端口已关闭。
      }
    }

    function abort() {
      fail(stop.reason)
    }

    function transmit(data: string | ArrayBuffer) {
      try {
        port.postMessage(data)
      } catch {
        fail(undefined, true)
      }
    }

    async function sendNext() {
      reading = true
      const start = performance.now()
      const frame = await androidFrame(file, id, offset)
      if (finished) return
      stats.fileReadMs = Number(stats.fileReadMs ?? 0) + performance.now() - start
      check(frame.byteLength > 8 && offset + frame.byteLength - 8 <= file.size)
      offset += frame.byteLength - 8
      reading = false
      transmit(binary ? frame : encodeFrame(frame))
    }

    port.onmessage = ({ data }) => {
      if (finished) return
      try {
        check(typeof data === 'string' && data.length <= 4 * 1024 * 1024)
        const message: unknown = JSON.parse(data)
        check(record(message) && Number.isInteger(message.id))
        if (message.id !== id) return
        captureMetrics(stats, message)
        if (message.type === 'ack') {
          check(!reading && offset < file.size && message.offset === offset)
          if (offset === 0) {
            check(typeof message.binary === 'boolean')
            binary = message.binary
          } else check(message.binary === undefined || message.binary === binary)
          void sendNext().catch(fail)
          return
        }
        if (message.type === 'error') {
          check(message.code === 'UNAVAILABLE' || message.code === 'INVALID_SIZE' || message.code === 'CANCELLED')
          finish()
          if (message.code === 'UNAVAILABLE') resolve([])
          else reject(new Error(message.code === 'INVALID_SIZE' ? 'INVALID_SIZE' : 'OCR_CANCELLED'))
          return
        }
        check(!reading && offset === file.size)
        if (message.type === 'progress') {
          const { stage, part, total } = message
          check(stage === 'prepare' || stage === 'detect' || stage === 'recognize')
          check(typeof total === 'number' && Number.isSafeInteger(total) && total <= 6)
          check(typeof part === 'number' && Number.isInteger(part) && part >= 1 && part <= total)
          const title = { prepare: '正在准备识别引擎', detect: '正在检测订单文字', recognize: '正在识别文字内容' }[stage]
          progress(total > 1 ? title + ' · 第 ' + part + ' / ' + total + ' 部分' : title)
          return
        }
        check(message.type === 'result')
        const words = checkedWords(message, image)
        finish()
        resolve(words)
      } catch (cause) {
        fail(cause)
      }
    }
    stop.addEventListener('abort', abort, { once: true })
    transmit(JSON.stringify({ type: 'start', id, width, height, size: file.size }))
  })
}

/** 原生与备用整图引擎共用一次时限。换图时终止旧传输、推理或回退。 */
export function createAndroidRecognizer(port: AndroidPort, progress: Progress): Recognizer {
  return {
    async recognize(image, signal) {
      signal.throwIfAborted()
      running.get(port)?.abort()
      const current = new AbortController()
      running.set(port, current)
      const stop = AbortSignal.any([signal, current.signal, AbortSignal.timeout(45_000)])
      const start = performance.now()
      const stats: Stats = { width: image.width, height: image.height, fallback: false }
      try {
        progress('正在准备识别引擎')
        const words = await nativeWords(port, image, stop, progress, stats)
        stop.throwIfAborted()
        const received = performance.now()
        if (typeof stats.nativeMs === 'number') {
          stats.bridgeMs = Math.max(0, received - start - stats.nativeMs - Number(stats.fileReadMs ?? 0))
        }
        if (words.length) {
          progress('正在分析隐私信息')
          const fields = extractFields(layoutLines(words), image)
          stats.extractMs = performance.now() - received
          stop.throwIfAborted()
          if (fields.length) return fields
        }
        // 原生不可用或没有有效字段才运行备用引擎，不再重复调用 WebView PaddleOCR。
        progress('正在使用备用引擎识别')
        stats.fallback = true
        const fallback = performance.now()
        try {
          const fields = await tesseractRecognizer.recognize(image, stop)
          stop.throwIfAborted()
          return fields
        } finally {
          stats.tesseractMs = performance.now() - fallback
        }
      } finally {
        if (running.get(port) === current) running.delete(port)
        if (stats.debug) console.debug('JustEnough OCR', JSON.stringify({
          ...stats, totalMs: performance.now() - start, engine: stats.fallback ? 'tesseract' : 'native',
        }))
      }
    },
  }
}
