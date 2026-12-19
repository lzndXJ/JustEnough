import type { OcrResultItem, PaddleOCR } from '@paddleocr/paddleocr-js'
import type { SourceImage } from '../contracts/index.ts'
import type { OcrWord } from './fields.ts'
import { clipBox, imageTiles, rasterTile } from './tiles.ts'

function lineWord({ poly, text, score }: OcrResultItem, raster: HTMLCanvasElement): OcrWord | undefined {
  if (!text.trim() || !Number.isFinite(score)) return
  const xs = poly.map(p => p[0])
  const ys = poly.map(p => p[1])
  const bbox = clipBox({
    x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys),
  }, raster)
  if (!bbox) return
  return {
    text: text.trim(),
    confidence: score * 100,
    ...(score < 0.75 ? { uncertain: true } : {}),
    bbox,
  }
}

// 局部增强只用于低分文字框。复读结果不能缩小原有保护范围，卡片仍要求核对。
async function retryLine(engine: Awaited<ReturnType<typeof PaddleOCR.create>>, bitmap: ImageBitmap, word: OcrWord) {
  const box = clipBox(word.bbox, bitmap)
  if (!box) return word
  const { x0, y0, x1, y1 } = box
  const width = x1 - x0
  const height = y1 - y0
  const scale = Math.min(3, 96 / height, 768 / width)
  const canvas = rasterTile(bitmap, { x: x0, y: y0, width, height }, scale)
  try {
    const ctx = canvas.getContext('2d')!
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const data = pixels.data
    let sum = 0
    for (let i = 0; i < data.length; i += 4) sum += data[i + 1]!
    const dark = sum < 128 * canvas.width * canvas.height
    for (let i = 0; i < data.length; i += 4) {
      const grey = 0.3 * data[i]! + 0.59 * data[i + 1]! + 0.11 * data[i + 2]!
      data[i] = data[i + 1] = data[i + 2] = ((dark ? 255 - grey : grey) - 128) * 1.5 + 128
    }
    ctx.putImageData(pixels, 0, 0)
    const [result] = await engine.predict(canvas, { textDetLimitSideLen: 512, textDetLimitType: 'max' })
    const item = result?.items[0]
    if (result?.items.length === 1 && item && item.score >= 0.85 && item.text.trim().length >= word.text.trim().length) {
      return { ...word, text: item.text.trim(), confidence: item.score * 100 }
    }
    return word
  } finally {
    canvas.width = canvas.height = 0
  }
}

export async function paddleWords(image: SourceImage, signal: AbortSignal) {
  signal.throwIfAborted()
  const base = new URL(import.meta.env.BASE_URL + 'ocr-runtime/', location.origin).href
  const det = 'PP-OCRv6_small_det'
  const rec = 'PP-OCRv6_small_rec'
  let worker: Worker | undefined
  let engine: Awaited<ReturnType<typeof PaddleOCR.create>> | undefined
  let bitmap: ImageBitmap | undefined
  const stop = AbortSignal.any([signal, AbortSignal.timeout(45_000)])
  let cancel: () => void
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(stop.reason)
    stop.addEventListener('abort', cancel, { once: true })
  })

  async function run() {
    // 缺模型时尽早回退，避免先加载 SDK 和创建 Worker。静态站点可能对缺失文件返回首页。
    const probe = AbortSignal.any([stop, AbortSignal.timeout(3_000)])
    await Promise.all([det, rec].map(async name => {
      const response = await fetch(base + name + '.tar', { method: 'HEAD', mode: 'same-origin', signal: probe })
      if (!response.ok || response.headers.get('content-type')?.includes('text/html')
        || response.headers.get('content-length') === '0') throw new Error('OCR_UNAVAILABLE')
    }))
    stop.throwIfAborted()
    const { PaddleOCR } = await import('@paddleocr/paddleocr-js')
    stop.throwIfAborted()
    engine = await PaddleOCR.create({
      textDetectionModelName: det,
      textRecognitionModelName: rec,
      textDetectionModelAsset: { url: base + det + '.tar' },
      textRecognitionModelAsset: { url: base + rec + '.tar' },
      ortOptions: {
        backend: 'wasm', wasmPaths: base,
        numThreads: crossOriginIsolated ? Math.min(3, navigator.hardwareConcurrency || 1) : 1,
      },
      worker: {
        createWorker() {
          stop.throwIfAborted()
          worker = new Worker(base + 'paddle-worker.js', { type: 'module' })
          return worker
        },
      },
    })
    stop.throwIfAborted()
    const decoded = await createImageBitmap(image.file)
    if (stop.aborted) decoded.close()
    stop.throwIfAborted()
    bitmap = decoded
    if (bitmap.width !== image.width || bitmap.height !== image.height) throw new Error('INVALID_SIZE')
    const words: OcrWord[] = []
    for (const tile of imageTiles(image)) {
      const canvas = rasterTile(bitmap, tile.rect)
      try {
        const [result] = await engine.predict(canvas, {
          textDetLimitSideLen: 1024, textDetLimitType: 'max', textRecScoreThresh: 0.35,
        })
        stop.throwIfAborted()
        if (!result) throw new Error('OCR_UNAVAILABLE')
        for (const item of result.items) {
          const word = lineWord(item, canvas)
          if (word) words.push(...tile.restore(word, canvas))
        }
      } finally {
        canvas.width = canvas.height = 0
      }
    }
    let retries = 0
    for (const [index, word] of words.entries()) {
      if (retries >= 2) break
      if (!word.uncertain || word.text.length < 3 || !/[\d\p{Script=Han}]/u.test(word.text)) continue
      retries++
      words[index] = await retryLine(engine, bitmap, word).catch(() => word)
      stop.throwIfAborted()
    }
    return words
  }

  try {
    return await Promise.race([run(), cancelled])
  } finally {
    bitmap?.close()
    // 正常退出让 SDK 释放推理会话；中止或清理失败时直接终止 Worker。
    if (engine && !stop.aborted) {
      try {
        await Promise.race([engine.dispose(), cancelled])
        worker = undefined
      } catch {
        // 清理异常不覆盖原来的识别结果或错误。
      }
    }
    stop.removeEventListener('abort', cancel!)
    worker?.terminate()
  }
}
