import type { Rect } from '../contracts/index.ts'
import type { Download, RenderAndVerify } from './index.ts'

function bounds(rect: Rect, width: number, height: number): Rect {
  const { x, y, width: w, height: h } = rect
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0
    || x + w > width || y + h > height) throw new Error('INVALID_RECT')
  const left = Math.floor(x)
  const top = Math.floor(y)
  return { x: left, y: top, width: Math.ceil(x + w) - left, height: Math.ceil(y + h) - top }
}

export function encodePng(canvas: HTMLCanvasElement, name: string): Promise<File> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob?.size) resolve(new File([blob], name, { type: 'image/png' }))
      else reject(new Error('ENCODE_FAILED'))
    }, 'image/png')
  })
}

/** 基础原图路径。编辑器的标记、控件和原图元数据不进入输出。 */
export const renderAndVerify: RenderAndVerify = async input => {
  if (input.mode !== 'original') throw new Error('CARD_NOT_AVAILABLE')
  const { file, width, height } = input.source
  const masks = input.masks.map(rect => bounds(rect, width, height))
  if (!masks.length) throw new Error('EMPTY_MASKS')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('NO_CANVAS')
  const original = await createImageBitmap(file)
  try {
    if (original.width !== width || original.height !== height) throw new Error('INVALID_SIZE')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(original, 0, 0)
  } finally {
    original.close()
  }
  ctx.fillStyle = '#000'
  for (const region of masks) ctx.fillRect(region.x, region.y, region.width, region.height)

  const output = await encodePng(canvas, 'JustEnough.png')
  const copy = await createImageBitmap(output)
  try {
    if (copy.width !== width || copy.height !== height) throw new Error('INVALID_SIZE')
    // 直接读取文件中的 RGBA，避免透明像素与原有黑框叠加后通过校验。
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(copy, 0, 0)
    for (const region of masks) {
      const { data } = ctx.getImageData(region.x, region.y, region.width, region.height)
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] || data[i + 1] || data[i + 2] || data[i + 3] !== 255) throw new Error('MASK_FAILED')
      }
    }
  } finally {
    copy.close()
  }
  return output
}

export const download: Download = file => {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = file.name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000)
}
