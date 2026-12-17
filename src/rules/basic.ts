import type { Field, FieldKind, Purpose, Rect } from '../contracts/index.ts'
import type { RuleEngine } from './index.ts'

// 第一轮只支持整项隐藏。用途仅改变建议，绝不直接改变输出。
const recommended: Record<Purpose, FieldKind[]> = {
  public_post: ['recipient', 'phone', 'address', 'order_id'],
  recommend: ['recipient', 'phone', 'address', 'order_id'],
  customer_support: ['recipient', 'phone', 'address'],
  custom: [],
}

/** 同一字段必须能覆盖每一次出现。返回 null 时，编辑器只能提示手动核对。 */
export function getFieldMasks(field: Field): Rect[] | null {
  if (!field.occurrences.length) return null
  const masks: Rect[] = []
  for (const { rect } of field.occurrences) {
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
      || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0) return null
    masks.push(rect)
  }
  return masks
}

export const basicRules: RuleEngine = {
  suggest({ purpose, fields, edits }) {
    return fields
      .filter(field => recommended[purpose].includes(field.kind))
      .filter(field => !edits.rejectedSuggestionIds.includes(field.id))
      .map(field => {
        const located = getFieldMasks(field)
        return {
          id: field.id, fieldId: field.id,
          action: located ? 'hide' : 'review',
          reason: located ? '当前用途通常无需公开该字段' : '至少一处位置不可靠，请在原图中逐处核对并手动画框',
        }
      })
  },
  resolve({ fields, edits }) {
    if (edits.mode !== 'original') throw new Error('CARD_NOT_AVAILABLE')
    const extraMasks: Rect[] = []
    for (const choice of edits.choices) {
      if (choice.visibility === 'full') continue
      if (choice.visibility !== 'hidden') throw new Error('UNSUPPORTED_VISIBILITY')
      const field = fields.find(item => item.id === choice.fieldId)
      const masks = field && getFieldMasks(field)
      if (!masks) throw new Error('REVIEW_FIELD')
      extraMasks.push(...masks)
    }
    return { mode: 'original', extraMasks }
  },
}
