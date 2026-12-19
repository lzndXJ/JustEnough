import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, type Ref } from 'vue'
import type { Rect, SourceImage } from '../contracts/index.ts'
import { rectToStageBox } from './masks.ts'
import { clamp } from './canvas.ts'

export type CanvasZoomTarget = number | 'fit' | 'fit-width'

/** 缩放只影响 DOM 视图，所有遮挡与命中测试共用同一张图片的边界。 */
export function useCanvasView(image: SourceImage, viewport: Ref<HTMLElement | undefined>, stage: Ref<HTMLElement | undefined>) {
  const size = shallowRef({ width: 0, height: 0 })
  const ready = ref(false)
  const tall = image.height > image.width * 1.6
  const wide = image.width > image.height * 2.3
  const mode = ref<CanvasZoomTarget | 'read'>(tall || wide ? 'read' : 'fit')
  // 自适应图片大小：大图等比缩小完整显示，小图保持原始像素（上限 100%）避免糊化。
  const fit = computed(() => {
    if (!size.value.width || !size.value.height) return 1
    return Math.min(size.value.width / image.width, size.value.height / image.height, 1)
  })
  const fitWidth = computed(() => {
    if (!size.value.width) return 1
    return Math.min(size.value.width / image.width, 1)
  })
  const minimum = computed(() => Math.min(fit.value, 1))
  const scale = computed(() => {
    if (mode.value === 'fit') return fit.value
    if (mode.value === 'fit-width') return fitWidth.value
    if (mode.value === 'read') {
      return tall ? Math.min(size.value.width / image.width, 600 / image.width, 1)
        : Math.min(size.value.height / image.height, 420 / image.height, 1)
    }
    return Math.max(minimum.value, mode.value)
  })
  const isAutoFit = computed(() => mode.value === 'fit')
  const isFitWidth = computed(() => mode.value === 'fit-width')
  const pixels = computed(() => {
    // 视口尚未完成首次测量前不按原图尺寸撑开，避免出现先按 100% 放置再闪缩到自适应的问题。
    if (!ready.value) return { width: 0, height: 0 }
    return {
      width: Math.max(1, image.width * scale.value),
      height: Math.max(1, image.height * scale.value),
    }
  })
  const scrolls = computed(() => ready.value && (pixels.value.width > size.value.width + 1 || pixels.value.height > size.value.height + 1))
  const canZoomIn = computed(() => scale.value < 8)
  const canZoomOut = computed(() => scale.value > minimum.value)

  function readContentSize(el: HTMLElement) {
    const style = getComputedStyle(el)
    const width = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const height = el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    return { width: Math.max(0, width), height: Math.max(0, height) }
  }

  function applySize(width: number, height: number) {
    if (width <= 0 || height <= 0) return
    if (ready.value && Math.abs(size.value.width - width) < 0.5 && Math.abs(size.value.height - height) < 0.5) return
    size.value = { width, height }
    ready.value = true
  }

  const observer = new ResizeObserver(([entry]) => {
    if (entry) applySize(entry.contentRect.width, entry.contentRect.height)
  })
  onMounted(() => {
    if (!viewport.value) return
    // 在首次绘制前同步读取内容区尺寸，确保首帧即按最终自适应尺寸渲染。
    const initial = readContentSize(viewport.value)
    applySize(initial.width, initial.height)
    observer.observe(viewport.value)
  })
  onUnmounted(() => observer.disconnect())

  function center() {
    const bounds = viewport.value!.getBoundingClientRect()
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
  }

  // 缩放前后把同一个原图位置对齐到双指或鼠标中心，避免放大时画面跳回左上角。
  async function zoom(target: CanvasZoomTarget, from = center(), to = from) {
    const area = viewport.value
    const picture = stage.value
    if (!area || !picture) return
    const before = picture.getBoundingClientRect()
    const x = (from.x - before.left) / before.width
    const y = (from.y - before.top) / before.height
    mode.value = typeof target === 'string' ? target : clamp(target, minimum.value, 8)
    await nextTick()
    if (!picture.isConnected) return
    if (target === 'fit') {
      area.scrollLeft = 0
      area.scrollTop = 0
      return
    }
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

  return { size, ready, scale, pixels, scrolls, canZoomIn, canZoomOut, isAutoFit, isFitWidth, zoom, reveal }
}
