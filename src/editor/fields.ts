import type {
  Edits,
  Field,
  FieldChoice,
  FieldKind,
  Mode,
  Rect,
  Suggestion,
  Visibility,
} from '../contracts/index.ts'
import { getFieldMasks, visibilityOptions, withCardLimit } from '../rules/index.ts'
import { fieldTitle } from '../fieldLabels.ts'
import type { EditorProps } from './index.ts'

/** 字段种类的中文展示标签。 */
export const FIELD_KIND_LABELS: Readonly<Record<FieldKind, string>> = {
  recipient: '收件人',
  phone: '手机号码',
  address: '收货地址',
  order_id: '订单编号',
  product: '商品名称',
  price: '金额',
  date: '日期与时间',
  other: '其他字段',
}

export function fieldLabel(field: Field) {
  if (field.positionOnly) return field.positionOnly === 'maskedName' ? '疑似打码姓名' : '疑似收件人'
  return fieldTitle(field, FIELD_KIND_LABELS[field.kind])
}

/** 提示只列字段名。任一位置缺失时，整项都不会自动遮挡。 */
export function manualReviewNotice(fields: readonly Field[]) {
  const labels = new Set(fields.filter(field => !getFieldMasks(field)).map(fieldLabel))
  return labels.size ? [...labels].join('、') + '未能完整定位，请在原图逐处检查，用「框选」补遮。' : ''
}

/** 可见范围枚举的中文展示标签。 */
export const VISIBILITY_LABELS: Readonly<Record<Visibility, string>> = {
  hidden: '隐藏遮挡',
  full: '完整显示',
  last_two: '仅留后两位',
  last_four: '仅留后四位',
  order_two: '编号后两位',
  order_four: '编号后四位',
  name_edges: '保留首尾',
  district: '仅到区县',
  price_band: '精细区间',
  month_only: '仅留年月',
  city: '仅留城市',
  masked_name: '姓名脱敏',
  price_range: '宽泛区间',
  date_only: '仅留日期',
}

const ORIGINAL_VISIBILITY_LABELS = { ...VISIBILITY_LABELS, hidden: '遮挡', full: '保留' }

export { getFieldMasks }

/** 可见范围与最终交付共用一套规则，原图仅支持整项遮挡或保留。 */
export function allowedVisibilities(kind: FieldKind, mode: Mode = 'original'): readonly Visibility[] {
  return visibilityOptions(kind, mode)
}

/** 获取指定字段种类在当前模式下可展示的可见范围选项及标签。 */
export function visibilityOptionsFor(kind: FieldKind, mode: Mode = 'original'): readonly {
  readonly value: Visibility
  readonly label: string
}[] {
  const labels = mode === 'original' ? ORIGINAL_VISIBILITY_LABELS : VISIBILITY_LABELS
  return allowedVisibilities(kind, mode).map(value => ({
    value,
    label: labels[value],
  }))
}

/** 判断字段是否存在缺失或不可靠的坐标位置。 */
export function hasUnlocatedOccurrence(field: Field): boolean {
  return getFieldMasks(field) === null
}

/** 提取字段中目前已知的合法原图矩形（仅用于画布高亮或虚线核对提示，不代表完整覆盖）。 */
export function knownFieldRects(field: Field): readonly Rect[] {
  return field.occurrences.flatMap(item => (
    item.rect
    && [item.rect.x, item.rect.y, item.rect.width, item.rect.height].every(Number.isFinite)
    && item.rect.x >= 0
    && item.rect.y >= 0
    && item.rect.width > 0
    && item.rect.height > 0
      ? [item.rect]
      : []
  ))
}

/** 查找用户对指定字段已做出的明确选择。 */
export function getFieldChoice(
  choices: readonly FieldChoice[],
  fieldId: string,
): FieldChoice | undefined {
  return choices.find(choice => choice.fieldId === fieldId)
}

/**
 * 判断某字段当前的明确选择在原图模式下是否属于会导致预览报错的无效状态：
 * 1. 选择了原图不支持的部分脱敏粒度；
 * 2. 定位不完整（getFieldMasks 返回 null）却被写入了 hidden。
 */
export function hasInvalidOriginalChoice(field: Field, edits: Edits): boolean {
  if (edits.mode !== 'original') return false
  const choice = getFieldChoice(edits.choices, field.id)
  if (!choice) return false
  if (!allowedVisibilities(field.kind, 'original').includes(choice.visibility)) return true
  if (choice.visibility === 'hidden' && getFieldMasks(field) === null) return true
  return false
}

