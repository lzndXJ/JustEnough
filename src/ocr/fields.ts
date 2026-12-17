import type { Field, FieldKind, Rect } from '../contracts/index.ts'

/** 与识别引擎解耦，坐标使用送入 OCR 的位图像素。 */
export interface OcrWord {
  readonly text: string
  readonly confidence: number
  readonly bbox: { x0: number; y0: number; x1: number; y1: number }
}

type Size = { width: number; height: number }
type Kind = Extract<FieldKind, 'phone' | 'order_id' | 'recipient' | 'address'>
type Candidate = { kind: Kind; value: string; start: number; end: number; review: boolean }

const phone = /(?<![a-zA-Z0-9])(?:\+?86-?)?1[3-9]\d-?\d{4}-?\d{4}(?![a-zA-Z0-9])/g
const order = /(?:订单编号|订单号码|订单号|订单ID|交易单号|交易号|OrderID|OrderNo\.?)[:#]?([a-z0-9][a-z0-9-]{5,39})(?![a-z0-9-])/gi
const recipient = /(?:收件人|收货人|联系人|姓名)(?:姓名)?[:：]?([\p{Script=Han}·]{2,8}?)(?=电话|联系|手机|收货地址|地址|[+0-9,，(（]|$)/gu
const address = /(?:收货地址|收件地址|配送地址|送货地址|详细地址|地址):?(.+?)(?=订单编号|订单号|联系电话|手机号码|收件人|$)/g

function candidates(text: string): Candidate[] {
  const result: Candidate[] = []
  function add(kind: Kind, start: number, raw: string, review = false) {
    const value = kind === 'phone' ? raw.replaceAll('-', '').slice(-11) : raw
    result.push({ kind, start, end: start + raw.length, value, review })
  }

  for (const match of text.matchAll(order)) {
    const value = match[1]!
    if (value.replace(/\D/g, '').length < 4) continue
    add('order_id', match.index + match[0].length - value.length, value)
  }
  for (const match of text.matchAll(phone)) {
    // 11 位订单号也可能长得像手机号，优先采信同一位置的订单标签。
    if (result.some(item => match.index >= item.start && match.index < item.end)) continue
    add('phone', match.index, match[0])
  }
  for (const match of text.matchAll(recipient)) {
    const value = match[1]!
    if (/^(?:手机|电话|地址|信息|姓名)/.test(value)) continue
    add('recipient', match.index + match[0].length - value.length, value, value.length > 5)
  }
  for (const match of text.matchAll(address)) {
    const value = match[1]!
    // 地址截断、乱码或缺乏地名线索时，仅给出核对提示。
    const review = value.length < 5 || !/[省市区县乡镇街路村]/.test(value)
      || /[=�…]|\.{2}|[省市区县街路村]$/.test(value)
    add('address', match.index + match[0].length - value.length, value, review)
  }
  return result.sort((a, b) => a.start - b.start)
}

/** 不在单词内部按字数估算位置。取命中的完整词框并向外取整。 */
function locate(words: readonly OcrWord[], raster: Size, source: Size): Rect | null {
  if (!words.length) return null
  let x0 = raster.width
  let y0 = raster.height
  let x1 = 0
  let y1 = 0
  for (const { bbox: box, confidence } of words) {
    if (!Number.isFinite(confidence) || confidence < 45
      || ![box.x0, box.x1, box.y0, box.y1].every(Number.isFinite)
      || box.x0 < 0 || box.y0 < 0 || box.x1 > raster.width || box.y1 > raster.height
      || box.x1 <= box.x0 || box.y1 <= box.y0) return null
    x0 = Math.min(x0, box.x0)
    y0 = Math.min(y0, box.y0)
    x1 = Math.max(x1, box.x1)
    y1 = Math.max(y1, box.y1)
  }
  const pad = Math.max(2, (y1 - y0) * 0.15)
  const sx = source.width / raster.width
  const sy = source.height / raster.height
  const x = Math.max(0, Math.floor((x0 - pad) * sx))
  const y = Math.max(0, Math.floor((y0 - pad) * sy))
  const right = Math.min(source.width, Math.ceil((x1 + pad) * sx))
  const bottom = Math.min(source.height, Math.ceil((y1 + pad) * sy))
  return { x, y, width: right - x, height: bottom - y }
}

export function extractFields(
  lines: readonly (readonly OcrWord[])[],
  raster: Size,
  source: Size = raster,
): Field[] {
  const groups = new Map<string, Field>()
  for (const words of lines) {
    let text = ''
    const spans = words.map(word => {
      const start = text.length
      text += word.text.normalize('NFKC').replace(/\s/g, '')
      return { word, start, end: text.length }
    })
    for (const hit of candidates(text)) {
      const overlapping = spans.filter(s => s.start < hit.end && s.end > hit.start)
      const rect = hit.review ? null : locate(overlapping.map(s => s.word), raster, source)
      const key = hit.kind + ':' + hit.value
      const previous = groups.get(key)
      const id = previous?.id ?? hit.kind + '-' + (groups.size + 1)
      const occurrences = previous?.occurrences ?? []
      groups.set(key, {
        id, kind: hit.kind, value: hit.value,
        occurrences: [...occurrences, { id: id + '-' + (occurrences.length + 1), rect }],
      })
    }
  }
  return [...groups.values()]
}
