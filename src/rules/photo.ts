import type { Edits, Field, Rect, SourceImage } from '../contracts/index.ts'
import { overlaps } from './positions.ts'

export const samplePhoto: Rect = { x: 56, y: 174, width: 220, height: 220 }

export function photoAllowed(rect: Rect, image: SourceImage, fields: readonly Field[], edits: Edits) {
  const { x, y, width, height } = rect
  return [x, y, width, height].every(Number.isInteger)
    && x >= 0 && y >= 0 && width >= 8 && height >= 8
    && x + width <= image.width && y + height <= image.height
    && !edits.masks.some(mask => overlaps(rect, mask))
    && !fields.some(field => field.occurrences.some(item => item.rect && overlaps(rect, item.rect)))
}
