import type {
  Edits,
  Field,
  FieldChoice,
  FieldKind,
  Rect,
  Suggestion,
  Visibility,
} from '../contracts/index.ts'
import type { EditorProps } from './index.ts'

/** 字段种类的中文展示标签。 */
export const FIELD_KIND_LABELS: Readonly<Record<FieldKind, string>> = {
  recipient: '收件人',
  phone: '手机号码',
  address: '收货地址',
  order_id: '订单编号',
  product: '商品名称',
  price: '金额价格',
  date: '时间日期',
  other: '其他字段',
}

/** 可见范围枚举的中文展示标签。 */
export const VISIBILITY_LABELS: Readonly<Record<Visibility, string>> = {
  hidden: '隐藏遮挡',
  full: '完整显示',
  last_four: '仅留后四位',
  city: '仅留城市',
  masked_name: '姓名脱敏',
  price_range: '价格区间',
  date_only: '仅留日期',
}

/** 各字段种类可选的可见范围列表（首项为最保守的整项隐藏）。 */
const KIND_VISIBILITIES: Readonly<Record<FieldKind, readonly Visibility[]>> = {
  recipient: ['hidden', 'masked_name', 'full'],
  phone: ['hidden', 'last_four', 'full'],
  address: ['hidden', 'city', 'full'],
  order_id: ['hidden', 'full'],
  product: ['hidden', 'full'],
  price: ['hidden', 'price_range', 'full'],
  date: ['hidden', 'date_only', 'full'],
  other: ['hidden', 'full'],
}

/** 获取指定字段种类允许选择的可见范围选项。 */
export function visibilityOptionsFor(kind: FieldKind): readonly {
  readonly value: Visibility
  readonly label: string
}[] {
  return KIND_VISIBILITIES[kind].map(value => ({
    value,
    label: VISIBILITY_LABELS[value],
  }))
}

/** 判断字段是否存在缺失或不可靠的坐标位置（occurrences 为空或含 rect: null）。 */
export function hasUnlocatedOccurrence(field: Field): boolean {
  return field.occurrences.length === 0 || field.occurrences.some(item => item.rect === null)
}

/** 提取字段中所有定位可靠的原图矩形坐标。 */
export function knownFieldRects(field: Field): readonly Rect[] {
  return field.occurrences.flatMap(item => (item.rect ? [item.rect] : []))
}

/** 查找用户对指定字段已做出的明确选择。 */
export function getFieldChoice(
  choices: readonly FieldChoice[],
  fieldId: string,
): FieldChoice | undefined {
  return choices.find(choice => choice.fieldId === fieldId)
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
 * - action === 'hide' 且字段已处于 hidden 状态时视为已处理；
 * - action === 'review' 在用户明确忽略前保留核对提醒。
 */
export function pendingSuggestions(
  edits: Edits,
  suggestions: readonly Suggestion[],
): readonly Suggestion[] {
  const rejected = new Set(edits.rejectedSuggestionIds)
  const hiddenIds = new Set(
    edits.choices.filter(c => c.visibility === 'hidden').map(c => c.fieldId),
  )
  return suggestions.filter(item => {
    if (rejected.has(item.id) || rejected.has(item.fieldId)) return false
    if (item.action === 'hide' && hiddenIds.has(item.fieldId)) return false
    return true
  })
}

/**
 * 采纳一条或多条建议，一次性返回新的不可变 Edits 快照。
 * 仅对 action === 'hide' 的建议自动写入 hidden 选择；review 建议需用户核对处理。
 */
export function acceptSuggestions(
  edits: Edits,
  items: readonly Suggestion[],
): Edits {
  const hideItems = items.filter(item => item.action === 'hide')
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

/** 设置单个字段的可见范围，保留已有的修正文本（如有），并清除该字段的拒绝标记。 */
export function setFieldVisibility(
  edits: Edits,
  fieldId: string,
  visibility: Visibility,
): Edits {
  const prev = getFieldChoice(edits.choices, fieldId)
  const nextChoice = buildFieldChoice(fieldId, visibility, prev?.correctedValue)
  return {
    ...edits,
    choices: upsertChoices(edits.choices, [nextChoice]),
  }
}

/**
 * 修正识别字段的文本值。
 * 契约约束：修正值发生改变后必须撤回旧的可见许可（重置为 hidden），由用户重新选择可见范围。
 * 若输入恢复为原始识别值，则清除 correctedValue。
 */
export function correctFieldValue(
  edits: Edits,
  field: Field,
  nextRawValue: string,
): Edits {
  const normalized = nextRawValue.trim()
  const prev = getFieldChoice(edits.choices, field.id)
  const prevEffective = prev?.correctedValue ?? field.value

  // 若输入为空或与当前有效值相同，则不作变更
  if (!normalized || normalized === prevEffective) return edits

  const restoredToOriginal = normalized === field.value
  const nextChoice = restoredToOriginal
    ? buildFieldChoice(field.id, 'hidden')
    : buildFieldChoice(field.id, 'hidden', normalized)

  return {
    ...edits,
    choices: upsertChoices(edits.choices, [nextChoice]),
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
