import type {
  EditContext,
  Edits,
  Field,
  FieldChoice,
  FieldKind,
  Mode,
  Rect,
  Visibility,
} from '../contracts/index.ts'
import {
  VISIBILITY_LABELS,
  allowedVisibilities,
  buildFieldChoice,
  getFieldChoice,
  getFieldMasks,
} from './fields.ts'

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
export function setEditorMode(
  { fields, edits }: Pick<EditContext, 'fields' | 'edits'>,
  mode: Mode,
): Edits {
  if (edits.mode === mode) return edits
  const resetChoices = edits.choices.map(choice => (
    buildFieldChoice(choice.fieldId, 'hidden', choice.correctedValue)
  ))
  if (mode === 'card') {
    return {
      ...edits,
      mode,
      rejectedSuggestionIds: [],
      choices: resetChoices,
    }
  }
  const known = new Map(resetChoices.map(choice => [choice.fieldId, choice]))
  return {
    ...edits,
    mode,
    rejectedSuggestionIds: [],
    choices: fields.map(field => known.get(field.id) ?? buildFieldChoice(field.id, 'hidden')),
  }
}

/** 判断两个原图矩形是否存在面积重叠（仅边缘贴合不算重叠）。 */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width
    && b.x < a.x + a.width
    && a.y < b.y + b.height
    && b.y < a.y + a.height
  )
}

function cleanText(raw: string): string | undefined {
  const text = raw.trim()
  if (!text || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) return undefined
  return text
}

