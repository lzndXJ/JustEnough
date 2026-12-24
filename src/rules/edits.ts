import type { EditContext, Edits, Field, FieldChoice, Mode, Visibility } from '../contracts/index.ts'
import { cleanValue, displayText, visibilityOptions } from './visibility.ts'

function replaceChoice(edits: Edits, next: FieldChoice): Edits {
  return {
    ...edits,
    choices: [...edits.choices.filter(item => item.fieldId !== next.fieldId), next],
    rejectedSuggestionIds: edits.rejectedSuggestionIds.filter(id => id !== next.fieldId),
  }
}

function findField(context: EditContext, fieldId: string) {
  const matches = context.fields.filter(field => field.id === fieldId)
  if (matches.length !== 1) throw new Error('REVIEW_FIELD')
  return matches[0]!
}

/** 主动选全文解除限制，但全文许可只在当前用途内有效。 */
export function withCardLimit(edits: Edits, field: Field, visibility: Visibility): Edits {
  if (edits.mode !== 'card') return edits
  const cardLimits = new Map(edits.cardLimits)
  if (visibility === 'full') cardLimits.delete(field.id)
  else cardLimits.set(field.id, { source: field, visibility })
  return { ...edits, cardLimits }
}

/** 不改写 OCR 证据。传 undefined 恢复识别值，两种操作均撤销旧许可。 */
export function correctField(context: EditContext, fieldId: string, value?: string): Edits {
  const field = findField(context, fieldId)
  const correction = value === undefined ? {} : { correctedValue: cleanValue(value) }
  return replaceChoice(withCardLimit(context.edits, field, 'hidden'), { fieldId, visibility: 'hidden', ...correction })
}

/** 对当前值单独授权。修正与授权分两次提交，以便撤销和预览失效。 */
export function setFieldVisibility(context: EditContext, fieldId: string, visibility: Visibility): Edits {
  const field = findField(context, fieldId)
  const { edits } = context
  if (!visibilityOptions(field.kind, edits.mode).includes(visibility)) throw new Error('UNSUPPORTED_VISIBILITY')
  const old = edits.choices.find(choice => choice.fieldId === fieldId)
  if (edits.mode === 'card' && visibility !== 'hidden') {
    displayText(field.kind, old?.correctedValue ?? field.value, visibility)
  }
  return replaceChoice(withCardLimit(edits, field, visibility), { ...old, fieldId, visibility })
}

/** 换用途时保留已有遮挡。之前允许公开的字段须按新用途重新核对。 */
export function resetForPurpose(edits: Edits): Edits {
  return {
    ...edits,
    ...(edits.cardPhoto && { cardPhoto: undefined }),
    rejectedSuggestionIds: [],
    choices: edits.choices.map(choice => ({ ...choice, visibility: 'hidden' })),
  }
}

export function changeMode({ fields, edits }: Pick<EditContext, 'fields' | 'edits'>, mode: Mode): Edits {
  if (mode === edits.mode) return edits
  const reset = resetForPurpose(edits)
  if (mode === 'card') return { ...reset, mode }
  // 卡片中没选的字段默认不可见。回到原图时，不能因缺少选择而恢复这些像素。
  const known = new Map(reset.choices.map(choice => [choice.fieldId, choice]))
  return {
    ...reset, mode,
    choices: fields.map(field => known.get(field.id) ?? { fieldId: field.id, visibility: 'hidden' }),
  }
}
