import type { Rect, SourceImage } from '../contracts/index.ts'
import type { RenderAndVerify } from './index.ts'
import { drawCard } from './card.ts'
import { normalizeCanvasPng } from './structure.ts'

function bounds(rect: Rect, width: number, height: number): Rect {
  const { x, y, width: w, height: h } = rect
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0
    || x + w <= x || y + h <= y || x + w > width || y + h > height) throw new Error('INVALID_RECT')
  const left = Math.floor(x)
  const top = Math.floor(y)
  return { x: left, y: top, width: Math.ceil(x + w) - left, height: Math.ceil(y + h) - top }
}

export async function encodePng(canvas: HTMLCanvasElement, name: string): Promise<File> {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob?.size || blob.type !== 'image/png') throw new Error('ENCODE_FAILED')
  return new File([blob], name, { type: 'image/png' })
}

async function drawOriginal(ctx: CanvasRenderingContext2D, source: SourceImage, regions: readonly Rect[], signal?: AbortSignal) {
  const { file, width, height } = source
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || Math.max(width, height) > 12000 || width * height > 12000000) throw new Error('INVALID_SIZE')
  const masks = regions.map(rect => bounds(rect, width, height))
  if (!masks.length) throw new Error('EMPTY_MASKS')
  ctx.canvas.width = width
  ctx.canvas.height = height
  const original = await createImageBitmap(file)
  try {
    signal?.throwIfAborted()
    if (original.width !== width || original.height !== height) throw new Error('INVALID_SIZE')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(original, 0, 0)
  } finally {
    original.close()
  }
  ctx.fillStyle = '#000'
  for (const region of masks) ctx.fillRect(region.x, region.y, region.width, region.height)
  return masks
}

// 分条读取，避免一张大图再分配两份完整 RGBA 数组。解码结果必须覆盖旧像素，包括透明通道。
function verifyPixels(ctx: CanvasRenderingContext2D, copy: ImageBitmap, masks: readonly Rect[]) {
  const { width, height } = ctx.canvas
  if (copy.width !== width || copy.height !== height) throw new Error('INVALID_SIZE')
  const step = Math.max(1, Math.floor(262144 / width))
  for (let top = 0; top < height; top += step) {
    const rows = Math.min(step, height - top)
    const expected = ctx.getImageData(0, top, width, rows).data
    ctx.clearRect(0, top, width, rows)
    ctx.drawImage(copy, 0, top, width, rows, 0, top, width, rows)
    const actual = ctx.getImageData(0, top, width, rows).data
    for (const mask of masks) {
      const end = Math.min(top + rows, mask.y + mask.height)
      for (let y = Math.max(top, mask.y); y < end; y++) {
        const start = ((y - top) * width + mask.x) * 4
        for (let i = start; i < start + mask.width * 4; i += 4) {
          if (actual[i] || actual[i + 1] || actual[i + 2] || actual[i + 3] !== 255) throw new Error('MASK_FAILED')
        }
      }
    }
    for (let i = 0; i < actual.length; i += 4) {
      if (actual[i + 3] !== 255 || actual[i] !== expected[i]
        || actual[i + 1] !== expected[i + 1] || actual[i + 2] !== expected[i + 2]) {
        throw new Error('PIXEL_MISMATCH')
      }
    }
  }
}

const regions = new WeakMap<File, ReturnType<typeof drawCard>>()
export const cardRegions = (file: File) => regions.get(file)

export const renderAndVerify: RenderAndVerify = async (input, signal, photo) => {
  signal?.throwIfAborted()
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })
  if (!ctx) throw new Error('NO_CANVAS')
  try {
    let masks: readonly Rect[] = []
    let layout: ReturnType<typeof drawCard> | undefined
    if (input.mode === 'card') layout = drawCard(ctx, input.rows, photo)
    else if (input.mode === 'original') masks = await drawOriginal(ctx, input.source, input.masks, signal)
    else throw new Error('UNSUPPORTED_MODE')

    signal?.throwIfAborted()
    const encoded = await encodePng(canvas, input.mode === 'card' ? 'JustEnough-card.png' : 'JustEnough.png')
    signal?.throwIfAborted()
    const output = await normalizeCanvasPng(encoded, canvas.width, canvas.height, signal)
    signal?.throwIfAborted()
    const copy = await createImageBitmap(output)
    try {
      signal?.throwIfAborted()
      verifyPixels(ctx, copy, masks)
      if (layout) regions.set(output, layout)
      return output
    } finally {
      copy.close()
    }
  } finally {
    canvas.width = canvas.height = 0
  }
}
