import type { CustomPurposeTemplate, EditContext, Edits, FieldChoice, FieldKind, Purpose, Rect, Suggestion, Visibility } from '../contracts/index.ts'
import type { RuleEngine } from './index.ts'
import { getFieldMasks } from './positions.ts'
import { cardRows, reviewCardFields } from './card.ts'

/** keep 只表示用途通常需要此项，不是对外展示的授权。 */
export function getPurposeAdvice(
  purpose: Purpose,
  kind: FieldKind,
  customTemplate?: CustomPurposeTemplate,
): 'hide' | 'optional' | 'keep' | 'custom' {
  if (purpose === 'custom') {
    if (!customTemplate) return 'custom'
    if (customTemplate.hideKinds.includes(kind)) return 'hide'
    return kind === 'other' ? 'optional' : 'keep'
  }
  if (kind === 'recipient' || kind === 'address' || kind === 'phone') return 'hide'
  if (kind === 'order_id') return purpose === 'customer_support' ? 'keep' : 'hide'
  if (kind === 'price' && purpose === 'public_post') return 'hide'
  if (kind === 'date' && purpose !== 'customer_support') return 'hide'
  return kind === 'other' ? 'optional' : 'keep'
}

/** 卡片内更换用途时，与原图的智能推荐保持一致，并尊重卡片中主动取消的项。 */
export function applyCardPurpose(context: EditContext, manuallyHidden: ReadonlySet<string>): Edits {
  const { fields, purpose, customTemplate } = context
  const selected = new Set(fields.filter(field => !manuallyHidden.has(field.id)
    && getPurposeAdvice(purpose, field.kind, customTemplate) === 'hide').map(field => field.id))
  return syncCardSelection(context, selected)
}

// 没有可靠脱敏档位的未知字段不带入卡片。
const syncVisibility: Partial<Record<FieldKind, Visibility>> = {
  recipient: 'masked_name', phone: 'last_two', address: 'city', order_id: 'order_two',
  price: 'price_range', date: 'month_only', product: 'full',
}

export function syncCardSelection(
  { fields, edits }: Pick<EditContext, 'fields' | 'edits'>,
  selected: ReadonlySet<string>,
): Edits {
  if (edits.mode !== 'card') return edits
  const corrected = edits.choices.filter(c => c.correctedValue !== undefined)
  const excluded = new Set(corrected.map(c => c.fieldId))
  const choices: FieldChoice[] = corrected.map(c => ({ ...c, visibility: 'hidden' }))
  for (const field of fields) {
    if (!selected.has(field.id)) continue
    const visibility = syncVisibility[field.kind]
    if (!visibility || excluded.has(field.id) || field.needsTextReview || field.positionOnly
      || field.sourceMaskId || field.occurrences.some(o => o.sourceMaskId) || !getFieldMasks(field)) continue
    choices.push({ fieldId: field.id, visibility })
  }
  // 按实际成图的规则联合检查，避免某行夹带其他受保护内容，或与手动框冲突。
  const reviews = reviewCardFields(fields, { ...edits, choices })
  return {
    ...edits,
    choices: choices.filter(choice => {
      const result = reviews.get(choice.fieldId)
      return choice.visibility === 'hidden' || (result && 'row' in result)
    }),
  }
}

export const basicRules: RuleEngine = {
  suggest({ purpose, customTemplate, fields, edits }) {
    const tips: Suggestion[] = []
    for (const field of fields) {
      // 来源于手动遮挡框的局部 OCR 提取字段已处于遮挡态，不重复弹出原图遮挡建议。
      if (field.sourceMaskId && edits.mode === 'original') continue
      if (edits.rejectedSuggestionIds.includes(field.id)) continue
      const advice = getPurposeAdvice(purpose, field.kind, customTemplate)
      if (advice === 'custom') continue
      const id = field.id
      if (!getFieldMasks(field)) {
        const reason = edits.mode === 'card' ? '识别结果不可靠，请核对并修正后再选择展示范围'
          : '至少一处位置不可靠，请在原图中逐处核对并手动画框'
        tips.push({ id, fieldId: id, action: 'review', reason })
      } else if (advice === 'optional') {
        const reason = '请核对这项内容是否适合分享'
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
