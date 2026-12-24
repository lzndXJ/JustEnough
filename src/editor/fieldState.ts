import type { Edits, Rect } from '../contracts/index.ts'
import type { Area } from './canvas.ts'
import type { EditorProps } from './index.ts'
import { hideCardEntries, implicitMaskIds } from '../rules/index.ts'
import { addMask, removeMask, updateMask, rectsEqual } from './masks.ts'
import { buildFieldChoice, fieldLabel, getFieldMasks, knownFieldRects } from './fields.ts'

function covers(mask: Rect, rect: Rect) {
  return mask.x <= rect.x && mask.y <= rect.y &&
    mask.x + mask.width >= rect.x + rect.width && mask.y + mask.height >= rect.y + rect.height
}

// 位置级选择沿用 masks。整项隐藏只走 choices，由规则模块在导出时展开。
function spotId(field: string, occurrence: string, rect: Rect) {
  return 'spot:' + encodeURIComponent(field) + ':' + encodeURIComponent(occurrence) +
    ':' + [rect.x, rect.y, rect.width, rect.height].join(',')
}

export function fieldRows({ fields, edits, suggestions }: Pick<EditorProps, 'fields' | 'edits' | 'suggestions'>) {
  const choices = new Map(edits.choices.map(c => [c.fieldId, c.visibility]))
  const implicit = implicitMaskIds(edits)
  const suggested = new Map(suggestions.map(s => [s.fieldId, s]))
  const masks = new Set(edits.masks.map(m => m.id))
  const rejected = new Set(edits.rejectedSuggestionIds)
  // 由手动遮挡框局部 OCR 派生的字段仅用于建立信息卡，不在原图画布上重复生成叠加遮挡框。
  return fields.filter(field => !field.sourceMaskId).map(field => {
    const id = field.id
    const label = fieldLabel(field)
    const detail = field.positionOnly ? '仅定位，姓名未读清'
      : (field.kind === 'phone' || field.kind === 'recipient') && field.value.includes('*') ? '部分已打码'
      : field.kind === 'price' || field.kind === 'date' ? field.value : undefined
    const choice = choices.get(id)
    const keepAll = choice === 'full' && rejected.has(id)
    const suggestion = suggested.get(id)
    const total = field.occurrences.length
    const complete = getFieldMasks(field)
    const available = complete !== null
    const positions = new Set(complete ?? knownFieldRects(field))
    const protectedByCard = available && implicit.has(id)
    const hidden = protectedByCard || (choice === 'hidden' && available)
    const suggestedHide = suggestion?.action === 'hide' && available
    let keptCount = 0
    const areas: Area[] = []
    const coveringMasks: string[] = []
    for (const occurrence of field.occurrences) {
      const rect = occurrence.rect
      if (!rect || !positions.has(rect)) continue
      const key = spotId(id, occurrence.id, rect)
      const masked = hidden || masks.has(key)
      const covered = !masked && edits.masks.find(m => covers(m, rect))
      if (covered) coveringMasks.push(covered.id)
      const retained = keepAll || rejected.has(key)
      if (retained && !masked && !covered) keptCount++
      areas.push({
        id: key, fieldId: id, rect, label,
        kind: masked ? 'mask' : suggestedHide && !covered && !retained ? 'guide' : 'clear',
        locked: protectedByCard || (hidden && total > 1),
      })
    }
    const handCovered = coveringMasks.length
    const count = areas.filter(a => a.kind === 'mask').length
    const pending = areas.filter(a => a.kind === 'guide')
    // 仍有其他位置待核对时，不能将整行标记为已保留。
    const kept = keptCount > 0 && !pending.length
    return {
      id, label, detail, available, kept, keptCount, hidden, protectedByCard, total, count, handCovered, coveringMasks, areas, pending,
      partial: count + handCovered > 0 && count + handCovered < total,
      reviewReason: suggestion?.action === 'review' ? suggestion.reason : undefined,
      review: !kept && !hidden && !!suggestion && (!available || suggestion.action === 'review'),
    }
  })
}

export type FieldRow = ReturnType<typeof fieldRows>[number]

export function canvasAreas(rows: readonly FieldRow[], edits: Edits): Area[] {
  const positions = rows.flatMap(row => row.areas)
  const ids = new Set(positions.map(a => a.id))
  // 无法再关联的旧框依旧作为手动遮挡显示，绝不因识别结果变化静默删除。
  return [...positions, ...edits.masks.filter(m => !ids.has(m.id)).map(rect => ({
    id: rect.id, rect, kind: 'mask' as const, label: '手动遮挡',
  }))]
}

