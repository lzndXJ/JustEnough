import type { CardRow, EditContext, FieldChoice, FieldKind } from '../contracts/index.ts'
import { currency, priceLabel } from '../priceLabels.ts'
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

const pricePrefix = new RegExp(`(?:${priceLabel.source}|金额|总额|${currency.source}):?$`, 'i')

// 只有金额字段、金额标签或货币单位能说明数字是价格。月份、门牌和型号可与价格同数。
function amountsIn(text: string, kind: FieldKind) {
  const value = text.normalize('NFKC').replace(/\s+/g, ' ').replace(/ ?([.,]) ?/g, '$1')
  const amounts = new Set<number>()
  for (const match of value.matchAll(/\d+(?:[ .,]\d+)*/g)) {
    const before = value.slice(0, match.index).replace(/\s/g, '')
    const labeled = kind === 'price' || pricePrefix.test(before)
    const yuan = /^ ?元/.test(value.slice(match.index + match[0].length))
    if (!labeled && !yuan) continue
    // 从金额标记一侧合并拆散的数字，保留另一侧可能存在的独立型号数字。
    const parts = match[0].replaceAll(',', '').split(' ')
    // 价格最多九位整数、两位小数。
    for (let count = 1; count <= Math.min(parts.length, 11); count++) {
      if (labeled) amounts.add(Number(parts.slice(0, count).join('')))
      if (yuan) amounts.add(Number(parts.slice(-count).join('')))
    }
  }
  return amounts
}

// 同时保护识别原文和修正值，避免借另一个字段的全文授权带出隐藏内容。
function protectedValues({ fields }: EditContext, choices: ReadonlyMap<string, FieldChoice>) {
  const protectedText: { fieldId: string; key: string | number }[] = []
  for (const field of fields) {
    if (field.kind === 'other') continue
    const choice = choices.get(field.id)
    const current = choice?.correctedValue ?? field.value
    for (const raw of [field.value, choice?.correctedValue]) {
      if (!raw || (choice?.visibility === 'full' && raw === current)) continue
      let key = comparable(raw)
      if (field.kind === 'phone') key = key.replace(/^\+?86(?=1\d{10}$)/, '')
      if (field.kind === 'price') {
        const amount = /^(?:¥|cny|人民币)?(\d+(?:\.\d+)?)元?$/.exec(key.replaceAll(',', ''))
        if (amount) {
          protectedText.push({ fieldId: field.id, key: Number(amount[1]) })
          continue
        }
      }
      if (field.kind === 'date') {
        const time = /t?(\d{2}:\d{2})(?::\d{2})?$/.exec(key)
        if (time) {
          protectedText.push({ fieldId: field.id, key: time[1]! })
          key = key.slice(0, time.index)
        }
        if (choice?.visibility === 'date_only' && raw === current) continue
      }
      if (key.length >= (field.kind === 'product' ? 1 : 2)) protectedText.push({ fieldId: field.id, key })
    }
  }
  return protectedText
}

export function cardRows(context: EditContext, choices: ReadonlyMap<string, FieldChoice>): CardRow[] {
  const { fields, edits } = context
  const restricted = protectedValues(context, choices)
  const rows = new Map<string, CardRow>()
  for (const field of fields) {
    const choice = choices.get(field.id)
    if (!choice || choice.visibility === 'hidden') continue
    const corrected = choice.correctedValue !== undefined
    const rects = getFieldMasks(field)
    // 不允许手动画框下的内容借卡片恢复。定位缺失时仅可在无手动框时使用明确修正值。
    if (!rects && (!corrected || edits.masks.length > 0)) throw new Error('REVIEW_FIELD')
    if (rects?.some(rect => edits.masks.some(mask => overlaps(rect, mask)))) {
      throw new Error('REVIEW_FIELD')
    }

    const text = displayText(field.kind, choice.correctedValue ?? field.value, choice.visibility)
    const normalized = comparable(text)
    // 局部展示由规则生成，区间端点、号码尾号等不代表原始金额。
    const amounts = choice.visibility === 'full' ? amountsIn(text, field.kind) : undefined
    if (restricted.some(s => s.fieldId !== field.id && (typeof s.key === 'number'
      ? amounts?.has(s.key)
      : normalized.includes(s.key)))) {
      throw new Error('REVIEW_FIELD')
    }
    if ((field.kind === 'product' || field.kind === 'other') && /1[3-9]\d{9}/.test(normalized)) {
      throw new Error('REVIEW_FIELD')
    }
    rows.set(field.id, { label: labels[field.kind], text, corrected })
  }
  if (!rows.size) throw new Error('EMPTY_CARD')
  // 排序只作用于授权行。忽略多余 ID，未参与排序的授权行保留识别顺序。
  const order = new Set([...edits.cardOrder, ...rows.keys()])
  return [...order].flatMap(id => rows.get(id) ?? [])
}
