import type { Field, Rect } from '../contracts/index.ts'

/** 只返回位置可靠的矩形，不能据此断定已经覆盖整个字段。 */
export function knownFieldRects(field: Field): Rect[] {
  return field.occurrences.flatMap(({ rect }) =>
    rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
      && rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 ? [rect] : [])
}

/** 只有全部位置可靠时才能整项勾选。 */
export function getFieldMasks(field: Field): Rect[] | null {
  const masks = knownFieldRects(field)
  return masks.length && masks.length === field.occurrences.length ? masks : null
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width
    && a.y < b.y + b.height && b.y < a.y + a.height
}
