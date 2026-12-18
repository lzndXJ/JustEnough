import type { Rect } from '../contracts/index.ts'
import { moveMask, resizeMask, type ResizeHandle, type ImageSize, type Point } from './masks.ts'

/** 由编辑快照派生的展示项，坐标始终使用已校正方向的原图像素。 */
export interface Area {
  id: string
  rect: Rect
  fieldId?: string
  kind: 'mask' | 'guide' | 'clear'
  label: string
  locked?: boolean
}

export function clamp(value: number, low: number, high: number) {
  return Math.max(low, Math.min(high, value))
}

/** 始终使用按下时的矩形与原图位移，手柄的触控热区不会改变边缘位置。 */
export function adjustArea(area: Area, edge: ResizeHandle | 'move', delta: Point, image: ImageSize): Rect {
  const mask = { ...area.rect, id: area.id }
  if (edge === 'move') return moveMask(mask, delta.x, delta.y, image)
  return resizeMask(mask, edge, delta.x, delta.y, image)
}
