import type { Field, FieldKind, Rect } from '../contracts/index.ts'
import { currency, priceHeading } from '../priceLabels.ts'
import { landline, mobileNumber, phoneTitle } from '../phone.ts'
import { dateName } from '../fieldLabels.ts'

/** 与识别引擎解耦，坐标使用送入 OCR 的位图像素。 */
export interface OcrWord {
  readonly uncertain?: boolean
  readonly inferred?: 'product' | 'order_id' | 'address'
  readonly text: string
  readonly confidence: number
  readonly bbox: { x0: number; y0: number; x1: number; y1: number }
}

type Size = { width: number; height: number }
type Candidate = Pick<Field, 'positionOnly'> & { kind: Field['kind']; value: string; start: number; end: number; review: boolean }

const phone = new RegExp(mobileNumber.source, 'gu')
const phoneRun = new RegExp(`(?:${phone.source})+`, phone.flags)
const phoneSuffix = new RegExp(`^${phoneRun.source}`, 'u')
const unclearPhone = /(?:电话|手机号码|手机号|手机):?([1Il][0-9OoIl*]{10})(?![0-9OoIl*])/g
const order = /(?:订单编号|订单号码|订单号|订单ID|交易单号|交易号|OrderID|OrderNo\.?)[:#]?([a-z0-9][a-z0-9-]{5,})/gi
const recipient = /(?:收件人|收货人|联系人|姓名)(?:姓名)?:?(\p{Script=Han}[\p{Script=Han}·*]{1,7}?)(?=电话|联系|手机|收货地址|地址|[+0-9,(]|$)/gu
const productLabel = /商品名称|商品名|商品标题|产品名称|宝贝名称|品名|商品(?=:)/
const labeledLandline = new RegExp(`${phoneTitle.source}:?(${landline.source})(?![0-9])`, 'gu')
const phoneLabel = new RegExp(phoneTitle.source + '(?=[:+(0-9])')
const precedingPhone = new RegExp(phoneTitle.source + ':?$')
const amount = /(?:\d{1,3}(?:,\d{3}){1,2}|\d{1,9})(?:\.\d{1,2})?元?(?!\d|[.,]\d)/
const dateLabel = new RegExp(`(?:${dateName.source}|日期|时间)(?=:|[0-9])`)
const precedingDate = new RegExp(`(${dateName.source}):?$`)
const precedingPrice = new RegExp(priceHeading.source + '$', 'i')
const calendar = /(?:19|20)\d{2}(?:年\d{1,2}月\d{1,2}日|[-./]\d{1,2}[-./]\d{1,2})/
// “特价版”等商品名片段不能单独触发切分。
const priceBoundary = new RegExp(`${priceHeading.source}(?=:|[0-9]|-?(?:${currency.source}))`)
const addressEnd = new RegExp(
  `订单|交易单号|收件人|${phoneLabel.source}|${productLabel.source}|${priceBoundary.source}|${dateLabel.source}`,
  'i',
)
const address = new RegExp(
  `(?:收货地址|收件地址|配送地址|送货地址|详细地址|地址):?(.*?)(?=${addressEnd.source}|$)`, 'gi',
)
const product = new RegExp(
  `(?:${productLabel.source}):?(.+?)`
  + `(?=订单|收件人|收货地址|${phoneLabel.source}|数量|${priceBoundary.source}|${currency.source}|${dateLabel.source}|${calendar.source}|$)`,
  'gi',
)
const price = new RegExp(
  `(?:${priceHeading.source}|(?=-?(?:${currency.source})))(?<value>(?:-?(?:${currency.source}))?${amount.source})`,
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
  // 紧凑文本会把相邻的英文标签拼到号码后。真实词框边界仍是分隔符。
  function joinsCode(line: string, offset: number, side: 'left' | 'right') {
    const char = line[side === 'left' ? offset - 1 : offset]
    return !wordStarts.has(offset) && !!char && /[a-z0-9]/i.test(char)
  }

  // 先分离订单号后的独立电话。只在电话扫描副本中留等长空白，不改变原词框索引。
  const uncertainPhones = new Set<number>()
  const phoneText = text.replace(order, (all: string, raw: string, index: number) => {
    const start = index + all.length - raw.length
    let length = raw.length
    for (let i = 1; i < raw.length && i <= 40; i++) {
      if (!phoneSuffix.test(text.slice(start + i))) continue
      // 优先使用真实词框分界，避免把订单号末尾的 86 当成区号。
      if (wordStarts.has(start + i)) {
        length = i
        break
      }
      if (i >= 6 && length === raw.length) length = i
    }
    const value = raw.slice(0, length)
    if (length < 6 || length > 40 || value.replace(/\D/g, '').length < 4) return all
    const end = start + length
    const suffix = length < raw.length ? phoneSuffix.exec(text.slice(end)) : null
    const review = !!suffix && (!wordStarts.has(end) || joinsCode(text, end + suffix[0].length, 'right'))
    if (review) uncertainPhones.add(end)
    result.push({ kind: 'order_id', value, start, end, review })
    return ' '.repeat(end - index) + raw.slice(length)
  })
  // 先在紧凑文本中找完整号码串，再按原词框验证每个分界。单个号码可跨多个词。
  for (const run of phoneText.matchAll(phoneRun)) {
    // 同一词框中嵌入型号的数字不当作电话。已标记为歧义的订单必须保留复核记录。
    if (!uncertainPhones.has(run.index) && (joinsCode(phoneText, run.index, 'left')
      || joinsCode(phoneText, run.index + run[0].length, 'right'))) continue
    const numbers = [...run[0].matchAll(phone)]
    const review = uncertainPhones.has(run.index)
      || numbers.some(n => n.index > 0 && !wordStarts.has(run.index + n.index))
    for (const number of numbers) {
      const start = run.index + number.index
      // 去掉国家码和分隔符，保留原有星号，绝不推断缺失数字。
      const value = number[0].replace(/[•●·]{2,6}/g, s => '*'.repeat(s.length)).replace(/[^\d*]/g, '').replace(/^86/, '')
      result.push({ kind: 'phone', value, start, end: start + number[0].length, review })
    }
  }
  // 座机只在明确电话标签后提取，避免把长订单编号误作区号和号码。
  for (const match of text.matchAll(labeledLandline)) {
    add('phone', match, match[1]!, match[1]!.replace(/\D/g, ''))
  }
  for (const match of text.matchAll(unclearPhone)) {
    const value = match[1]!
    // 只标记疑似数字，不把 O、I 或星号擅自改成真实号码。
    const end = match.index + match[0].length
    if (/\D/.test(value) && !result.some(c => c.kind === 'phone' && c.end === end)) {
      add('phone', match, value, value, true)
    }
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
  for (const match of text.matchAll(price)) add('price', match, match.groups!.value!)
  for (const match of text.matchAll(date)) {
    if (result.some(c => c.kind === 'order_id' && match.index >= c.start && match.index < c.end)) continue
    const value = match[2] ? match[1] + ' ' + match[2] : match[1]!
    add('date', match, match[0], value)
  }
  return result.sort((a, b) => a.start - b.start)
}

/** 不在单词内部按字数估算位置。取命中的完整词框并向外取整。 */
function locate(words: readonly OcrWord[], raster: Size, source: Size, hit: Candidate): Rect | null {
  if (!words.length) return null
  let x0 = raster.width
  let y0 = raster.height
  let x1 = 0
  let y1 = 0
  // 长地址中个别字读错时，仍可用两端可靠的完整行框遮挡，不能据此放宽其他字段。
  const wholeLine = hit.kind === 'address' && words.length >= 8 && words[0]!.confidence >= 45
    && words.at(-1)!.confidence >= 45 && words.filter(w => w.confidence < 45).length <= words.length / 8
    && words.every(({ bbox: box }, i) => {
      const previous = words[i - 1]?.bbox
      return !previous || (box.x0 >= previous.x0 && box.x0 - previous.x1 <= 3 * (box.y1 - box.y0)
        && box.y0 < previous.y1 && box.y1 > previous.y0)
    })
  for (const { bbox: box, confidence } of words) {
    if (!Number.isFinite(confidence) || (!wholeLine && !hit.positionOnly && confidence < 45)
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

// 只剥离已识别的末尾号码，不按数字截断门牌。若号码后还有地址正文，保留整段用于遮挡，
// 卡片全文必须另行修正。共用词框时 locate 仍会覆盖整个词框。
function addressValueEnd(text: string, start: number, end: number, phones: readonly Candidate[]) {
  for (let i = phones.length - 1; i >= 0; i--) {
    const hit = phones[i]!
    if (hit.end > end) continue
    if (hit.start < start || !/^[,;、|)]*$/.test(text.slice(hit.end, end))) break
    end = hit.start
    const label = precedingPhone.exec(text.slice(start, end))
    if (label) end = start + label.index
    while (end > start && /[,;、|(]/.test(text[end - 1]!)) end--
  }
  return end
}

// 地址被电话字段截断，但同一行后面仍有楼栋或房号时，不能只遮前半段。
function roomAfterPhone(text: string, end: number, hits: readonly Candidate[]) {
  const phone = hits.find(hit => hit.kind === 'phone' && hit.start >= end)
  if (!phone || (phone.start !== end && precedingPhone.exec(text.slice(end, phone.start))?.index !== 0)) return false
  return /^[,;、|)]*[A-Za-z\d\p{Dash}]+(?:号|栋|幢|室|座|楼|层|单元)/u.test(text.slice(phone.end))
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
  // 独立数字框里的手机号形状可能只是交易号的一部分。整框保护、全文须复核。
  const numberBox = spans.at(-1)
  const code = /^(?:(?:支付宝|微信)?交易单?号|订单编号|订单号码|订单号)[:#]?(\d{15,32})(?:\|?复制)?$/.exec(text)
  const digits = code?.[1] ?? (numberBox?.word.inferred === 'order_id' ? text : '')
  const longCode = numberBox && digits && text.indexOf(digits) >= numberBox.start
  const hits: Candidate[] = longCode
    ? [{ kind: 'order_id', start: text.indexOf(digits), end: text.indexOf(digits) + digits.length,
      value: digits, review: false }]
    : candidates(text, new Set(spans.map(s => s.start)))
  const inferred = words.length === 1 && words[0]?.inferred
  // 末尾价格可能与商品或门牌共用检测框。只拆文字，原图仍按实际词框定位。
  const last = hits.at(-1)
  let contentEnd = text.length
  const trailingPrice = last?.kind === 'price' && last.end === text.length
  if (trailingPrice) {
    const prefix = text.slice(0, last.start)
    contentEnd = precedingPrice.exec(prefix)?.index ?? prefix.length
  }
  const phones = hits.filter(hit => hit.kind === 'phone')
  const addressLineEnd = addressValueEnd(text, 0, contentEnd, phones)
  for (const hit of hits) {
    if (hit.kind !== 'address') continue
    hit.review ||= roomAfterPhone(text, hit.end, phones)
    hit.end = hit.end >= addressLineEnd
      ? Math.max(hit.start, addressLineEnd)
      : addressValueEnd(text, hit.start, hit.end, phones)
    hit.value = text.slice(hit.start, hit.end)
  }
  // 没有“收货地址”标签时，按词框间距先拆开左右栏，再核对行政区、街道和门牌。
  if (!hits.some(hit => hit.kind === 'address')) {
    let start = 0
    for (const [i, span] of spans.entries()) {
      if (start >= contentEnd) break
      const box = span.word.bbox
      const next = spans[i + 1]?.word.bbox
      if (next && next.x0 - box.x1 <= 3 * (box.y1 - box.y0)) continue
      const end = addressValueEnd(text, start, Math.min(span.end, contentEnd), phones)
      const segment = text.slice(start, end)
      const value = segment.replace(/^[^\p{Script=Han}\d]+/u, '')
      const from = end - value.length
      if (value.length <= 100 && /^[\p{Script=Han}]{2,16}(?:省|市|区|县|镇)/u.test(value)
        && /(?:路|街|道|巷|弄|村|小区|大厦).{0,16}\d+(?:号|栋|幢|室|座)/u.test(value)
        && !/[:¥*]|快递|物流|已签收|商品|订单/.test(value)
        && !hits.some(hit => hit.kind !== 'phone' && hit.start < end && hit.end > from)) {
        hits.push({ kind: 'address', start: from, end, value, review: false })
      }
      start = span.end
    }
    hits.sort((a, b) => a.start - b.start)
  }
  // 门牌比邻近价格更能说明字段用途，不能优先把地址推断为商品。
  if (inferred === 'product' && contentEnd > 0 && (!hits.length || (hits.length === 1 && trailingPrice))) {
    hits.unshift({ kind: 'product', value: text.slice(0, contentEnd), start: 0, end: contentEnd, review: false })
  }
  // 只有行政区、街道和门牌规则均未命中时，才用邻近电话推断的候选。
  const inferredAddress = inferred === 'address' && addressLineEnd > 0
    && hits.every(hit => hit.kind === 'phone' && hit.start >= addressLineEnd)
  if (inferredAddress) {
    hits.unshift({ kind: 'address', value: text.slice(0, addressLineEnd), start: 0, end: addressLineEnd, review: false })
  }
  for (const hit of hits) {
    if (hit.kind !== 'product') continue
    hit.value = hit.value.replace(/(?<=[a-z0-9])(?=[a-z0-9])/gi, (_, i) => spaces.has(hit.start + i) ? ' ' : '')
  }
  return { text, spans, hits, longCode, inferredAddress, addressLineEnd }
}

type Line = ReturnType<typeof lineOf>

// 版面分析会把同一排的按钮和旁栏拆成独立行。沿当前列找相邻行，
// 只跳过同排或异栏内容，遇到本列的非地址行仍由 addressPrefix 决定中止。
function adjacentRow(rows: readonly Line[], index: number, step: 1 | -1) {
  const current = rows[index]!
  const a = current.spans[0]?.word.bbox
  if (!a) return
  const right = current.spans.at(-1)!.word.bbox.x1
  for (let i = index + step; i >= 0 && i < rows.length; i += step) {
    const b = rows[i]!.spans[0]?.word.bbox
    if (!b) continue
    const height = Math.max(a.y1 - a.y0, b.y1 - b.y0)
    if ((step === 1 ? b.y0 - a.y1 : a.y0 - b.y1) > 2 * height) break
    if (step * (b.y0 + b.y1 - a.y0 - a.y1) / 2 <= 0.52 * Math.min(a.y1 - a.y0, b.y1 - b.y0)) continue
    if (b.x0 < right && rows[i]!.spans.at(-1)!.word.bbox.x1 > a.x0) return i
  }
}

// 收件信息常只有“姓名，手机”。仅限紧邻可靠号码的短词，避免将店名、客服标签当成姓名。
function recipientBeforePhone(line: Line, previous: Line | undefined) {
  const { text, hits, spans } = line
  for (const number of hits.filter(hit => hit.kind === 'phone' && !hit.review)) {
    const prefix = text.slice(0, number.start)
    const label = /(?:收货信息|收件信息|收件人|收货人|联系人|姓名)[:>›]?/.exec(prefix)
    const start = label ? label.index + label[0].length : 0
    const name = prefix.slice(start).replace(/[,、，]$/, '')
    if (!name || name.length > 5 || phoneTitle.test(name) || /联系|客服|热线|商家|快递|订单|编号|备用|商户|配送/.test(name)) continue
    const end = start + name.length
    if (hits.some(hit => hit.start < end && hit.end > start)) continue
    const parts = spans.filter(s => s.start < end && s.end > start)
    const first = parts[0]
    const last = parts.at(-1)
    const next = spans.find(s => s.start === number.start)
    // 行级检测框可能同时包含姓名和手机号。共用真实框，不按字数估计姓名边界。
    if (!next && first && first === last && first.end >= number.end && first.word.confidence >= 75
      && /^\p{Script=Han}[\p{Script=Han}·*]{0,3}$/u.test(name)
      && !/地址|号码|热线|取件|电话|服务|门店|联系|售后|顾客|商家|买家/.test(name)) {
      if (name.length > 1) hits.push({ kind: 'recipient', start, end, value: name, review: false })
      else if (number.value.includes('*')) {
        hits.push({ kind: 'recipient', start, end, value: '', review: false, positionOnly: 'name' })
      }
      continue
    }
    if (!first || !last || !next || first.start !== start || next.word.confidence < 45) continue
    const box = last.word.bbox
    const right = next.word.bbox
    const height = right.y1 - right.y0
    if (right.x0 - box.x1 > 2 * height || right.x0 < box.x1 - height / 2
      || parts.some(s => s.word.bbox.y0 >= right.y1 || s.word.bbox.y1 <= right.y0)
      || box.x1 - first.word.bbox.x0 > 7 * height) continue
    const readable = /^\p{Script=Han}[\p{Script=Han}·*]{1,4}$/u.test(name)
      && parts.every(s => s.word.confidence >= 45)
    if (readable) {
      hits.push({ kind: 'recipient', start, end, value: name, review: false })
      continue
    }
    // 低置信度文本只在收货标签或相邻地址支持时定位，不能当作姓名使用。
    const above = previous?.spans[0]?.word.bbox
    const underAddress = previous?.hits.some(h => h.kind === 'address') && above
      && right.y0 >= above.y0 && right.y0 - above.y1 <= 2 * height
      && Math.abs(first.word.bbox.x0 - above.x0) <= 4 * height
    if ((!label && !underAddress) || !number.value.includes('*') || /^[\d-]+$/.test(name)) continue
    hits.push({ kind: 'recipient', start, end, value: '', review: false,
      positionOnly: name.includes('*') ? 'maskedName' : 'name' })
  }
  hits.sort((a, b) => a.start - b.start)
}

function addressPrefix(next: Line) {
  // 命中位置指向字段值，标签通常更靠前。续行只取两者之前的独立词框。
  const label = next.text.search(addressEnd)
  const end = Math.min(label < 0 ? next.text.length : label, next.hits[0]?.start ?? next.text.length)
  if (roomAfterPhone(next.text, end, next.hits)) return 'review'
  const text = next.text.slice(0, end)
  if (!text || /快递|物流|订单|商品|备注/.test(text)) return
  // 续行末尾的独立电话号码不影响继续读取下一行楼栋和房号。
  const partial = end < next.addressLineEnd
  if (!/[省市区县镇村街路巷弄号楼栋幢层室座]|单元|小区|大厦/.test(text)) {
    // 独占一行的 A-306 与电话标签前的 A-306 同样需要核对，不能只遮首行。
    return /\d/.test(text) && /^[A-Za-z\d\p{Dash}]+$/u.test(text) ? 'review' : undefined
  }
  const spans = next.spans.filter(s => s.start < end)
  if (text.length > 60 || /[:¥]/.test(text) || spans.at(-1)?.end !== end) return 'review'
  return { text: text.replace(/[,;、|]+$/, ''), words: spans.map(s => s.word), partial }
}

// 旧版 WebView 可能缺少 randomUUID。批次只需在同一页面生命周期内唯一。
let fallbackBatch = 0

export function extractFields(
  lines: readonly (readonly OcrWord[])[],
  raster: Size,
  source: Size = raster,
): Field[] {
  // 重新识别时同一序号可能对应另一段内容，旧的可见范围不能按位置继承。
  const batch = crypto.randomUUID?.() ?? 'local-' + ++fallbackBatch
  const groups = new Map<string, Field>()
  const rows = lines.map(lineOf)
  rows.forEach((line, index) => {
    if (!line.hits.some(hit => hit.kind === 'phone')) return
    const above = adjacentRow(rows, index, -1)
    recipientBeforePhone(line, above === undefined ? undefined : rows[above])
  })
  for (const [index, line] of rows.entries()) {
    for (const hit of line.hits) {
      const parts: OcrWord[][] = []
      const words = line.spans.filter(s => s.start < hit.end && s.end > hit.start).map(s => s.word)
      if (hit.value || hit.positionOnly) parts.push(words)
      let { value, review } = hit
      if (hit.kind === 'address') {
        // 分行保留矩形，避免把短行右侧或两行之间的内容一并遮住。
        if (hit.end === line.addressLineEnd) {
          let previousRow = index
          for (let count = 0; count < 3; count++) {
            const i = adjacentRow(rows, previousRow, 1)
            if (i === undefined) break
            const prefix = addressPrefix(rows[i]!)
            if (!prefix) break
            if (prefix === 'review') {
              review = true
              break
            }
            value += prefix.text
            parts.push(prefix.words)
            previousRow = i
            if (prefix.partial) break
          }
        }
        review ||= value.length < 5 || !/[省市区县乡镇街路村]/.test(value)
          || /[=�…]|\.{2}/.test(value)
          || (/[省市区县街路村]$/.test(value) && !/(小区|社区|园区|校区)$/.test(value))
      }
      if (!value && !hit.positionOnly) continue
      const prefix = line.text.slice(0, hit.start)
      const label = hit.kind === 'price' ? precedingPrice.exec(prefix)?.[1]
        : hit.kind === 'date' ? precedingDate.exec(prefix)?.[1] : undefined
      const key = hit.positionOnly ? 'region:' + index + ':' + hit.start : hit.kind + ':' + value
      const previous = groups.get(key)
      const labels = new Set(previous?.labels)
      if (label) labels.add(label)
      const id = previous?.id ?? hit.kind + '-' + batch + '-' + (groups.size + 1)
      const occurrences = [...(previous?.occurrences ?? [])]
      const needsTextReview = previous?.needsTextReview || (line.longCode && /1[3-9]\d{9}/.test(hit.value))
        || (hit.kind === 'address' && line.inferredAddress)
        || parts.some(part => part.some(w => w.uncertain || (hit.kind !== 'address' && w.inferred === hit.kind)
          || (hit.kind === 'address' && w.confidence < 45)))
      for (const part of parts) {
        const rect = review ? null : locate(part, raster, source, hit)
        occurrences.push({ id: id + '-' + (occurrences.length + 1), rect })
      }
      groups.set(key, { id, kind: hit.kind, value, occurrences,
        ...(needsTextReview ? { needsTextReview: true } : {}),
        ...(hit.positionOnly ? { positionOnly: hit.positionOnly } : {}),
        ...(labels.size ? { labels: [...labels] } : {}) })
    }
  }
  return [...groups.values()]
}

/** 清理单行局部识别词文本，去除控制字符并合并合理空格。 */
function formatLineText(words: readonly OcrWord[]): string {
  let result = ''
  for (const word of words) {
    const token = word.text.normalize('NFKC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim()
    if (!token) continue
    if (result) {
      const prev = result[result.length - 1]!
      const next = token[0]!
      // 仅在英文/数字相邻时补空格，保持中文紧凑可读。
      if (/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next)) result += ' '
    }
    result += token
  }
  return result.trim()
}

/** 统计字符串中的有效文字字符数（汉字、拉丁字母、数字）。 */
function countReadableChars(text: string): number {
  return (text.match(/[\p{Script=Han}A-Za-z0-9]/gu) ?? []).length
}

/** 将局部裁剪图中的坐标映射回原图坐标系。 */
function mapRectToSource(rect: Rect, region: Rect, source: Size): Rect {
  const x = Math.max(0, Math.min(source.width - 1, Math.floor(region.x + rect.x)))
  const y = Math.max(0, Math.min(source.height - 1, Math.floor(region.y + rect.y)))
  const right = Math.max(x + 1, Math.min(source.width, Math.ceil(region.x + rect.x + rect.width)))
  const bottom = Math.max(y + 1, Math.min(source.height, Math.ceil(region.y + rect.y + rect.height)))
  return { x, y, width: right - x, height: bottom - y }
}

/**
 * 判别局部遮挡区域是否为文字信息并提取用于信息卡的字段：
 * - 为结构化提取保留全部合法词框（含低置信度词），避免丢字导致误判为可靠全文；
 * - 完整透传 needsTextReview、positionOnly、labels 等可选元数据；
 * - 仅使用高置信度词统计可读字符数与平均置信度，过滤纯图片/噪点（返回空数组不做后续处理）；
 * - 未命中结构化模板但通过文字判别时，回退为 `other` 普通文字字段并绑定 `sourceMaskId`。
 */
export function extractRegionFields(
  lines: readonly (readonly OcrWord[])[],
  raster: Size,
  region: Rect,
  source: Size,
  maskId: string,
  padPx = 0,
): Field[] {
  const contentWidth = Math.max(1, raster.width - padPx * 2)
  const contentHeight = Math.max(1, raster.height - padPx * 2)

  // allLines 保留低置信度词框证据供结构化提取判定 needsTextReview 与位置可靠性；
  // confidentLines 仅保留高置信度词框，用于图片/噪点过滤与普通文字回退拼接。
  const allLines: OcrWord[][] = []
  const confidentLines: OcrWord[][] = []
  let readableChars = 0
  let weightedConfidence = 0

  for (const line of lines) {
    const rawWords: OcrWord[] = []
    const validWords: OcrWord[] = []
    for (const word of line) {
      const clean = word.text.normalize('NFKC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim()
      if (!clean) continue
      const x0 = Math.max(0, Math.min(contentWidth, word.bbox.x0 - padPx))
      const y0 = Math.max(0, Math.min(contentHeight, word.bbox.y0 - padPx))
      const x1 = Math.max(0, Math.min(contentWidth, word.bbox.x1 - padPx))
      const y1 = Math.max(0, Math.min(contentHeight, word.bbox.y1 - padPx))
      if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) continue
      const normalized: OcrWord = {
        text: word.text,
        confidence: word.confidence,
        bbox: { x0, y0, x1, y1 },
      }
      rawWords.push(normalized)
      if (!Number.isFinite(word.confidence) || word.confidence < 45) continue
      const chars = countReadableChars(clean)
      if (chars > 0) {
        readableChars += chars
        weightedConfidence += chars * word.confidence
      }
      validWords.push(normalized)
    }
    if (rawWords.length) allLines.push(rawWords)
    if (validWords.length) confidentLines.push(validWords)
  }

  if (readableChars === 0) return []

  const avgConfidence = weightedConfidence / readableChars
  const structured = extractFields(
    allLines,
    { width: contentWidth, height: contentHeight },
    { width: region.width, height: region.height },
  )

  // 非文字图片常见零散低置信度误检：未命中结构化模板时要求至少 2 个可读字符且平均置信度达标。
  if (!structured.length && (readableChars < 2 || avgConfidence < 55)) return []

  if (structured.length) {
    return structured.map((field, index) => {
      const id = `mask-ocr-${maskId}-${index + 1}`
      return {
        id,
        kind: field.kind,
        value: field.value,
        sourceMaskId: maskId,
        ...(field.needsTextReview ? { needsTextReview: true } : {}),
        ...(field.positionOnly ? { positionOnly: field.positionOnly } : {}),
        ...(field.labels?.length ? { labels: [...field.labels] } : {}),
        occurrences: field.occurrences.map((occ, occIdx) => ({
          id: `${id}-${occIdx + 1}`,
          rect: occ.rect ? mapRectToSource(occ.rect, region, source) : null,
          sourceMaskId: maskId,
        })),
      }
    })
  }

  const joined = confidentLines
    .map(formatLineText)
    .filter(Boolean)
    .join(' ')
    .trim()

  if (!joined || countReadableChars(joined) < 2) return []

  const id = `mask-ocr-${maskId}-1`
  return [{
    id,
    kind: 'other',
    value: joined,
    sourceMaskId: maskId,
    occurrences: [{ id: `${id}-1`, rect: { ...region }, sourceMaskId: maskId }],
  }]
}
