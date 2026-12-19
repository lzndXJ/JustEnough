import type {
  Edits,
  Field,
  FieldKind,
  Visibility,
} from '../contracts/index.ts'
import { checkCardText, reviewCardFields } from '../rules/index.ts'
import { VISIBILITY_LABELS } from './fields.ts'

export { rectsOverlap } from '../rules/index.ts'

/** 信息卡单行在编辑器布局视图中的展示状态（与规则模块授权与脱敏输出保持一致）。 */
export interface CardLayoutItem {
  readonly field: Field
  readonly text: string
  readonly corrected: boolean
  readonly authorized: boolean
  readonly visibility: Visibility
  readonly visibilityLabel: string
  readonly included: boolean
  readonly blockedReason?: string
}

/**
 * 切换编辑器模式（原图遮挡 / 信息卡）：
 * - 保留手动遮挡框（masks）、字段修正文本（correctedValue）与卡片排序（cardOrder）；
 * - 撤回所有跨模式的展示许可（重置为 hidden）并清空已忽略建议；
 * - 切回原图模式时，所有已识别字段均保守设为 hidden，防止因缺少选择而恢复原图像素。
 */
export { changeMode as setEditorMode } from '../rules/index.ts'

/** 保留编辑器的可选返回值接口，解析失败时不回退到原文。 */
export function formatCardDisplayText(
  kind: FieldKind,
  raw: string,
  visibility: Visibility,
): string | undefined {
  return checkCardText(kind, raw, visibility).text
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

const invalidFormat = ['格式不匹配', '（当前文本无法按所选粒度可靠脱敏，不写入信息卡）'] as const
const blockMessages = {
  INVALID_FIELD_VALUE: invalidFormat,
  TEXT_REVIEW: ['地址文字需核对', '（请核对地址文字后再展示区县或全文）'],
  UNSUPPORTED_VISIBILITY: invalidFormat,
  MISSING_POSITION: ['需人工复核', '（位置缺失或存在手动遮挡框，需核对修正后且无手动框方可输出）'],
  MANUAL_MASK: ['手动框冲突', '（与原图手动画框区域重叠，已阻止写入信息卡）'],
  PROTECTED_VALUE: ['含受保护内容', '（包含未获准公开的敏感内容，已阻止写入信息卡）'],
  REVIEW_FIELD: ['需人工复核', '（字段或选择存在冲突，请重新核对）'],
} as const

/**
 * 构建信息卡布局工作台的数据项：
 * - 未明确选择或忽略建议均不算授权（空卡片纳入数为 0）；
 * - 已授权字段按实际脱敏结果展示文本（如 *******0268），并与规则层的冲突拦截条件对齐。
 */
export function buildCardLayoutItems(
  fields: readonly Field[],
  edits: Edits,
): readonly CardLayoutItem[] {
  const reviews = reviewCardFields(fields, edits)
  const choices = new Map(edits.choices.map(choice => [choice.fieldId, choice]))
  return orderedFieldsForCard(fields, edits.cardOrder).map(field => {
    const choice = choices.get(field.id)
    const corrected = choice?.correctedValue !== undefined && choice.correctedValue !== field.value
    const review = reviews.get(field.id)
    if (!review || !choice || choice.visibility === 'hidden') {
      return {
        field,
        text: '（未授权展示，不写入信息卡）',
        corrected,
        authorized: false,
        visibility: 'hidden',
        visibilityLabel: choice ? VISIBILITY_LABELS.hidden : '未授权',
        included: false,
      }
    }

    const visibility = choice.visibility
    if ('issue' in review) {
      const reason = review.issue === 'TEXT_REVIEW' && field.kind !== 'address'
        ? ['文字需核对', '（请对照原图核对字段后再展示）'] as const
        : blockMessages[review.issue]
      return {
        field, corrected, visibility, authorized: true, included: false,
        visibilityLabel: reason[0],
        text: reason[1],
        blockedReason: review.issue === 'INVALID_FIELD_VALUE' || review.issue === 'UNSUPPORTED_VISIBILITY'
          ? 'INVALID_FIELD_VALUE' : 'REVIEW_FIELD',
      }
    }
    return {
      field, corrected, visibility, authorized: true, included: true,
      text: review.row.text,
      visibilityLabel: VISIBILITY_LABELS[visibility],
    }
  })
}