/** 判断字段在原图模式下是否已被完整、有效地自动遮挡。 */
export function isFieldEffectivelyMasked(field: Field, edits: Edits): boolean {
  const choice = getFieldChoice(edits.choices, field.id)
  if (choice?.visibility !== 'hidden') return false
  if (edits.mode === 'original' && getFieldMasks(field) === null) return false
  return true
}

/** 清除单个字段的选择记录（保留全部手动遮挡框），用于解除原图模式下的无效字段选择。 */
export function clearFieldChoice(edits: Edits, fieldId: string): Edits {
  if (!edits.choices.some(choice => choice.fieldId === fieldId)) return edits
  return {
    ...edits,
    choices: edits.choices.filter(choice => choice.fieldId !== fieldId),
  }
}

/** 批量清除当前原图模式下所有会导致预览失败的无效字段选择，保留全部手动遮挡框。 */
export function clearInvalidOriginalChoices(
  edits: Edits,
  fields: readonly Field[],
): Edits {
  if (edits.mode !== 'original') return edits
  const byId = new Map(fields.map(field => [field.id, field]))
  const nextChoices = edits.choices.filter(choice => {
    const field = byId.get(choice.fieldId)
    if (!field) return false
    return !hasInvalidOriginalChoice(field, edits)
  })
  if (nextChoices.length === edits.choices.length) return edits
  return {
    ...edits,
    choices: nextChoices,
  }
}

/** 获取字段当前展示文本（优先展示用户修正后的文本）及是否已被修正。 */
export function displayFieldText(
  field: Field,
  choice: FieldChoice | undefined,
): { readonly text: string; readonly corrected: boolean } {
  if (choice?.correctedValue !== undefined && choice.correctedValue !== field.value) {
    return { text: choice.correctedValue, corrected: true }
  }
  return { text: field.value, corrected: false }
}

/** 按 exactOptionalPropertyTypes 要求安全构造 FieldChoice，不写入 undefined 属性。 */
export function buildFieldChoice(
  fieldId: string,
  visibility: Visibility,
  correctedValue?: string,
): FieldChoice {
  if (correctedValue !== undefined) {
    return { fieldId, visibility, correctedValue }
  }
  return { fieldId, visibility }
}

function upsertChoices(
  existing: readonly FieldChoice[],
  updates: readonly FieldChoice[],
): readonly FieldChoice[] {
  const map = new Map<string, FieldChoice>()
  for (const item of updates) map.set(item.fieldId, item)
  const result: FieldChoice[] = []
  const seen = new Set<string>()
  for (const item of existing) {
    const replacement = map.get(item.fieldId)
    if (replacement) {
      result.push(replacement)
      seen.add(item.fieldId)
    } else {
      result.push(item)
    }
  }
  for (const item of updates) {
    if (!seen.has(item.fieldId)) result.push(item)
  }
  return result
}

/**
 * 筛选当前仍待用户处理的建议：
 * - 已被拒绝（在 rejectedSuggestionIds 中）的建议不再展示；
 * - action === 'hide' 且字段已处于有效遮挡状态时视为已处理；
 * - action === 'review' 或定位不完整的字段在用户明确忽略前保留核对提醒。
 */
export function pendingSuggestions(
  edits: Edits,
  suggestions: readonly Suggestion[],
  fields?: readonly Field[],
): readonly Suggestion[] {
  const rejected = new Set(edits.rejectedSuggestionIds)
  const byId = fields ? new Map(fields.map(f => [f.id, f])) : undefined
  const hiddenIds = new Set(
    edits.choices
      .filter(c => {
        if (c.visibility !== 'hidden') return false
        if (edits.mode === 'original' && byId) {
          const field = byId.get(c.fieldId)
          if (field && getFieldMasks(field) === null) return false
        }
        return true
      })
      .map(c => c.fieldId),
  )
  return suggestions.filter(item => {
    if (rejected.has(item.id) || rejected.has(item.fieldId)) return false
    if (item.action === 'hide' && hiddenIds.has(item.fieldId)) return false
    return true
  })
}

/**
 * 采纳一条或多条建议，一次性返回新的不可变 Edits 快照。
 * 原图模式下仅对定位完整（getFieldMasks 非空）且 action === 'hide' 的字段写入 hidden。
 */
