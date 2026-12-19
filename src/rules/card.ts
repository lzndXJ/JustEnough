import type { CardRow, EditContext, Edits, Field, FieldChoice, FieldKind, Visibility } from '../contracts/index.ts'
import { currency, priceHeading, priceValue } from '../priceLabels.ts'
import { landline, mobileNumber } from '../phone.ts'
import { fieldTitle } from '../fieldLabels.ts'
import { getFieldMasks, overlaps } from './positions.ts'
import { displayText } from './visibility.ts'

const labels: Record<FieldKind, string> = {
  recipient: '收件人', phone: '手机号', address: '收货地址', order_id: '订单编号',
  product: '商品名称', price: '价格', date: '购买日期', other: '其他',
}

function comparable(value: string) {
  return value.normalize('NFKC').replace(/\s/g, '').toLowerCase()
    // 空格移除后，单数字的日不能把紧随其后的小时首位算进去。
    .replace(/(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})日?(?=\d{2}:|\D|$)/g,
      (_, year, month, day) => year + month.padStart(2, '0') + day.padStart(2, '0'))
    .replace(/[()\p{Dash}]/gu, '')
}

const pricePrefix = new RegExp(`(?:${priceHeading.source}|${currency.source}):?[+-]?$`, 'i')

// 只把合法的千分位并入数字，避免「649.00，1件」被误读成 649.001。
const numberPart = /\d+(?:,\d{3}(?!\d))*(?:\.\d+)?/
const numberRun = new RegExp(`${numberPart.source}(?: ${numberPart.source})*`, 'g')

// 默认只检查金额字段、金额标签或货币单位标记的数字。局部框另结合位置核对无标签数字。
function amountsIn(text: string, kind: FieldKind, includeBare = false) {
  const value = text.normalize('NFKC').replace(/\s+/g, ' ').replace(/ ?([.,]) ?/g, '$1')
  const amounts = new Set<number>()
  for (const match of value.matchAll(numberRun)) {
    const before = value.slice(0, match.index).replace(/\s/g, '')
    const labeled = kind === 'price' || pricePrefix.test(before)
    const yuan = /^ ?元/.test(value.slice(match.index + match[0].length))
    if (!labeled && !yuan && !includeBare) continue
    const parts = match[0].replaceAll(',', '').split(' ')
    if (includeBare) {
      // 没有标签时，两端可能都有型号或数量。只拼接相邻的完整数字片段。
      for (let start = 0; start < parts.length; start++) {
        let value = ''
        for (let i = start; i < parts.length && i < start + 11; i++) {
          value += parts[i]!
          if (value.length > 12) break
          if (/^\d{1,9}(?:\.\d{1,2})?$/.test(value)) amounts.add(Number(value))
        }
      }
      continue
    }
    // 从金额标记一侧合并拆散的数字，保留另一侧可能存在的独立型号数字。
    // 价格最多九位整数、两位小数。
    for (let count = 1; count <= Math.min(parts.length, 11); count++) {
      if (labeled) amounts.add(Number(parts.slice(0, count).join('')))
      if (yuan) amounts.add(Number(parts.slice(-count).join('')))
    }
  }
  return amounts
}

// 比较标识符时忽略空格、标点和符号。金额小数点和日期分隔符仍由各自的规则解析。
function compact(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}\p{Cc}\p{Cf}]/gu, '')
}

// 同时保护识别原文和修正值。未通过校验的行不能给其他行授予相同内容的展示许可。
function protectedValues(field: Field, choice: FieldChoice | undefined, allowed: boolean) {
  const keys: (string | number)[] = []
  const visibility = allowed ? choice?.visibility : 'hidden'
  const current = choice?.correctedValue ?? field.value
  for (const raw of new Set([field.value, choice?.correctedValue])) {
    if (!raw || (visibility === 'full' && raw === current)) continue
    let key = compact(raw)
    if (field.kind === 'recipient' && raw.includes('*')) keys.push(comparable(raw))
    if (field.kind === 'phone') key = key.replace(/^86(?=1\d{10}$)/, '')
    if (field.kind === 'price') {
      const amount = priceValue(raw)
      if (amount !== undefined) {
        keys.push(amount)
        continue
      }
    }
    if (field.kind === 'date') {
      key = comparable(raw)
      const time = /t?(\d{2}:\d{2})(?::\d{2})?$/.exec(key)
      if (time) {
        keys.push(time[1]!)
        key = key.slice(0, time.index)
      }
      if (visibility === 'date_only' && raw === current) continue
    }
    if (key.length >= (field.kind === 'product' ? 1 : 2)) keys.push(key)
  }
  return keys
}