/** 整项改选覆盖该字段此前的所有位置选择，仅对当前用途生效。 */
export function chooseFields(edits: Edits, rows: readonly FieldRow[], hide: boolean): Edits {
  const ids = new Set(rows.filter(row => row.available).map(row => row.id))
  if (!ids.size) return edits
  const spots = new Set(rows.filter(r => ids.has(r.id)).flatMap(row => row.areas.map(a => a.id)))
  // 原地替换已有键，重复选择同一范围不应改变数组顺序或清空重做历史。
  const choices = new Map(edits.choices.map(c => [c.fieldId, c]))
  const rejected = new Set(edits.rejectedSuggestionIds)
  for (const spot of spots) rejected.delete(spot)
  for (const fieldId of ids) {
    choices.set(fieldId, buildFieldChoice(fieldId, hide ? 'hidden' : 'full', choices.get(fieldId)?.correctedValue))
    if (hide) rejected.delete(fieldId)
    else rejected.add(fieldId)
  }
  return {
    ...(hide ? hideCardEntries(edits, ids) : edits),
    choices: [...choices.values()], rejectedSuggestionIds: [...rejected],
    masks: edits.masks.filter(m => !spots.has(m.id)),
  }
}

/** “保留其余”只拒绝未处理的建议，不撤销已选择的单个位置。 */
export function keepVisible(edits: Edits, row: FieldRow): Edits {
  if (row.protectedByCard) return chooseFields(edits, [row], false)
  if (!row.pending.length) return edits
  if (row.pending.length === row.total) return chooseFields(edits, [row], false)
  // 用位置建议的 ID 而非字段 ID，移开其他框时，新露出的位置仍能收到建议。
  const rejected = new Set(edits.rejectedSuggestionIds)
  for (const area of row.pending) rejected.add(area.id)
  return { ...edits, rejectedSuggestionIds: [...rejected] }
}

export function applySuggestions(edits: Edits, rows: readonly FieldRow[]) {
  const pending = rows.filter(row => row.pending.length)
  // 有手动覆盖或逐处保留时只补待处理位置，不能用整项隐藏覆盖用户的决定。
  const selective = (row: FieldRow) => row.handCovered > 0 || row.keptCount > 0
  const next = chooseFields(edits, pending.filter(row => !selective(row)), true)
  const additions = pending.filter(selective).flatMap(row => row.pending)
  if (!additions.length) return next
  return { ...next, masks: [...next.masks, ...additions.map(a => ({ ...a.rect, id: a.id }))] }
}

/** 移动遮挡框是一次显式编辑。调整后变成独立手动框，原位置重新按实际覆盖情况提示。 */
export function editArea(state: Pick<EditorProps, 'edits' | 'image'>, rows: readonly FieldRow[], area: Area, rect?: Rect): Edits {
  const { edits, image } = state
  if (area.locked || area.kind === 'clear' || (rect && rectsEqual(area.rect, rect))) return edits
  const row = rows.find(r => r.id === area.fieldId)
  if (!row) {
    const masks = rect ? updateMask(edits.masks, { ...rect, id: area.id }, image) : removeMask(edits.masks, area.id)
    return { ...edits, masks }
  }
  if (area.kind === 'guide') {
    if (!row.pending.some(item => item.id === area.id)) return edits
    if (row.total === 1) return chooseFields(edits, [row], true)
    // OCR 坐标可能含小数，保留边界到 PNG 编码时统一向外取整。
    return { ...edits, masks: [...edits.masks, { ...area.rect, id: area.id }] }
  }
  if (row.hidden && row.total > 1) return edits
  if (!rect && row.total === 1) return chooseFields(edits, [row], false)
  const rest = removeMask(edits.masks, area.id)
  return {
    ...edits,
    // 移开原图框后保留修正文本，不标记为拒绝建议。切换模式仍须重新授权。
    choices: row.kept ? edits.choices : edits.choices.flatMap(c => {
      if (c.fieldId !== row.id) return [c]
      return c.correctedValue === undefined ? [] : [buildFieldChoice(row.id, 'full', c.correctedValue)]
    }),
    masks: rect ? addMask(rest, rect, image) : rest,
  }
}