export function acceptSuggestions(
  edits: Edits,
  items: readonly Suggestion[],
  fields?: readonly Field[],
): Edits {
  const byId = fields ? new Map(fields.map(f => [f.id, f])) : undefined
  const hideItems = items.filter(item => {
    if (item.action !== 'hide') return false
    if (edits.mode === 'original' && byId) {
      const target = byId.get(item.fieldId)
      if (!target || getFieldMasks(target) === null) return false
    }
    return true
  })
  if (!hideItems.length) return edits
  const acceptedIds = new Set(hideItems.flatMap(item => [item.id, item.fieldId]))
  const updates = hideItems.map(item => {
    const prev = getFieldChoice(edits.choices, item.fieldId)
    return buildFieldChoice(item.fieldId, 'hidden', prev?.correctedValue)
  })
  return {
    ...edits,
    choices: upsertChoices(edits.choices, updates),
    rejectedSuggestionIds: edits.rejectedSuggestionIds.filter(id => !acceptedIds.has(id)),
  }
}

/** 拒绝（忽略）指定建议，将其标识记录到 rejectedSuggestionIds 中。 */
export function rejectSuggestion(edits: Edits, suggestion: Suggestion): Edits {
  if (edits.rejectedSuggestionIds.includes(suggestion.id)) return edits
  return {
    ...edits,
    rejectedSuggestionIds: [...edits.rejectedSuggestionIds, suggestion.id],
  }
}

/**
 * 设置单个字段的可见范围，保留已有的修正文本（如有）。
 * 自动拦截当前模式不支持的可见粒度，并阻止在原图模式将缺坐标字段标为 hidden。
 */
export function setFieldVisibility(
  edits: Edits,
  field: Field,
  visibility: Visibility,
): Edits {
  if (!allowedVisibilities(field.kind, edits.mode).includes(visibility)) return edits
  if (edits.mode === 'original' && visibility === 'hidden' && getFieldMasks(field) === null) {
    return edits
  }
  const prev = getFieldChoice(edits.choices, field.id)
  const nextChoice = buildFieldChoice(field.id, visibility, prev?.correctedValue)
  return {
    ...withCardLimit(edits, field, visibility),
    choices: upsertChoices(edits.choices, [nextChoice]),
    rejectedSuggestionIds: edits.rejectedSuggestionIds.filter(id => id !== field.id),
  }
}

/**
 * 修正识别字段的文本值。
 * 契约约束：
 * - 修正值发生改变后必须撤回旧的可见许可（重置为 hidden），由用户重新选择可见范围；
 * - 原图模式下若字段定位不完整（getFieldMasks 返回 null），禁止写入会导致 REVIEW_FIELD 的 hidden 选择；
 * - 恢复原始识别值会清除 correctedValue，明确确认低置信度原文除外。
 */
export function correctFieldValue(
  edits: Edits,
  field: Field,
  nextRawValue: string,
): Edits {
  if (edits.mode === 'original' && getFieldMasks(field) === null) {
    return edits
  }
  const normalized = nextRawValue.trim()
  if (!normalized || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(normalized)) return edits
  const prev = getFieldChoice(edits.choices, field.id)
  const prevEffective = prev?.correctedValue ?? field.value

  // 地址可能定位可靠但原文需核对。确认无误也要先撤回展示许可。
  const confirming = edits.mode === 'card' && field.needsTextReview && prev?.correctedValue === undefined
  if (normalized === prevEffective && !confirming) return edits

  const restoredToOriginal = normalized === field.value && !confirming
  const nextChoice = restoredToOriginal
    ? buildFieldChoice(field.id, 'hidden')
    : buildFieldChoice(field.id, 'hidden', normalized)

  return {
    ...withCardLimit(edits, field, 'hidden'),
    choices: upsertChoices(edits.choices, [nextChoice]),
    rejectedSuggestionIds: edits.rejectedSuggestionIds.filter(id => id !== field.id),
  }
}

/** 识别状态对应的提示文案与视觉状态分类。 */
export function describeRecognition(
  recognition: EditorProps['recognition'],
  fieldCount: number,
  sample = false,
): { readonly tone: 'loading' | 'ready' | 'muted'; readonly text: string } {
  if (recognition === 'loading') {
    return { tone: 'loading', text: '正在本地识别截图字段，你可同时手动画框…' }
  }
  if (recognition === 'ready') {
    if (fieldCount > 0) {
      return {
        tone: 'ready',
        text: sample
          ? `示例预设字段（共 ${fieldCount} 项），可勾选遮挡或展开编辑`
          : `本地识别完成（共 ${fieldCount} 项字段），请核对建议与位置`,
      }
    }
    return { tone: 'muted', text: '未识别到结构化字段，请直接在画布上框选要隐藏的内容。' }
  }
  if (recognition === 'unavailable') {
    return { tone: 'muted', text: '本地识别尚未接入或不可用，请直接框选要隐藏的姓名、电话或其他内容。' }
  }
  return { tone: 'muted', text: '等待本地识别启动，可先在画布上拖动画框。' }
}
