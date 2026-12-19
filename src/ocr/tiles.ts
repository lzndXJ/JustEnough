import type { Rect } from '../contracts/index.ts'
import type { OcrWord } from './fields.ts'

type Size = Pick<Rect, 'width' | 'height'>

// 每个分片两侧保留上下文，按文字中心归属去重，避免按内容去掉不同位置的同值字段。
export function imageTiles({ width, height }: Size) {
  const vertical = height >= width
  const length = Math.max(width, height)
  const count = length > 3000 ? Math.ceil(length / 2200) : 1
  const overlap = vertical ? 128 : 320
  return Array.from({ length: count }, (_, i) => {
    const start = Math.floor(i * length / count)
    const end = Math.floor((i + 1) * length / count)
    const from = Math.max(0, start - overlap)
    const size = Math.min(length, end + overlap) - from
    const rect = vertical ? { x: 0, y: from, width, height: size } : { x: from, y: 0, width: size, height }

    function restore(word: OcrWord, raster: Size): OcrWord[] {
      const sx = rect.width / raster.width
      const sy = rect.height / raster.height
      const box = word.bbox
      const x0 = rect.x + box.x0 * sx
      const x1 = rect.x + box.x1 * sx
      const y0 = rect.y + box.y0 * sy
      const y1 = rect.y + box.y1 * sy
      const center = vertical ? (y0 + y1) / 2 : (x0 + x1) / 2
      if (center < start || center >= end) return []
      return [{ ...word, bbox: { x0, x1, y0, y1 } }]
    }
    return { rect, restore }
  })
}

export function rasterTile(bitmap: ImageBitmap, rect: Rect, scale = 1) {
  const { x, y, width, height } = rect
  const ratio = Math.min(scale, 3600 / Math.max(width, height), Math.sqrt(4_000_000 / (width * height)))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * ratio))
  canvas.height = Math.max(1, Math.round(height * ratio))
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('NO_CANVAS')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, x, y, width, height, 0, 0, canvas.width, canvas.height)
  return canvas
}
