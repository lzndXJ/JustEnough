import type { Purpose, FieldKind, Rect } from '../contracts/index.ts'
import type { RuleEngine } from './index.ts'

// 第一轮只支持整项隐藏。用途仅改变建议，绝不直接改变输出。
const recommended: Record<Purpose, FieldKind[]> = {
  public_post: ['recipient', 'phone', 'address', 'order_id'],
  recommend: ['recipient', 'phone', 'address', 'order_id'],
  customer_support: ['recipient', 'phone', 'address'],
  custom: [],
}

export const basicRules: RuleEngine = {
  suggest({ purpose, fields, edits }) {
    return fields
      .filter(field => recommended[purpose].includes(field.kind))
      .filter(field => !edits.rejectedSuggestionIds.includes(field.id))
      .map(field => ({
        id: field.id, fieldId: field.id,
        action: field.occurrences.length && field.occurrences.every(item => item.rect) ? 'hide' : 'review',
        reason: '当前用途通常无需公开该字段',
      }))
  },
  resolve({ fields, edits }) {
    if (edits.mode !== 'original') throw new Error('CARD_NOT_AVAILABLE')
    const extraMasks: Rect[] = []
    for (const choice of edits.choices) {
      if (choice.visibility === 'full') continue
      if (choice.visibility !== 'hidden') throw new Error('UNSUPPORTED_VISIBILITY')
      const field = fields.find(item => item.id === choice.fieldId)
      if (!field?.occurrences.length) throw new Error('REVIEW_FIELD')
      for (const occurrence of field.occurrences) {
        if (!occurrence.rect) throw new Error('REVIEW_FIELD')
        extraMasks.push(occurrence.rect)
      }
    }
    return { mode: 'original', extraMasks }
  },
}
