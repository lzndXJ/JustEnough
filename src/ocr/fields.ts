import type { Field, FieldKind, Rect } from '../contracts/index.ts'

/** 与识别引擎解耦，坐标使用送入 OCR 的位图像素。 */
export interface OcrWord {
  readonly text: string
  readonly confidence: number
  readonly bbox: { x0: number; y0: number; x1: number; y1: number }
}

type Size = { width: number; height: number }
type Candidate = { kind: FieldKind; value: string; start: number; end: number; review: boolean }

const phone = /(?:(?:\(\+?86\)|\+?86)-?)?1[3-9]\d-?\d{4}-?\d{4}/g
const phoneRun = new RegExp(`(?<![a-zA-Z0-9])(?:${phone.source})+(?![a-zA-Z0-9])`, 'g')
const unclearPhone = /(?:电话|手机号码|手机号|手机):?([1Il][0-9OoIl*]{10})(?![0-9OoIl*])/g
const order = /(?:订单编号|订单号码|订单号|订单ID|交易单号|交易号|OrderID|OrderNo\.?)[:#]?([a-z0-9][a-z0-9-]{5,39})(?![a-z0-9-])/gi
const recipient = /(?:收件人|收货人|联系人|姓名)(?:姓名)?:?([\p{Script=Han}·]{2,8}?)(?=电话|联系|手机|收货地址|地址|[+0-9,(]|$)/gu
const address = /(?:收货地址|收件地址|配送地址|送货地址|详细地址|地址):?(.*?)(?=订单|交易单号|联系电话|手机号|收件人|商品名|下单时间|实付|$)/g
// 商品名与金额共用同一套边界，避免识别出金额却仍把原文拼进商品。
const priceLabel = /订单金额|支付金额|总金额|订单总额|合计|商品价格|价格|单价|售价|实付金额|实付款?/
const currency = /¥|CNY|人民币/
const amount = /(?:\d{1,3}(?:,\d{3}){1,2}|\d{1,9})(?:\.\d{1,2})?元?(?![\d.,])/
const dateLabel = /(?:购买|下单|付款|支付|成交|创建|交易|订单)?(?:日期|时间)(?=:|\d)/
const calendar = /(?:19|20)\d{2}(?:年\d{1,2}月\d{1,2}日|[-./]\d{1,2}[-./]\d{1,2})/
const product = new RegExp(
  '(?:商品名称|商品名|商品标题|产品名称|宝贝名称|品名|商品(?=:)):?(.+?)'
  + `(?=订单|收件人|收货地址|联系电话|手机号|数量|${priceLabel.source}|${currency.source}|${dateLabel.source}|${calendar.source}|$)`,
  'gi',
)
const price = new RegExp(
  `(?:(?:${priceLabel.source}):?|(?=${currency.source}))((?:${currency.source})?${amount.source})`,
  'gi',
)
const date = new RegExp(
  String.raw`(?<![a-zA-Z0-9])(${calendar.source})(?:T?(\d{2}:\d{2}(?::\d{2})?))?(?![a-zA-Z0-9])`,
  'g',
)

function candidates(text: string, wordStarts: ReadonlySet<number>): Candidate[] {
  const result: Candidate[] = []
  function add(kind: FieldKind, match: RegExpExecArray, raw: string, value = raw, review = false) {
    const end = match.index + match[0].length
    result.push({ kind, start: end - raw.length, end, value, review })
  }
  for (const match of text.matchAll(order)) {
    const value = match[1]!
    if (value.replace(/\D/g, '').length >= 4) add('order_id', match, value)
  }
  // 数字订单号、带连字符的订单号可能与手机号或日期重叠，优先采信订单标签。
  const inOrder = (start: number) => result.some(c => c.kind === 'order_id' && start >= c.start && start < c.end)
  // 先在紧凑文本中找完整号码串，再按原词框验证每个分界。单个号码可跨多个词。
  for (const run of text.matchAll(phoneRun)) {
    if (inOrder(run.index)) continue
    const numbers = [...run[0].matchAll(phone)]
    const review = numbers.some(n => n.index > 0 && !wordStarts.has(run.index + n.index))
    for (const number of numbers) {
      const start = run.index + number.index
      const value = number[0].replace(/\D/g, '').slice(-11)
      result.push({ kind: 'phone', value, start, end: start + number[0].length, review })
    }
  }
  for (const match of text.matchAll(unclearPhone)) {
    const value = match[1]!
    // 只标记疑似数字，不把 O、I 或星号擅自改成真实号码。
    if (/\D/.test(value)) add('phone', match, value, value, true)
  }
  for (const match of text.matchAll(recipient)) {
    const value = match[1]!
    if (!/^(?:手机|电话|地址|信息|姓名)/.test(value)) add('recipient', match, value, value, value.length > 5)
  }
  for (const match of text.matchAll(address)) add('address', match, match[1]!)
  for (const match of text.matchAll(product)) {
    const value = match[1]!
    // 缺少标签的金额或时刻可能与型号粘连，无法确定切分点时请用户核对。
    add('product', match, value, value, /\d元|\d:\d{2}/.test(value))
  }
  for (const match of text.matchAll(price)) add('price', match, match[1]!)
  for (const match of text.matchAll(date)) {
    if (inOrder(match.index)) continue
    const value = match[2] ? match[1] + ' ' + match[2] : match[1]!
    add('date', match, match[0], value)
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

function lineOf(words: readonly OcrWord[]) {
  let text = ''
  // 匹配用紧凑文本。保留原来的空格位置，避免英文商品名连成一个词。
  const spaces = new Set<number>()
  const spans = words.map(word => {
    const raw = word.text.normalize('NFKC')
    const start = text.length
    spaces.add(start)
    for (const char of raw) {
      if (/\s/.test(char)) spaces.add(text.length)
      else text += char
    }
    return { word, start, end: text.length }
  })
  const hits = candidates(text, new Set(spans.map(s => s.start)))
  for (const hit of hits) {
    if (hit.kind !== 'product') continue
    hit.value = hit.value.replace(/(?<=[a-z0-9])(?=[a-z0-9])/gi, (_, i) => spaces.has(hit.start + i) ? ' ' : '')
  }
  return { text, spans, hits }
}

type Line = ReturnType<typeof lineOf>

function continuesAddress(previous: Line, next: Line): boolean {
  if (next.hits.length || !next.text || next.text.length > 60 || /[:¥]|快递|物流|订单|商品|备注/.test(next.text)) return false
  if (!/[省市区县镇村街路巷弄号楼栋幢层室座]|单元|小区|大厦/.test(next.text)) return false
  const a = previous.spans[0]?.word.bbox
  const b = next.spans[0]?.word.bbox
  if (!a || !b) return false
  const height = Math.max(a.y1 - a.y0, b.y1 - b.y0)
  return b.y0 > a.y0 && b.y0 - a.y1 <= 2 * height
}

export function extractFields(
  lines: readonly (readonly OcrWord[])[],
  raster: Size,
  source: Size = raster,
): Field[] {
  // 重新识别时同一序号可能对应另一段内容，旧的可见范围不能按位置继承。
  const batch = crypto.randomUUID()
  const groups = new Map<string, Field>()
  const rows = lines.map(lineOf)
  for (const [index, line] of rows.entries()) {
    for (const hit of line.hits) {
      const parts: OcrWord[][] = []
      const words = line.spans.filter(s => s.start < hit.end && s.end > hit.start).map(s => s.word)
      if (hit.value) parts.push(words)
      let { value, review } = hit
      if (hit.kind === 'address') {
        // 分行保留矩形，避免把短行右侧或两行之间的内容一并遮住。
        if (hit.end === line.text.length) {
          for (let i = index + 1; i < rows.length && i <= index + 3; i++) {
            const next = rows[i]!
            if (!continuesAddress(rows[i - 1]!, next)) break
            value += next.text
            parts.push(next.spans.map(s => s.word))
          }
        }
        review = value.length < 5 || !/[省市区县乡镇街路村]/.test(value)
          || /[=�…]|\.{2}|[省市区县街路村]$/.test(value)
      }
      if (!value) continue
      const key = hit.kind + ':' + value
      const previous = groups.get(key)
      const id = previous?.id ?? hit.kind + '-' + batch + '-' + (groups.size + 1)
      const occurrences = [...(previous?.occurrences ?? [])]
      for (const part of parts) {
        const rect = review ? null : locate(part, raster, source)
        occurrences.push({ id: id + '-' + (occurrences.length + 1), rect })
      }
      groups.set(key, { id, kind: hit.kind, value, occurrences })
    }
  }
  return [...groups.values()]
}
