import type {
  Edits,
  Field,
  Mode,
  Suggestion,
  Visibility,
} from '../contracts/index.ts'
import { VISIBILITY_LABELS, displayFieldText, getFieldChoice } from './fields.ts'

/** 信息卡单行在编辑器布局视图中的展示状态（最终允许输出的文本仍由规则模块决定）。 */
export interface CardLayoutItem {
  readonly field: Field
  readonly text: string
  readonly corrected: boolean
  readonly visibility: Visibility
  readonly visibilityLabel: string
  readonly included: boolean
  readonly pendingReview: boolean
}

/** 切换编辑器模式（原图遮挡 / 信息卡），完整保留手动遮挡框与字段选择快照。 */
export function setEditorMode(edits: Edits, mode: Mode): Edits {
  if (edits.mode === mode) return edits
  return { ...edits, mode }
}

/**
 * 归一化卡片字段顺序：
 * - 保留 cardOrder 中仍存在于当前 fields 的字段 ID（去重）；
 * - 将未出现在 cardOrder 中的新字段按原始识别顺序追加在末尾。
 */
export function normalizeCardOrder(
  fields: readonly Field[],
  cardOrder: readonly string[],
): readonly string[] {
  const validIds = new Set(fields.map(field => field.id))
  const seen = new Set<string>()
  const result: string[] = []

  for (const id of cardOrder) {
    if (validIds.has(id) && !seen.has(id)) {
      seen.add(id)
      result.push(id)
    }
  }

  for (const field of fields) {
    if (!seen.has(field.id)) {
      seen.add(field.id)
      result.push(field.id)
    }
  }

  return result
}

/** 按归一化后的 cardOrder 返回排序后的字段列表。 */
export function orderedFieldsForCard(
  fields: readonly Field[],
  cardOrder: readonly string[],
): readonly Field[] {
  const map = new Map(fields.map(field => [field.id, field]))
  return normalizeCardOrder(fields, cardOrder)
    .flatMap(id => {
      const item = map.get(id)
      return item ? [item] : []
    })
}

/** 将指定字段在信息卡布局中上移或下移一位，越界时返回原快照。 */
export function moveCardField(
  fields: readonly Field[],
  edits: Edits,
  fieldId: string,
  direction: 'up' | 'down',
): Edits {
  const order = [...normalizeCardOrder(fields, edits.cardOrder)]
  const index = order.indexOf(fieldId)
  if (index === -1) return edits
  const targetIndex = direction === 'up' ? index - 1 : index + 1
  if (targetIndex < 0 || targetIndex >= order.length) return edits

  const current = order[index]!
  order[index] = order[targetIndex]!
  order[targetIndex] = current
  return { ...edits, cardOrder: order }
}

/** 将拖拽字段 fromId 移动到目标字段 toId 所在顺位。 */
export function reorderCardField(
  fields: readonly Field[],
  edits: Edits,
  fromId: string,
  toId: string,
): Edits {
  if (fromId === toId) return edits
  const order = [...normalizeCardOrder(fields, edits.cardOrder)]
  const fromIndex = order.indexOf(fromId)
  const toIndex = order.indexOf(toId)
  if (fromIndex === -1 || toIndex === -1) return edits

  const [moved] = order.splice(fromIndex, 1)
  if (!moved) return edits
  order.splice(toIndex, 0, moved)
  return { ...edits, cardOrder: order }
}

/** 重置信息卡自定义排序，恢复识别原始顺序。 */
export function resetCardOrder(edits: Edits): Edits {
  if (edits.cardOrder.length === 0) return edits
  return { ...edits, cardOrder: [] }
}

/** 构建信息卡布局编辑视图的数据项，区分纳入展示、已隐藏与待确认建议。 */
export function buildCardLayoutItems(
  fields: readonly Field[],
  edits: Edits,
  suggestions: readonly Suggestion[],
): readonly CardLayoutItem[] {
  const rejected = new Set(edits.rejectedSuggestionIds)
  const suggestedIds = new Set(
    suggestions
      .filter(s => !rejected.has(s.id) && !rejected.has(s.fieldId))
      .map(s => s.fieldId),
  )

  return orderedFieldsForCard(fields, edits.cardOrder).map(field => {
    const choice = getFieldChoice(edits.choices, field.id)
    const { text, corrected } = displayFieldText(field, choice)
    const visibility: Visibility = choice?.visibility ?? 'full'
    const pendingReview = choice === undefined && suggestedIds.has(field.id)
    const included = visibility !== 'hidden' && !pendingReview

    return {
      field,
      text,
      corrected,
      visibility,
      visibilityLabel: pendingReview ? '待确认建议' : VISIBILITY_LABELS[visibility],
      included,
      pendingReview,
    }
  })
}
