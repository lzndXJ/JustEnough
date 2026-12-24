import type { CardDraftEntry, EditContext, Edits, Field, FieldChoice, Mode, SourceImage, Visibility } from '../contracts/index.ts'
import { basicRules } from './basic.ts'
import { reviewCardFields } from './card.ts'
import { photoAllowed } from './photo.ts'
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

function belongsTo(id: string, fieldId: string) {
  return id === fieldId || id.startsWith('spot:' + encodeURIComponent(fieldId) + ':')
}

/** 在原图重新选择遮挡，即使原图像素没变，也要撤回较早的卡片许可。 */
export function hideCardEntries(edits: Edits, ids: Iterable<string>): Edits {
  if (!edits.cardDraft) return edits
  const entries = new Map(edits.cardDraft.entries)
  for (const id of ids) {
    const entry = entries.get(id)
    if (!entry || entry.choice.visibility === 'hidden') continue
    entries.set(id, { ...entry, choice: { ...entry.choice, visibility: 'hidden' } })
  }
  return { ...edits, cardDraft: { ...edits.cardDraft, entries } }
}

/** 只有新的主动限制才覆盖原图旧的保留决定。卡片全文许可永远不解除原图遮挡。 */
export function withCardLimit(edits: Edits, field: Field, visibility: Visibility): Edits {
  if (edits.mode !== 'card') return visibility === 'hidden' ? hideCardEntries(edits, [field.id]) : edits
  const cardLimits = new Map(edits.cardLimits)
  if (visibility === 'full') {
    if (!cardLimits.delete(field.id)) return edits
    // 原图框移走或定位不全时，旧上限可能是原位置唯一的保护依据。
    const originalMaskIds = new Set(edits.originalMaskIds)
    originalMaskIds.add(field.id)
    return { ...edits, cardLimits, originalMaskIds: [...originalMaskIds] }
  }
  cardLimits.set(field.id, { source: field, visibility })
  const draft = edits.originalDraft
  if (!draft || draft.choices.some(c => c.fieldId === field.id && c.visibility === 'hidden')) {
    return { ...edits, cardLimits }
  }
  const choices = draft.choices.filter(c => c.fieldId !== field.id)
  choices.push({ fieldId: field.id, visibility: 'hidden', automatic: true })
  const rejectedSuggestionIds = draft.rejectedSuggestionIds.filter(id => !belongsTo(id, field.id))
  return { ...edits, cardLimits, originalDraft: { ...draft, choices, rejectedSuggestionIds } }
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
  const corrected = old?.correctedValue === undefined ? {} : { correctedValue: old.correctedValue }
  return replaceChoice(withCardLimit(edits, field, visibility), { fieldId, visibility, ...corrected })
}

/** 换用途时保留已有遮挡。之前允许公开的字段须按新用途重新核对。 */
export function resetForPurpose(edits: Edits): Edits {
  const { originalDraft, cardDraft, originalMaskIds, ...rest } = edits
  // 清掉两边旧用途的许可。空的来源列表让返回时按新用途重新计算原图推荐。
  const manual = originalDraft?.choices.filter(c => c.visibility === 'hidden' && !c.automatic)
  const entries = new Map(cardDraft?.entries)
  for (const [id, entry] of entries) {
    if (entry.choice.correctedValue === undefined) entries.delete(id)
    else entries.set(id, { ...entry, choice: { ...entry.choice, visibility: 'hidden' } })
  }
  return {
    ...rest,
    ...(manual && { originalDraft: { fields: [], choices: manual, rejectedSuggestionIds: [] } }),
    ...(cardDraft && { cardDraft: { entries, photo: undefined } }),
    ...(edits.cardPhoto && { cardPhoto: undefined }),
    rejectedSuggestionIds: [],
    // 撤回旧用途的许可不应阻止新用途推荐。卡片修正仍是手动编辑，需保留并重新授权。
    choices: edits.choices.map(choice => {
      if (choice.visibility === 'hidden') return choice
      if (edits.mode === 'card' && choice.correctedValue !== undefined) return { ...choice, visibility: 'hidden' }
      return { ...choice, visibility: 'hidden', automatic: true }
    }),
  }
}

type ModeContext = Pick<EditContext, 'fields' | 'edits'> & {
  readonly purpose?: EditContext['purpose']
  readonly customTemplate?: EditContext['customTemplate']
  readonly image?: SourceImage
  readonly recognition?: 'idle' | 'loading' | 'ready' | 'unavailable'
}