function formatDateOnly(value: string): string | undefined {
  const match = /^(\d{4})([-./年])(\d{1,2})([-./月])(\d{1,2})(日)?(?:[T ]?(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/.exec(value)
  if (!match) return undefined
  const [, year, first, month, second, day, suffix] = match
  if (first === '年' ? second !== '月' : first !== second || suffix) return undefined
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
  if (
    date.getUTCFullYear() !== Number(year)
    || date.getUTCMonth() !== Number(month) - 1
    || date.getUTCDate() !== Number(day)
  ) {
    return undefined
  }
  return date.toISOString().slice(0, 10)
}

function formatCityOnly(value: string): string | undefined {
  const place = value
    .replace(/^中国/, '')
    .replace(/^(?:\p{Script=Han}{2,4}省|内蒙古自治区|新疆维吾尔自治区|广西壮族自治区|宁夏回族自治区|西藏自治区)/u, '')
  const city = /^(\p{Script=Han}{2,7}?市)/u.exec(place)?.[1]
  if (!city || /[省区县镇村街路巷弄号楼栋室]/.test(city)) return undefined
  return city
}

/**
 * 按指定可见粒度格式化信息卡展示文本。
 * 只有明确选择 full 才返回清洁全文；解析或格式校验失败时返回 undefined，绝不回退为原文。
 */
export function formatCardDisplayText(
  kind: FieldKind,
  raw: string,
  visibility: Visibility,
): string | undefined {
  if (visibility === 'hidden' || !allowedVisibilities(kind, 'card').includes(visibility)) {
    return undefined
  }
  const cleaned = cleanText(raw)
  if (!cleaned) return undefined
  if (visibility === 'full') return cleaned

  const normalized = cleaned.normalize('NFKC').replace(/\s/g, '')
  switch (visibility) {
    case 'last_four': {
      const number = normalized.replace(/^(?:\(\+?86\)|\+?86)-?/, '')
      if (/^1[3-9]\d-?\d{4}-?\d{4}$/.test(number)) {
        return '*******' + number.slice(-4)
      }
      return undefined
    }
    case 'masked_name': {
      if (/^\p{Script=Han}[\p{Script=Han}·]{1,19}$/u.test(normalized)) {
        const chars = Array.from(normalized)
        return (chars[0] ?? '') + '*'.repeat(chars.length - 1)
      }
      return undefined
    }
    case 'city':
      return formatCityOnly(normalized)
    case 'price_range': {
      const amount = /^(?:¥|CNY|人民币)?(\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,2})?元?$/i.exec(normalized)
      if (!amount?.[1]) return undefined
      const start = Math.floor(Number(amount[1].replaceAll(',', '')) / 500) * 500
      return '¥' + start + '–' + (start + 500)
    }
    case 'date_only':
      return formatDateOnly(normalized)
  }
}

function comparableText(value: string): string {
  return value.normalize('NFKC').replace(/[\s()\-]/g, '').toLowerCase()
}

function collectProtectedSnippets(
  fields: readonly Field[],
  choiceById: ReadonlyMap<string, FieldChoice>,
): readonly { readonly fieldId: string; readonly key: string }[] {
  const protectedList: { readonly fieldId: string; readonly key: string }[] = []
  for (const field of fields) {
    if (!['phone', 'address', 'recipient', 'order_id'].includes(field.kind)) continue
    const choice = choiceById.get(field.id)
    const allowedFull = choice?.visibility === 'full' ? (choice.correctedValue ?? field.value) : undefined
    for (const candidate of [field.value, choice?.correctedValue]) {
      if (!candidate || candidate === allowedFull) continue
      const text = comparableText(candidate)
      const key = field.kind === 'phone' ? text.replace(/^\+?86(?=1\d{10}$)/, '') : text
      if (key.length > 1) protectedList.push({ fieldId: field.id, key })
    }
  }
  return protectedList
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

/**
 * 构建信息卡布局工作台的数据项：
 * - 未明确选择或忽略建议均不算授权（空卡片纳入数为 0）；
 * - 已授权字段按实际脱敏结果展示文本（如 *******0268），并与规则层的冲突拦截条件对齐。
 */
export function buildCardLayoutItems(
  fields: readonly Field[],
  edits: Edits,
): readonly CardLayoutItem[] {
  const choiceById = new Map<string, FieldChoice>()
  for (const field of fields) {
    const choice = getFieldChoice(edits.choices, field.id)
    if (choice) choiceById.set(field.id, choice)
  }
  const protectedSnippets = collectProtectedSnippets(fields, choiceById)

  return orderedFieldsForCard(fields, edits.cardOrder).map(field => {
    const choice = choiceById.get(field.id)
    const corrected = choice?.correctedValue !== undefined && choice.correctedValue !== field.value

    if (!choice || choice.visibility === 'hidden') {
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

    const rects = getFieldMasks(field)
    if (!rects && (choice.correctedValue === undefined || edits.masks.length > 0)) {
      return {
        field,
        text: '（位置缺失或存在手动遮挡框，需核对修正后且无手动框方可输出）',
        corrected,
        authorized: true,
        visibility: choice.visibility,
        visibilityLabel: '需人工复核',
        included: false,
        blockedReason: 'REVIEW_FIELD',
      }
    }

    if (rects?.some(rect => edits.masks.some(mask => rectsOverlap(rect, mask)))) {
      return {
        field,
        text: '（与原图手动画框区域重叠，已阻止写入信息卡）',
        corrected,
        authorized: true,
        visibility: choice.visibility,
        visibilityLabel: '手动框冲突',
        included: false,
        blockedReason: 'REVIEW_FIELD',
      }
    }

    const formatted = formatCardDisplayText(
      field.kind,
      choice.correctedValue ?? field.value,
      choice.visibility,
    )
    if (formatted === undefined) {
      return {
        field,
        text: '（当前文本无法按所选粒度可靠脱敏，不写入信息卡）',
        corrected,
        authorized: true,
        visibility: choice.visibility,
        visibilityLabel: '格式不匹配',
        included: false,
        blockedReason: 'INVALID_FIELD_VALUE',
      }
    }

    const normalized = comparableText(formatted)
    const leaksProtected = protectedSnippets.some(s => s.fieldId !== field.id && normalized.includes(s.key))
    const leaksPhoneInFreeText = (
      (field.kind === 'product' || field.kind === 'other')
      && /1[3-9]\d{9}/.test(normalized)
    )
    if (leaksProtected || leaksPhoneInFreeText) {
      return {
        field,
        text: '（包含未获准公开的敏感内容，已阻止写入信息卡）',
        corrected,
        authorized: true,
        visibility: choice.visibility,
        visibilityLabel: '含受保护内容',
        included: false,
        blockedReason: 'REVIEW_FIELD',
      }
    }

    return {
      field,
      text: formatted,
      corrected,
      authorized: true,
      visibility: choice.visibility,
      visibilityLabel: VISIBILITY_LABELS[choice.visibility],
      included: true,
    }
  })
}
