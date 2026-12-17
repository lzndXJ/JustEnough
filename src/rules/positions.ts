import type { Field, Rect } from '../contracts/index.ts'

/** 同一字段必须能覆盖每一次出现。返回 null 时，编辑器只能提示手动核对。 */
export function getFieldMasks(field: Field): Rect[] | null {
  if (!field.occurrences.length) return null
  const masks: Rect[] = []
  for (const { rect } of field.occurrences) {
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
      || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0) return null
    masks.push(rect)
  }
  return masks
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width
    && a.y < b.y + b.height && b.y < a.y + a.height
}
