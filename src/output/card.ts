import type { CardRow } from '../contracts/index.ts'

const width = 960
const maxHeight = 12000
const family = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
const labelFont = '500 30px ' + family
const valueFont = '600 36px ' + family
const ink = '#20211e'
const muted = '#565953'
const lineHeight = 54
const maxTextLength = 12000

// 按字素而非 UTF-16 码元换行。保留完整内容，超出单张图片预算时拒绝生成。
function wrap(ctx: CanvasRenderingContext2D, value: string, font: string, available: number) {
  if (typeof value !== 'string' || !value.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) {
    throw new Error('INVALID_CARD')
  }
  if (value.length > maxTextLength) throw new Error('CARD_TOO_LARGE')
  ctx.font = font
  const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
  const lines: string[] = []
  let line = ''
  for (const { segment } of segmenter.segment(value)) {
    const next = line + segment
    if (ctx.measureText(next).width <= available) {
      line = next
      continue
    }
    if (!line || ctx.measureText(segment).width > available) throw new Error('INVALID_CARD')
    lines.push(line)
    line = segment
    if (lines.length * lineHeight > maxHeight) throw new Error('CARD_TOO_LARGE')
  }
  lines.push(line)
  return lines
}

/** 只从获准的展示行和独立裁片排版，不读取原图、未选字段或界面 DOM。 */
export function drawCard(ctx: CanvasRenderingContext2D, rows: readonly CardRow[], photo?: ImageBitmap) {
  if (!rows.length) throw new Error('EMPTY_CARD')
  const header = 156
  const footer = 126
  const photoHeight = photo ? 232 : 0
  let bottom = header + photoHeight
  const layout = rows.map(({ label, text, corrected }) => {
    if (typeof corrected !== 'boolean') throw new Error('INVALID_CARD')
    const labels = wrap(ctx, label, labelFont, 190)
    const lines = wrap(ctx, text, valueFont, 600)
    const top = bottom
    const height = Math.max(lines.length, labels.length + Number(corrected)) * lineHeight + 62
    bottom += height
    if (bottom + footer > maxHeight) throw new Error('CARD_TOO_LARGE')
    return { labels, lines, corrected, top, height }
  })

  ctx.canvas.width = width
  ctx.canvas.height = bottom + footer
  const rect = (x: number, y: number, w: number, h: number, radius: number, color: string) => {
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, radius)
    ctx.fill()
  }
  const text = (value: string, x: number, y: number, font: string, color: string) => {
    ctx.font = font
    ctx.fillStyle = color
    const box = ctx.measureText(value)
    const left = Math.floor(x - box.actualBoundingBoxLeft)
    const right = Math.ceil(x + box.actualBoundingBoxRight)
    const top = Math.floor(y - box.actualBoundingBoxAscent)
    const end = Math.ceil(y + box.actualBoundingBoxDescent)
    if (left < 0 || right > width || top < 0 || end > ctx.canvas.height || end - top > lineHeight) {
      throw new Error('INVALID_CARD')
    }
    ctx.fillText(value, x, y)
    // 每处文字下方均为纯色。确认文字实际落笔，避免来源标记等静默缺失。
    if (!value.trim()) return
    if (right <= left || end <= top) throw new Error('INVALID_CARD')
    const pixels = ctx.getImageData(left - 1, top - 1, right - left + 2, end - top + 2).data
    const colors = new Uint32Array(pixels.buffer)
    if (!colors.some(pixel => pixel !== colors[0])) throw new Error('CARD_TEXT_MISSING')
  }

  ctx.textBaseline = 'middle'
  ctx.direction = 'ltr'
  rect(0, 0, width, ctx.canvas.height, 0, '#efefeb')
  rect(28, 28, width - 56, bottom + footer - 56, 28, '#ffffff')
  rect(28, 28, width - 56, header - 28, 28, ink)
  rect(28, header - 32, width - 56, 32, 0, ink)
  rect(76, 61, 60, 60, 12, '#ffda48')
  text('J', 94, 94, 'bold 48px Georgia, serif', ink)
  text('JustEnough', 156, 94, 'bold 38px Arial, sans-serif', '#ffffff')
  ctx.textAlign = 'right'
  text('订单信息卡', 884, 93, '600 34px ' + family, '#ffffff')
  ctx.textAlign = 'left'

  if (photo) {
    const scale = Math.min(600 / photo.width, 184 / photo.height)
    const w = photo.width * scale
    const h = photo.height * scale
    text('商品照片', 76, header + photoHeight / 2, labelFont, muted)
    ctx.drawImage(photo, 284, header + (photoHeight - h) / 2, w, h)
  }

  for (const { labels, lines, corrected, top, height } of layout) {
    if (top > header) rect(76, top - 1, 808, 2, 0, '#e7e8e4')
    const labelY = top + (height - (labels.length - 1 + Number(corrected)) * lineHeight) / 2
    const valueY = top + (height - (lines.length - 1) * lineHeight) / 2
    labels.forEach((label, i) => text(label, 76, labelY + i * lineHeight, labelFont, muted))
    lines.forEach((line, i) => text(line, 284, valueY + i * lineHeight, valueFont, ink))
    if (corrected) {
      const y = labelY + labels.length * lineHeight
      rect(76, y - 22, 128, 44, 8, '#fff0bf')
      text('人工修正', 92, y, '600 24px ' + family, '#704700')
    }
  }
  ctx.strokeStyle = '#c5c8bf'
  ctx.lineWidth = 2
  ctx.setLineDash([8, 8])
  ctx.beginPath()
  ctx.moveTo(76, bottom)
  ctx.lineTo(884, bottom)
  ctx.stroke()
  text('信息整理，非正式凭证', 76, bottom + 48, '500 28px ' + family, muted)
  ctx.textAlign = 'right'
  text(rows.length + ' 项', 884, bottom + 48, '500 28px ' + family, muted)
  // 与成图共用换行结果，返回相对坐标用于点击，绝不写入 PNG。
  const regions = layout.map(({ top, height }) => ({ top, height }))
  if (photo) regions.unshift({ top: header, height: photoHeight })
  return regions.map(({ top, height }) => ({ top: top / ctx.canvas.height, height: height / ctx.canvas.height }))
}
