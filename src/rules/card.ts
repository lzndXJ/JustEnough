import type { CardRow, EditContext, FieldChoice, FieldKind } from '../contracts/index.ts'
import { getFieldMasks, overlaps } from './positions.ts'
import { displayText } from './visibility.ts'

const labels: Record<FieldKind, string> = {
  recipient: '收件人', phone: '手机号', address: '收货地址', order_id: '订单编号',
  product: '商品名称', price: '价格', date: '购买日期', other: '其他',
}

function comparable(value: string) {
  return value.normalize('NFKC').replace(/[\s()\-]/g, '').toLowerCase()
}

// 一行 OCR 可能同时包含商品和联系方式。其他字段获准展示也不能带出被保护的原文。
function protectedValues({ fields }: EditContext, choices: ReadonlyMap<string, FieldChoice>) {
  const protectedText: { fieldId: string; key: string }[] = []
  for (const field of fields) {
    if (!['phone', 'address', 'recipient', 'order_id'].includes(field.kind)) continue
    const choice = choices.get(field.id)
    const allowed = choice?.visibility === 'full' ? choice.correctedValue ?? field.value : undefined
    for (const raw of [field.value, choice?.correctedValue]) {
      if (!raw || raw === allowed) continue
      const text = comparable(raw)
      const key = field.kind === 'phone' ? text.replace(/^\+?86(?=1\d{10}$)/, '') : text
      if (key.length > 1) protectedText.push({ fieldId: field.id, key })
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
    if (restricted.some(s => s.fieldId !== field.id && normalized.includes(s.key))) throw new Error('REVIEW_FIELD')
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