function enterCard({ fields, edits, image, recognition }: ModeContext): Edits {
  const { cardDraft, choices, rejectedSuggestionIds, ...rest } = edits
  const originalDraft = { fields, choices, rejectedSuggestionIds }
  const original = new Map(choices.map(c => [c.fieldId, c]))
  const cardLimits = new Map(edits.cardLimits)
  const selected: FieldChoice[] = []
  for (const field of fields) {
    const previous = cardDraft?.entries.get(field.id)
    const current = original.get(field.id)
    if (previous && previous.source !== field) {
      cardLimits.set(field.id, { source: field, visibility: 'hidden' })
    } else if (previous) {
      selected.push(previous.choice)
    } else if (current?.correctedValue !== undefined) {
      selected.push({ fieldId: field.id, visibility: 'hidden', correctedValue: current.correctedValue })
    }
  }
  const photo = cardDraft?.photo
  const cardPhoto = photo && image && recognition === 'ready' && photoAllowed(photo, image, fields, edits)
    ? photo : undefined
  // 手选行可能依赖自动推荐行的授权。由 applyCardPurpose 合并后联合审核，输出时仍会再次验证。
  return { ...rest, mode: 'card', originalDraft, choices: selected, rejectedSuggestionIds: [], cardPhoto, cardLimits }
}

/** 只重算来源失效或新识别的字段。无关的整项、逐处保留和移走的遮挡框不变。 */
export function refreshOriginalFields(
  { fields, edits, purpose, customTemplate }: ModeContext, expired: ReadonlySet<string>, rules = basicRules,
): Edits {
  if (!expired.size || edits.mode !== 'original') return edits
  const ids = [...expired]
  const rejectedSuggestionIds = edits.rejectedSuggestionIds.filter(id => !ids.some(fieldId => belongsTo(id, fieldId)))
  const choices: FieldChoice[] = []
  for (const choice of edits.choices) {
    if (!expired.has(choice.fieldId)) choices.push(choice)
    else if (choice.visibility === 'hidden') {
      const { correctedValue, ...protection } = choice
      choices.push(protection)
    }
  }
  const next = { ...edits, choices, rejectedSuggestionIds }
  if (!purpose) return next
  const selected = new Set(choices.map(choice => choice.fieldId))
  const suggestions = rules.suggest({ purpose, ...(customTemplate && { customTemplate }), fields, edits: next })
  for (const { fieldId, action } of suggestions) {
    if (action === 'hide' && expired.has(fieldId) && !selected.has(fieldId)) {
      choices.push({ fieldId, visibility: 'hidden', automatic: true })
      selected.add(fieldId)
    }
  }
  return next
}

function enterOriginal(context: ModeContext): Edits {
  const { fields, edits } = context
  const { originalDraft, choices, cardPhoto, ...rest } = edits
  const byId = new Map(fields.map(field => [field.id, field]))
  const previous = new Set(originalDraft?.fields)
  const stale = new Set(originalDraft?.fields.filter(field => byId.get(field.id) !== field).map(field => field.id))
  // 联合检查当前全部行，保留有效手选和修正文字。冲突解除后也要重新授权。
  const reviews = reviewCardFields(fields, edits)
  const entries = new Map<string, CardDraftEntry>()
  for (const choice of choices) {
    const source = byId.get(choice.fieldId)
    if (!source || choice.automatic || stale.has(choice.fieldId)) continue
    const review = reviews.get(source.id)
    const saved: FieldChoice = choice.visibility === 'hidden' || (review && 'row' in review)
      ? choice : { ...choice, visibility: 'hidden' }
    entries.set(source.id, { source, choice: saved })
  }
  const next: Edits = {
    ...rest, mode: 'original', cardDraft: { entries, photo: cardPhoto },
    choices: originalDraft?.choices.filter(c => byId.has(c.fieldId)) ?? [],
    rejectedSuggestionIds: originalDraft?.rejectedSuggestionIds ?? [],
  }
  for (const field of fields) if (!previous.has(field)) stale.add(field.id)
  return refreshOriginalFields({ ...context, edits: next }, stale)
}

export function changeMode(context: ModeContext, mode: Mode): Edits {
  if (mode === context.edits.mode) return context.edits
  return mode === 'card' ? enterCard(context) : enterOriginal(context)
}
