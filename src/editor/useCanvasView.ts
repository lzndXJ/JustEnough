import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, type Ref } from 'vue'
import type { Rect, SourceImage } from '../contracts/index.ts'
import { rectToStageBox } from './masks.ts'
import { clamp } from './canvas.ts'

/** 缩放只影响 DOM 视图，所有遮挡与命中测试共用同一张图片的边界。 */
export function useCanvasView(image: SourceImage, viewport: Ref<HTMLElement | undefined>, stage: Ref<HTMLElement | undefined>) {
  const size = shallowRef({ width: 0, height: 0 })
  const tall = image.height > image.width * 1.6
  const wide = image.width > image.height * 2.3
  const mode = ref<number | 'fit' | 'read'>(tall || wide ? 'read' : 'fit')
  const fit = computed(() => Math.min(size.value.width / image.width, size.value.height / image.height, 4))
  const minimum = computed(() => Math.min(fit.value, 1))
  const scale = computed(() => {
    if (mode.value === 'fit') return fit.value
    if (mode.value === 'read') {
      return tall ? Math.min(size.value.width / image.width, 600 / image.width, 1)
        : Math.min(size.value.height / image.height, 420 / image.height, 1)
    }
    return Math.max(minimum.value, mode.value)
  })
  const pixels = computed(() => ({
    width: Math.max(1, image.width * scale.value),
    height: Math.max(1, image.height * scale.value),
  }))
  const scrolls = computed(() => pixels.value.width > size.value.width + 1 || pixels.value.height > size.value.height + 1)
  const canZoomIn = computed(() => scale.value < 8)
  const canZoomOut = computed(() => scale.value > minimum.value)
  const observer = new ResizeObserver(([entry]) => {
    if (entry) size.value = entry.contentRect
  })
  onMounted(() => { if (viewport.value) observer.observe(viewport.value) })
  onUnmounted(() => observer.disconnect())

  function center() {
    const bounds = viewport.value!.getBoundingClientRect()
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
  }

  // 缩放前后把同一个原图位置对齐到双指中心，避免放大时画面跳回左上角。
  async function zoom(target: number | 'fit', from = center(), to = from) {
    const area = viewport.value
    const picture = stage.value
    if (!area || !picture) return
    const before = picture.getBoundingClientRect()
    const x = (from.x - before.left) / before.width
    const y = (from.y - before.top) / before.height
    mode.value = target === 'fit' ? target : clamp(target, minimum.value, 8)
    await nextTick()
    if (!picture.isConnected) return
    const after = picture.getBoundingClientRect()
    area.scrollLeft += after.left + x * after.width - to.x
    area.scrollTop += after.top + y * after.height - to.y
  }

  function reveal(box: Rect) {
    const area = viewport.value
    const picture = stage.value
    if (!area || !picture) return
    const bounds = picture.getBoundingClientRect()
    const view = area.getBoundingClientRect()
    const visible = rectToStageBox(box, bounds, image)
    const x = bounds.left + visible.x
    const y = bounds.top + visible.y
    const { width: w, height: h } = visible
    if (x < view.left || x + w > view.right) area.scrollLeft += x + w / 2 - view.left - area.clientWidth / 2
    if (y < view.top || y + h > view.bottom) area.scrollTop += y + h / 2 - view.top - area.clientHeight / 2
  }

  return { size, scale, pixels, scrolls, canZoomIn, canZoomOut, zoom, reveal }
}