type FormatError = 'INVALID_FIELD_VALUE' | 'UNSUPPORTED_VISIBILITY'

/** 编辑器校验粒度和实际输出均使用同一份格式化结果。 */
export function checkCardText(kind: FieldKind, raw: string, visibility: Visibility) {
  try {
    return { text: displayText(kind, raw, visibility) }
  } catch (error) {
    if (!(error instanceof Error)
      || (error.message !== 'INVALID_FIELD_VALUE' && error.message !== 'UNSUPPORTED_VISIBILITY')) throw error
    return { issue: error.message as FormatError }
  }
}

type CardReview = { row: CardRow } | {
  issue: FormatError | 'MISSING_POSITION' | 'TEXT_REVIEW' | 'MANUAL_MASK' | 'PROTECTED_VALUE' | 'REVIEW_FIELD'
}

function checkRow(field: Field, choice: FieldChoice, edits: Edits): CardReview {
  const checked = choice.correctedValue !== undefined
  const corrected = checked && choice.correctedValue !== field.value
  const rects = getFieldMasks(field)
  // 收集字段自身及其各处出现已明确关联的来源遮挡框标识，仅排除自身来源框，其余重叠手动框仍须严格拦截。
  const ownMaskIds = new Set<string>()
  if (field.sourceMaskId) ownMaskIds.add(field.sourceMaskId)
  for (const occ of field.occurrences) {
    if (occ.sourceMaskId) ownMaskIds.add(occ.sourceMaskId)
  }
  const otherMasksForMissing = ownMaskIds.size
    ? edits.masks.filter(mask => !ownMaskIds.has(mask.id))
    : edits.masks
  // 定位缺失时仅可在无其他手动框时使用明确修正值。
  if (!rects && (!checked || otherMasksForMissing.length > 0)) return { issue: 'MISSING_POSITION' }
  if (field.needsTextReview && choice.visibility !== 'city' && !checked) return { issue: 'TEXT_REVIEW' }
  if (rects) {
    for (const occ of field.occurrences) {
      if (!occ.rect) continue
      const occMaskId = occ.sourceMaskId ?? field.sourceMaskId
      const hasConflict = edits.masks.some(mask => mask.id !== occMaskId && overlaps(occ.rect!, mask))
      if (hasConflict) return { issue: 'MANUAL_MASK' }
    }
  }
  const result = checkCardText(field.kind, choice.correctedValue ?? field.value, choice.visibility)
  if (result.issue) return { issue: result.issue }
  const { text } = result
  if (field.kind === 'product' || field.kind === 'other' || field.kind === 'address') {
    // 不能依赖 OCR 一定生成独立号码字段。保留星号，兼顾被部分打码的号码。
    const masked = text.normalize('NFKC').replace(/[•●·]{2,6}/g, '****')
      .replace(/[\s\p{P}\p{S}]/gu, c => c === '*' ? c : '')
    const plain = compact(text)
    if (mobileNumber.test(masked) || mobileNumber.test(plain) || (field.kind === 'address' && landline.test(plain))) {
      return { issue: 'PROTECTED_VALUE' }
    }
  }
  return { row: { label: fieldTitle(field, labels[field.kind]), text, corrected } }
}

// 商品与金额可能共用词框，局部裁剪也可能去掉价格标签。位置重叠或不明时核对无标签数字。
function sharesPriceArea(field: Field, price: Field) {
  return field.occurrences.some(({ rect }) => price.occurrences.some(other =>
    !rect || !other.rect || overlaps(rect, other.rect)))
}

