import type { MaskRegion, Rect } from '../contracts/index.ts'

/** 原图尺寸（单位：已解码原图像素）。 */
export interface ImageSize {
  readonly width: number
  readonly height: number
}

/** 画布在视口中的实际渲染矩形（单位：CSS 像素）。 */
export interface StageBox {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** 原图像素坐标系中的二维点，左上角为 (0, 0)。 */
export interface Point {
  readonly x: number
  readonly y: number
}

/** 支持的八方向缩放手柄标识。 */
export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

/** 默认最小遮挡框边长（原图像素），防止缩放时塌缩为不可见或非法矩形。 */
export const DEFAULT_MIN_MASK_SIZE = 12

/** 触屏指针下的最小框选边长（CSS 像素折算前下限），避免手指轻点误生成碎框。 */
export const TOUCH_MIN_DRAG_CSS_PX = 6

/** 遮挡框在画布上进入紧凑外置按钮布局的显示尺寸阈值（CSS 像素）。 */
export const COMPACT_MASK_STAGE_PX = 48

/** 将任意数值限制在闭区间 [min, max] 内。 */
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 计算当前图片尺寸下允许的最小边长，兼顾极小测试图片。 */
function resolveMinSize(image: ImageSize, minSize = DEFAULT_MIN_MASK_SIZE): number {
  const safeMin = Math.max(1, Math.round(minSize))
  const maxAllowed = Math.max(1, Math.floor(Math.min(image.width, image.height)))
  return Math.min(safeMin, maxAllowed)
}

/** 将客户端指针坐标换算为原图像素坐标，并限制在原图范围内。 */
export function clientToImagePoint(
  clientX: number,
  clientY: number,
  stage: StageBox,
  image: ImageSize,
): Point {
  if (stage.width <= 0 || stage.height <= 0 || image.width <= 0 || image.height <= 0) {
    return { x: 0, y: 0 }
  }
  const ratioX = (clientX - stage.left) / stage.width
  const ratioY = (clientY - stage.top) / stage.height
  return {
    x: clamp(Math.round(ratioX * image.width), 0, image.width),
    y: clamp(Math.round(ratioY * image.height), 0, image.height),
  }
}

/**
 * 将原图像素矩形转换为相对画布的百分比定位样式。
 * 画布显示比例变化时，百分比布局始终锚定同一原图区域。
 */
export function rectToPercentStyle(rect: Rect, image: ImageSize) {
  return {
    left: rect.x / image.width * 100 + '%',
    top: rect.y / image.height * 100 + '%',
    width: rect.width / image.width * 100 + '%',
    height: rect.height / image.height * 100 + '%',
  }
}

/** 将原图像素矩形映射到指定画布显示尺寸下的相对 CSS 矩形。 */
export function rectToStageBox(rect: Rect, stage: StageBox, image: ImageSize): Rect {
  return {
    x: rect.x / image.width * stage.width,
    y: rect.y / image.height * stage.height,
    width: rect.width / image.width * stage.width,
    height: rect.height / image.height * stage.height,
  }
}

/** 规范化并裁剪矩形到合法的原图像素边界内，保证满足导出模块校验。 */
export function clampRect(rect: Rect, image: ImageSize, minSize = 1): Rect {
  const limit = resolveMinSize(image, minSize)
  const width = clamp(Math.round(rect.width), limit, image.width)
  const height = clamp(Math.round(rect.height), limit, image.height)
  const x = clamp(Math.round(rect.x), 0, image.width - width)
  const y = clamp(Math.round(rect.y), 0, image.height - height)
  return { x, y, width, height }
}

/** 由框选起点与终点生成原图像素矩形；若宽或高不足最小阈值则返回 undefined。 */
export function createRectFromDrag(
  origin: Point,
  current: Point,
  image: ImageSize,
  minExtent = 1,
): Rect | undefined {
  const left = clamp(Math.round(Math.min(origin.x, current.x)), 0, image.width)
  const top = clamp(Math.round(Math.min(origin.y, current.y)), 0, image.height)
  const right = clamp(Math.round(Math.max(origin.x, current.x)), 0, image.width)
  const bottom = clamp(Math.round(Math.max(origin.y, current.y)), 0, image.height)
  const width = right - left
  const height = bottom - top
  const threshold = Math.max(1, Math.round(minExtent))
  if (width < threshold || height < threshold) return undefined
  return { x: left, y: top, width, height }
}

/** 根据指针类型与当前画布比例计算框选成框所需的最小原图像素跨度。 */
export function resolveMinDragExtent(
  pointerType: string,
  stage: StageBox,
  image: ImageSize,
): number {
  if (pointerType !== 'touch') return 1
  if (stage.width <= 0 || stage.height <= 0) return 1
  const scale = Math.max(image.width / stage.width, image.height / stage.height)
  return clamp(Math.round(TOUCH_MIN_DRAG_CSS_PX * scale), 1, Math.max(1, Math.min(image.width, image.height)))
}

/** 判断遮挡框在当前画布显示尺寸下是否过小，以便外置操作按钮避免挡住手柄。 */
export function isCompactMaskOnStage(
  rect: Rect,
  stage: StageBox,
  image: ImageSize,
  threshold = COMPACT_MASK_STAGE_PX,
): boolean {
  if (stage.width <= 0 || stage.height <= 0 || image.width <= 0 || image.height <= 0) return false
  const rendered = rectToStageBox(rect, stage, image)
  return rendered.width < threshold || rendered.height < threshold
}

/** 生成不与现有手动遮挡框冲突的新标识。 */
export function nextMaskId(masks: readonly MaskRegion[]): string {
  let max = 0
  for (const item of masks) {
    const match = /^manual-(\d+)$/.exec(item.id)
    if (match?.[1]) {
      const parsed = Number(match[1])
      if (parsed > max) max = parsed
    }
  }
  return 'manual-' + (max + 1)
}

/** 判断两个矩形的原图像素坐标是否完全一致。 */
export function rectsEqual(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/** 不可变追加一个经过边界裁剪的手动遮挡框。 */
export function addMask(
  masks: readonly MaskRegion[],
  rect: Rect,
  image: ImageSize,
  id = nextMaskId(masks),
): readonly MaskRegion[] {
  const normalized = clampRect(rect, image, 1)
  return [...masks, { ...normalized, id }]
}

/**
 * 在原图像素坐标系中平移遮挡框。
 * 保持宽高严格不变，仅限制位置不超出原图边界。
 */
export function moveMask(
  mask: MaskRegion,
  deltaX: number,
  deltaY: number,
  image: ImageSize,
): MaskRegion {
  const base = clampRect(mask, image, 1)
  const x = clamp(Math.round(base.x + deltaX), 0, image.width - base.width)
  const y = clamp(Math.round(base.y + deltaY), 0, image.height - base.height)
  return { id: mask.id, x, y, width: base.width, height: base.height }
}

/**
 * 依据八方向手柄与相对于按下起点的原图像素位移缩放遮挡框。
 * 在初始边界上叠加位移，零位移时矩形完全不变；拖动时对边严格固定，并约束最小尺寸与原图边界。
 */
export function resizeMask(
  mask: MaskRegion,
  handle: ResizeHandle,
  deltaX: number,
  deltaY: number,
  image: ImageSize,
  minSize = DEFAULT_MIN_MASK_SIZE,
): MaskRegion {
  const base = clampRect(mask, image, 1)
  const minW = Math.min(resolveMinSize(image, minSize), base.width)
  const minH = Math.min(resolveMinSize(image, minSize), base.height)
  let left = base.x
  let top = base.y
  let right = base.x + base.width
  let bottom = base.y + base.height

  const dx = Math.round(deltaX)
  const dy = Math.round(deltaY)

  if (handle.includes('w')) left = clamp(base.x + dx, 0, right - minW)
  if (handle.includes('e')) right = clamp(right + dx, left + minW, image.width)
  if (handle.includes('n')) top = clamp(base.y + dy, 0, bottom - minH)
  if (handle.includes('s')) bottom = clamp(bottom + dy, top + minH, image.height)

  return {
    id: mask.id,
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  }
}

/** 不可变更新指定标识的遮挡框。 */
export function updateMask(
  masks: readonly MaskRegion[],
  updated: MaskRegion,
  image: ImageSize,
): readonly MaskRegion[] {
  const normalized = clampRect(updated, image, 1)
  return masks.map(item => (item.id === updated.id ? { ...normalized, id: item.id } : item))
}

/** 不可变删除指定标识的遮挡框。 */
export function removeMask(masks: readonly MaskRegion[], id: string): readonly MaskRegion[] {
  return masks.filter(item => item.id !== id)
}
