import type { FieldKind, Purpose, Rect, Suggestion } from '../contracts/index.ts'
import type { RuleEngine } from './index.ts'
import { getFieldMasks } from './positions.ts'
import { cardRows } from './card.ts'

/** keep 只表示用途通常需要此项，不是对外展示的授权。 */
export function getPurposeAdvice(purpose: Purpose, kind: FieldKind): 'hide' | 'optional' | 'keep' | 'custom' {
  if (purpose === 'custom') return 'custom'
  if (kind === 'recipient' || kind === 'address' || kind === 'phone') return 'hide'
  if (kind === 'order_id') return purpose === 'customer_support' ? 'keep' : 'hide'
  if (kind === 'price' && purpose === 'public_post') return 'optional'
  if (kind === 'date' && purpose !== 'customer_support') return 'optional'
  return kind === 'other' ? 'optional' : 'keep'
}

export const basicRules: RuleEngine = {
  suggest({ purpose, fields, edits }) {
    const tips: Suggestion[] = []
    for (const field of fields) {
      // 来源于手动遮挡框的局部 OCR 提取字段已处于遮挡态，不重复弹出原图遮挡建议。
      if (field.sourceMaskId && edits.mode === 'original') continue
      if (edits.rejectedSuggestionIds.includes(field.id)) continue
      const advice = getPurposeAdvice(purpose, field.kind)
      if (advice === 'custom') continue
      const id = field.id
      if (!getFieldMasks(field)) {
        const reason = edits.mode === 'card' ? '识别结果不可靠，请核对并修正后再选择展示范围'
          : '至少一处位置不可靠，请在原图中逐处核对并手动画框'
        tips.push({ id, fieldId: id, action: 'review', reason })
      } else if (advice === 'optional') {
        const reason = field.kind === 'price' ? '请确认是否公开实际支付金额'
          : field.kind === 'date' ? '请确认是否公开具体下单时间' : '请核对这项内容是否适合分享'
        tips.push({ id, fieldId: id, action: 'review', reason })
      } else if (advice === 'hide') {
        tips.push({ id, fieldId: id, action: 'hide', reason: '当前用途通常无需公开该字段' })
      }
    }
    return tips
  },
  resolve(context) {
    const { fields, edits } = context
    const byId = new Map(fields.map(field => [field.id, field]))
    const choices = new Map(edits.choices.map(choice => [choice.fieldId, choice]))
    if (byId.size !== fields.length || choices.size !== edits.choices.length
      || edits.choices.some(choice => !byId.has(choice.fieldId))) throw new Error('REVIEW_FIELD')
    if (edits.mode === 'card') return { mode: 'card', rows: cardRows(context, choices) }
    if (edits.mode !== 'original') throw new Error('UNSUPPORTED_MODE')
    const extraMasks: Rect[] = []
    for (const choice of edits.choices) {
      if (choice.visibility === 'full') continue
      if (choice.visibility !== 'hidden') throw new Error('UNSUPPORTED_VISIBILITY')
      const masks = getFieldMasks(byId.get(choice.fieldId)!)
      if (!masks) throw new Error('REVIEW_FIELD')
      extraMasks.push(...masks)
    }
    return { mode: 'original', extraMasks }
  },
}
