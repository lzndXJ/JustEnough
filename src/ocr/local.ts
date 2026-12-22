import type { Worker } from 'tesseract.js'
import type { Rect, SourceImage } from '../contracts/index.ts'
import type { Recognizer } from './index.ts'
import { isExtensionProtocol, probeOcrAsset, resolveOcrRuntimeBase } from './assets.ts'
import { imageTiles, rasterTile } from './tiles.ts'
import { layoutLines } from './layout.ts'
import { paddleWords } from './paddle.ts'
import { extractFields, extractRegionFields, type OcrWord } from './fields.ts'

const REGION_PAD_PX = 16
const REGION_DEBOUNCE_MS = 250

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      window.clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

// 裁剪指定遮挡区域，四周补充纯白留白并适度放大小块文字以提升局部识别准确率。
async function rasterizeRegion(image: SourceImage, region: Rect, signal: AbortSignal) {
  const bitmap = await createImageBitmap(image.file)
  try {
    signal.throwIfAborted()
    const { width, height } = bitmap
    if (width !== image.width || height !== image.height) throw new Error('INVALID_SIZE')
    const sx = Math.max(0, Math.min(width - 1, Math.floor(region.x)))
    const sy = Math.max(0, Math.min(height - 1, Math.floor(region.y)))
    const sw = Math.max(1, Math.min(width - sx, Math.ceil(region.x + region.width) - sx))
    const sh = Math.max(1, Math.min(height - sy, Math.ceil(region.y + region.height) - sy))
    const targetScale = Math.max(1, Math.min(3, 480 / Math.max(sw, 1), 96 / Math.max(sh, 1)))
    const scale = Math.min(
      targetScale,
      2400 / Math.max(sw, sh),
      Math.sqrt(1_500_000 / Math.max(1, sw * sh)),
    )
    const contentWidth = Math.max(1, Math.round(sw * scale))
    const contentHeight = Math.max(1, Math.round(sh * scale))
    const canvas = document.createElement('canvas')
    canvas.width = contentWidth + REGION_PAD_PX * 2
    canvas.height = contentHeight + REGION_PAD_PX * 2
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('NO_CANVAS')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, sx, sy, sw, sh, REGION_PAD_PX, REGION_PAD_PX, contentWidth, contentHeight)
    return {
      canvas,
      clamped: { x: sx, y: sy, width: sw, height: sh },
    }
  } finally {
    bitmap.close()
  }
}

// 缺少语言包时，createWorker 无法返回可终止的实例。先检查本地资源，正文仅由引擎下载。
async function checkLanguage(assets: string, code: string, signal: AbortSignal) {
  await probeOcrAsset(assets + code + '.traineddata.gz', signal)
}