function reviewRows(fields: readonly Field[], edits: Edits, choices: ReadonlyMap<string, FieldChoice>) {
  const reviews = new Map<string, CardReview>()
  const candidates = new Map<string, {
    field: Field
    normalized: string
    compact: string
    amounts: Set<number> | undefined
    bareAmounts: Set<number> | undefined
  }>()
  const restricted: { field: Field; keys: (string | number)[] }[] = []
  const publishedPrices = new Set<number>()
  for (const field of fields) {
    const choice = choices.get(field.id)
    const review = choice && choice.visibility !== 'hidden' ? checkRow(field, choice, edits) : undefined
    if (review) reviews.set(field.id, review)
    const allowed = !!review && 'row' in review
    restricted.push({ field, keys: protectedValues(field, choice, allowed) })
    if (!allowed) continue

    const { text } = review.row
    if (field.kind === 'price' && choice?.visibility === 'full') {
      const price = priceValue(text)
      if (price !== undefined) publishedPrices.add(price)
    }
    const checkBare = field.kind === 'product' || field.sourceMaskId || field.occurrences.some(o => o.sourceMaskId)
    candidates.set(field.id, {
      field, normalized: comparable(text), compact: compact(text),
      // 局部展示由规则生成，区间端点、号码尾号等不代表原始金额。
      amounts: choice?.visibility === 'full' ? amountsIn(text, field.kind) : undefined,
      bareAmounts: checkBare && field.kind !== 'price' && choice?.visibility === 'full'
        ? amountsIn(text, field.kind, true)
        : undefined,
    })
  }

  function block(id: string, field: Field) {
    reviews.set(id, { issue: 'PROTECTED_VALUE' })
    candidates.delete(id)
    restricted.push({ field, keys: protectedValues(field, choices.get(id), false) })
  }

  // 商品名里的明确金额需要独立且匹配的全文许可。漏识别、只选区间或仅核对商品名都不算授权。
  for (const [id, candidate] of candidates) {
    if (candidate.field.kind !== 'product' || !candidate.amounts) continue
    if ([...candidate.amounts].some(amount => !publishedPrices.has(amount))) block(id, candidate.field)
  }

  // 某行被拦截后，其原有许可也失效。把新增的受保护内容加入队列，每行最多撤权一次。
  for (const { field, keys } of restricted) {
    if (!keys.length) continue
    for (const [other, candidate] of candidates) {
      if (other === field.id || !keys.some(key => typeof key === 'number'
        ? candidate.amounts?.has(key)
          || (candidate.bareAmounts?.has(key) && sharesPriceArea(candidate.field, field))
        : candidate.normalized.includes(key) || candidate.compact.includes(key))) continue
      block(other, candidate.field)
    }
  }
  return reviews
}

/** 只返回明确选择展示的行。冲突行只返回原因，编辑器仍可独立展示其他安全行。 */
export function reviewCardFields(fields: readonly Field[], edits: Edits): ReadonlyMap<string, CardReview> {
  if (edits.mode !== 'card') return new Map()
  const ids = new Set(fields.map(field => field.id))
  const choices = new Map(edits.choices.map(choice => [choice.fieldId, choice]))
  if (ids.size !== fields.length || choices.size !== edits.choices.length
    || edits.choices.some(choice => !ids.has(choice.fieldId))) {
    return new Map(fields.map(field => [field.id, { issue: 'REVIEW_FIELD' }]))
  }
  return reviewRows(fields, edits, choices)
}

export function cardRows(context: EditContext, choices: ReadonlyMap<string, FieldChoice>): CardRow[] {
  const { fields, edits } = context
  const rows = new Map<string, CardRow>()
  for (const [id, review] of reviewRows(fields, edits, choices)) {
    if ('issue' in review) {
      const code = review.issue
      throw new Error(code === 'INVALID_FIELD_VALUE' || code === 'UNSUPPORTED_VISIBILITY' ? code : 'REVIEW_FIELD')
    }
    rows.set(id, review.row)
  }
  if (!rows.size) throw new Error('EMPTY_CARD')
  // 排序只作用于授权行。忽略多余 ID，未参与排序的授权行保留识别顺序。
  const order = new Set([...edits.cardOrder, ...rows.keys()])
  return [...order].flatMap(id => rows.get(id) ?? [])
}
