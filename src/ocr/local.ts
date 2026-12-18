import type { Worker } from 'tesseract.js'
import type { SourceImage } from '../contracts/index.ts'
import type { Recognizer } from './index.ts'
import { extractFields } from './fields.ts'

// 对齐浏览器解码方向。适度放大小字，限制长截图的工作位图大小。
async function rasterize(image: SourceImage, signal: AbortSignal, wide: boolean) {
  const bitmap = await createImageBitmap(image.file)
  try {
    signal.throwIfAborted()
    const { width, height } = bitmap
    if (width !== image.width || height !== image.height) throw new Error('INVALID_SIZE')
    const scale = Math.min(
      Math.max(wide ? 1.32 : 1, 1200 / width), 2, 3600 / Math.max(width, height), Math.sqrt(4_000_000 / (width * height)),
    )
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('NO_CANVAS')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvas
  } finally {
    bitmap.close()
  }
}

// 缺少语言包时，createWorker 无法返回可终止的实例。先检查本地资源，正文仅由引擎下载。
async function checkLanguage(assets: string, code: string, signal: AbortSignal) {
  const response = await fetch(assets + code + '.traineddata.gz', { method: 'HEAD', signal, mode: 'same-origin' })
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
    throw new Error('OCR_UNAVAILABLE')
  }
}

/** 仅在调用时加载识别器。每个任务有单独的 Worker，完成或取消后释放。 */
export const localRecognizer: Recognizer = {
  async recognize(image, signal) {
    signal.throwIfAborted()
    const failure = new AbortController()
    const stop = AbortSignal.any([signal, failure.signal, AbortSignal.timeout(45_000)])
    let worker: Worker | undefined
    let canvas: HTMLCanvasElement | undefined
    let rejectStopped: (reason: unknown) => void
    const stopped = new Promise<never>((_, reject) => { rejectStopped = reject })
    const onStop = () => rejectStopped(stop.reason)
    stop.addEventListener('abort', onStop, { once: true })

    async function run() {
      const { createWorker, OEM, PSM } = await import('tesseract.js')
      stop.throwIfAborted()
      const wide = image.width >= 1.25 * image.height
      canvas = await rasterize(image, stop, wide)
      stop.throwIfAborted()
      const assets = new URL(import.meta.env.BASE_URL + 'ocr-runtime/', window.location.origin).href
      const languages = ['chi_sim', 'eng']
      await Promise.all(languages.map(code => checkLanguage(assets, code, stop)))
      stop.throwIfAborted()
      worker = await createWorker(languages.join('+'), OEM.LSTM_ONLY, {
        workerPath: assets + 'worker.min.js',
        workerBlobURL: false,
        corePath: assets,
        langPath: assets.slice(0, -1),
        cacheMethod: 'none',
        errorHandler: () => failure.abort(new Error('OCR_UNAVAILABLE')),
      })
      if (stop.aborted) {
        await worker.terminate()
        stop.throwIfAborted()
      }
      // 桌面订单的收货地址和付款明细常在不同栏，避免将它们强制拼成一行。
      await worker.setParameters({
        tessedit_pageseg_mode: wide ? PSM.AUTO : PSM.SINGLE_BLOCK,
      })
      stop.throwIfAborted()
      const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false })
      stop.throwIfAborted()
      const lines = (data.blocks ?? []).flatMap(block =>
        block.paragraphs.flatMap(paragraph => paragraph.lines.map(line => line.words)))
      return extractFields(lines, canvas, image)
    }

    try {
      return await Promise.race([run(), stopped])
    } finally {
      stop.removeEventListener('abort', onStop)
      failure.abort()
      if (canvas) canvas.width = canvas.height = 0
      await worker?.terminate()
    }
  },
}