/** 仅在调用时加载识别器。每个任务有单独的 Worker，完成或取消后释放。 */
export const tesseractRecognizer: Recognizer = {
  async recognize(image, signal) {
    signal.throwIfAborted()
    const failure = new AbortController()
    const stop = AbortSignal.any([signal, failure.signal, AbortSignal.timeout(45_000)])
    let worker: Worker | undefined
    let bitmap: ImageBitmap | undefined
    let rejectStopped: (reason: unknown) => void
    const stopped = new Promise<never>((_, reject) => { rejectStopped = reject })
    const onStop = () => rejectStopped(stop.reason)
    stop.addEventListener('abort', onStop, { once: true })

    async function run() {
      const { createWorker, OEM, PSM } = await import('tesseract.js')
      stop.throwIfAborted()
      // 横向和方形订单常有左右分栏，纵向长图保留单栏识别。
      const autoLayout = image.width >= image.height
      const decoded = await createImageBitmap(image.file)
      if (stop.aborted) decoded.close()
      stop.throwIfAborted()
      bitmap = decoded
      if (bitmap.width !== image.width || bitmap.height !== image.height) throw new Error('INVALID_SIZE')
      const assets = resolveOcrRuntimeBase()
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
      await worker.setParameters({
        tessedit_pageseg_mode: autoLayout ? PSM.AUTO : PSM.SINGLE_BLOCK,
      })
      stop.throwIfAborted()
      const lines: OcrWord[][] = []
      for (const tile of imageTiles(image)) {
        const scale = Math.min(2, Math.max(autoLayout ? 1.32 : 1, 1200 / tile.rect.width))
        const canvas = rasterTile(bitmap, tile.rect, scale)
        try {
          const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false })
          stop.throwIfAborted()
          for (const block of data.blocks ?? []) {
            for (const line of block.paragraphs.flatMap(p => p.lines)) {
              const words = line.words.flatMap(word => tile.restore(word, canvas))
              if (words.length) lines.push(words)
            }
          }
        } finally {
          canvas.width = canvas.height = 0
        }
      }
      return extractFields(lines, image)
    }

    try {
      return await Promise.race([run(), stopped])
    } finally {
      stop.removeEventListener('abort', onStop)
      failure.abort()
      bitmap?.close()
      await worker?.terminate()
    }
  },

  async recognizeRegion(image, rect, maskId, signal) {
    signal.throwIfAborted()
    const failure = new AbortController()
    const stop = AbortSignal.any([signal, failure.signal, AbortSignal.timeout(30_000)])
    let worker: Worker | undefined
    let canvas: HTMLCanvasElement | undefined
    let rejectStopped: (reason: unknown) => void
    const stopped = new Promise<never>((_, reject) => { rejectStopped = reject })
    const onStop = () => rejectStopped(stop.reason)
    stop.addEventListener('abort', onStop, { once: true })

    async function run() {
      // 短暂防抖：避免键盘连续微调、反复缩放或立即撤销时频繁创建 WASM Worker。
      await waitAbortable(REGION_DEBOUNCE_MS, stop)
      const { createWorker, OEM, PSM } = await import('tesseract.js')
      stop.throwIfAborted()
      const cropped = await rasterizeRegion(image, rect, stop)
      canvas = cropped.canvas
      stop.throwIfAborted()
      const assets = resolveOcrRuntimeBase()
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
      const narrow = cropped.clamped.width > 4 * cropped.clamped.height
      await worker.setParameters({ tessedit_pageseg_mode: narrow ? PSM.SINGLE_LINE : PSM.AUTO })
      stop.throwIfAborted()
      const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false })
      stop.throwIfAborted()
      const lines = (data.blocks ?? []).flatMap(block =>
        block.paragraphs.flatMap(paragraph => paragraph.lines.map(line => line.words)))
      return extractRegionFields(lines, canvas, cropped.clamped, image, maskId, REGION_PAD_PX)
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

/** 判断是否为移动端网页或低内存设备，优先分流至体积更小的本地 Tesseract.js。 */
export function preferTesseract(
  origin = globalThis.location?.origin,
  nav = globalThis.navigator as (Navigator & {
    readonly userAgentData?: { readonly mobile?: boolean }
    readonly deviceMemory?: number
  }) | undefined,
): boolean {
  // Android 安装包已随 APK 离线内置 PaddleOCR 模型与运行时，按技术方案优先使用 PaddleOCR，满足回退条件时再改用 Tesseract.js。
  if (origin === 'https://appassets.androidplatform.net') return false
  if (!nav) return false
  if (nav.userAgentData?.mobile === true) return true
  const ua = nav.userAgent || ''
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true
  // iPadOS Safari 默认上报桌面端 UA，需结合多点触控点数识别。
  if (/Macintosh/i.test(ua) && nav.maxTouchPoints > 1) return true
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4) return true
  return false
}

export const localRecognizer: Recognizer = {
  async recognize(image, signal) {
    signal.throwIfAborted()
    // 当前 Paddle SDK 的 OpenCV 绑定依赖动态代码生成，MV3 扩展内直接用本地 Tesseract。
    if (import.meta.env?.MODE === 'extension' || isExtensionProtocol(globalThis.location?.protocol)) {
      return tesseractRecognizer.recognize(image, signal)
    }
    // 移动端或低内存设备跳过约 64.5 MB 的 PaddleOCR，直接调用内置 Tesseract.js（约 8.2 MB）。
    if (preferTesseract()) {
      return tesseractRecognizer.recognize(image, signal)
    }
    // 两个整图引擎共用一次超时预算，回退不重新计时。
    const stop = AbortSignal.any([signal, AbortSignal.timeout(45_000)])
    try {
      const words = await paddleWords(image, stop)
      stop.throwIfAborted()
      const fields = extractFields(layoutLines(words), image)
      if (fields.length) return fields
    } catch (error) {
      stop.throwIfAborted()
      if (error instanceof Error && error.message === 'INVALID_SIZE') throw error
    }
    return tesseractRecognizer.recognize(image, stop)
  },
  recognizeRegion: tesseractRecognizer.recognizeRegion!,
}
