import type { CustomPurposeTemplate, EditContext, Edits, FieldChoice, FieldKind, Purpose, Rect, Suggestion, Visibility } from '../contracts/index.ts'
import type { RuleEngine } from './index.ts'
import { getFieldMasks, knownFieldRects } from './positions.ts'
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

const cardDefaults: Record<Purpose, Partial<Record<FieldKind, Visibility>>> = {
  public_post: { product: 'full', price: 'price_range' },
  recommend: { product: 'full', price: 'full' },
  customer_support: { product: 'full', order_id: 'full', price: 'full', date: 'full' },
  custom: {},
}

const customCardSafeKinds: ReadonlySet<FieldKind> = new Set(['product', 'price', 'order_id', 'date'])

function cardVisibilityFor(purpose: Purpose, kind: FieldKind, customTemplate?: CustomPurposeTemplate): Visibility | undefined {
  if (purpose === 'custom' && customTemplate) {
    if (customTemplate.hideKinds.includes(kind)) return undefined
    return customCardSafeKinds.has(kind) ? 'full' : undefined
  }
  return cardDefaults[purpose][kind]
}

/** 仅在进入信息卡或更换用途时重建选项。普通编辑、撤销和异步局部识别不重新勾选。 */
export function applyCardPurpose({ purpose, customTemplate, fields, edits }: EditContext, manuallyHidden: ReadonlySet<string>): Edits {
  if (edits.mode !== 'card') return edits
  const hidden = new Set(manuallyHidden)
  for (const choice of edits.originalDraft?.choices ?? []) {
    if (choice.visibility === 'hidden' && !choice.automatic) hidden.add(choice.fieldId)
  }
  // 只有同用途且已经核对来源的卡片选择可恢复。原图的 full 不会进入这里。
  const restored = new Map(edits.originalDraft ? edits.choices
    .filter(c => !c.automatic && c.visibility !== 'hidden' && !manuallyHidden.has(c.fieldId))
    .map(c => [c.fieldId, c]) : [])
  const corrected = edits.choices.filter(c => c.correctedValue !== undefined)
  const excluded = new Set(corrected.map(c => c.fieldId))
  const cardLimits = new Map(edits.cardLimits)
  const choices: FieldChoice[] = corrected.filter(c => !restored.has(c.fieldId)).map(c => ({ ...c, visibility: 'hidden' }))
  for (const field of fields) {
    const limit = cardLimits.get(field.id)
    if (limit && limit.source !== field) {
      cardLimits.set(field.id, { source: field, visibility: 'hidden' })
      continue
    }
    const prior = restored.get(field.id)
    if (prior) {
      choices.push(prior)
      continue
    }
    if (hidden.has(field.id) || excluded.has(field.id)) continue
    const recommended = cardVisibilityFor(purpose, field.kind, customTemplate)
    if (!recommended || limit?.visibility === 'hidden') continue
    // 晒单允许两种价格区间，但不沿用旧用途主动选择的精确价。
    const visibility = limit?.visibility ?? recommended
    if (field.needsTextReview || field.positionOnly
      || field.sourceMaskId || field.occurrences.some(o => o.sourceMaskId) || !getFieldMasks(field)) continue
    choices.push({ fieldId: field.id, visibility, automatic: true })
  }
  // 按实际成图的规则联合检查，避免某行夹带其他受保护内容，或与手动框冲突。
  const reviews = reviewCardFields(fields, { ...edits, choices })
  return {
    ...edits, cardLimits,
    choices: choices.flatMap((choice): FieldChoice[] => {
      const result = reviews.get(choice.fieldId)
      if (choice.visibility === 'hidden' || (result && 'row' in result)) return [choice]
      return choice.correctedValue === undefined ? [] : [{ ...choice, visibility: 'hidden' }]
    }),
  }
}

/** 原图缺少整项决定时，信息卡限制仍保护所有已知位置。 */
export function implicitMaskIds(edits: Edits) {
  const ids = new Set<string>()
  if (edits.mode !== 'original') return ids
  const decided = new Set(edits.choices.map(choice => choice.fieldId))
  for (const id of [...(edits.cardLimits?.keys() ?? []), ...(edits.originalMaskIds ?? [])]) {
    if (!decided.has(id)) ids.add(id)
  }
  return ids
}

export const basicRules: RuleEngine = {
  suggest({ purpose, customTemplate, fields, edits }) {
    const tips: Suggestion[] = []
    for (const field of fields) {
      // 来源于手动遮挡框的局部 OCR 提取字段已处于遮挡态，不重复弹出原图遮挡建议。
      if (field.sourceMaskId && edits.mode === 'original') continue
      if (edits.rejectedSuggestionIds.includes(field.id)) continue
      // 原图只能遮整项。每次按用途重算时补回保护，不把临时遮挡写成卡片的「不分享」。
      const limited = edits.mode === 'original' && edits.cardLimits?.has(field.id)
      const advice = limited ? 'hide' : getPurposeAdvice(purpose, field.kind, customTemplate)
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
        const reason = limited ? '信息卡已限制展示范围，原图需遮挡完整内容' : '当前用途通常无需公开该字段'
        tips.push({ id, fieldId: id, action: 'hide', reason })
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
    // 定位不完整时编辑器无法整项勾选。没有明确保留决定时，导出仍须保护全部已知位置。
    for (const id of implicitMaskIds(edits)) {
      const field = byId.get(id)
      if (field) extraMasks.push(...knownFieldRects(field))
    }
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
