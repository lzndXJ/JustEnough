<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { Check, ChevronDown, Eye, EyeOff, Hand, Maximize2, Minus, Plus, Redo2, SquareDashed, Trash2, Undo2 } from '@lucide/vue'
import type { Rect, SourceImage } from '../contracts/index.ts'
import { adjustArea, clamp, type Area } from './canvas.ts'
import {
  clientToImagePoint, createRectFromDrag, rectsEqual, rectToPercentStyle, rectToStageBox, resolveMinDragExtent,
  type Point, type ResizeHandle,
} from './masks.ts'
import { useCanvasView, type CanvasZoomTarget } from './useCanvasView.ts'

export type MaskDisplayMode = 'solid' | 'outline'

const props = defineProps<{
  image: SourceImage
  areas: readonly Area[]
  highlight: readonly string[]
  canUndo: boolean
  canRedo: boolean
  sample: boolean
  maskDisplay?: MaskDisplayMode
}>()
const emit = defineEmits<{
  draw: [rect: Rect]
  adjust: [id: string, rect: Rect]
  remove: [id: string]
  hide: [id: string]
  hover: [id: string | undefined]
  select: [id: string | undefined]
  undo: []
  redo: []
}>()

const source = URL.createObjectURL(props.image.file)
const board = ref<HTMLElement>()
const viewport = ref<HTMLElement>()
const stage = ref<HTMLElement>()
const tools = ref<HTMLElement>()
const zoomTrigger = ref<HTMLButtonElement>()
const magnifier = ref<HTMLCanvasElement>()
const { size, ready, scale, pixels, canZoomIn, canZoomOut, isAutoFit, isFitWidth, scrolls, zoom, reveal } = useCanvasView(props.image, viewport, stage)
const displayMode = computed<MaskDisplayMode>(() => props.maskDisplay ?? 'outline')
const drawing = ref(!matchMedia('(pointer: coarse), (max-width: 760px)').matches)
const comparing = ref(false)
const zoomOpen = ref(false)
const selected = ref<string>()
const selection = computed(() => props.areas.find(a => a.id === selected.value && a.kind === 'mask'))
const flashed = ref<string>()
const toolbarPosition = ref<{ left: string; top: string }>()
const handles: ResizeHandle[] = ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']
const draft = shallowRef<Rect>()
let flashTimer: number | undefined
let compareTimer: number | undefined

function select(id?: string) {
  if (id === selected.value) return
  selected.value = id
  emit('select', id)
}

function activate(area: Area) {
  if (comparing.value) return
  if (area.kind === 'guide') {
    select()
    emit('hide', area.id)
  } else if (area.kind === 'mask') select(area.id)
}

function focusArea(event: FocusEvent, area: Area) {
  emit('hover', area.id)
  // 键盘导航跟随当前焦点。指针画框后的程序化聚焦仍需再次点选才显示手柄。
  if (!pointers.size && event.target instanceof HTMLElement && event.target.matches(':focus-visible')) {
    select(area.kind === 'mask' ? area.id : undefined)
  }
}

function focusCanvas() {
  viewport.value?.focus({ preventScroll: true })
}

function removeSelected() {
  const area = selection.value
  if (!area || area.locked) return
  select()
  emit('remove', area.id)
  focusCanvas()
}

function locate(id: string, pick = false) {
  const area = props.areas.find(item => item.id === id)
  if (!area) return
  if (pick) {
    select(id)
    focusCanvas()
  }
  reveal(area.rect)
  flashed.value = id
  window.clearTimeout(flashTimer)
  flashTimer = window.setTimeout(() => { flashed.value = undefined }, 1800)
}

function revealArea(id: string) {
  const area = props.areas.find(item => item.id === id)
  if (area) reveal(area.rect)
}

function linked(id: string) {
  return props.highlight.includes(id) || flashed.value === id
}

function changeZoom(next: CanvasZoomTarget) {
  if (zoomOpen.value) zoomTrigger.value?.focus({ preventScroll: true })
  zoomOpen.value = false
  void zoom(next)
}

function onWheel(e: WheelEvent) {
  if (!e.ctrlKey && !e.metaKey) return
  e.preventDefault()
  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
  const point = { x: e.clientX, y: e.clientY }
  void zoom(scale.value * factor, point, point)
}

function leaveZoom(e: FocusEvent) {
  if (e.relatedTarget instanceof Node && !(e.currentTarget as HTMLElement).contains(e.relatedTarget)) {
    zoomOpen.value = false
  }
}

function placeTools() {
  const area = selection.value
  const view = viewport.value
  if (!area || !view || !stage.value || !tools.value) return
  const image = stage.value.getBoundingClientRect()
  const frame = view.getBoundingClientRect()
  const box = rectToStageBox(area.rect, image, props.image)
  const x = image.left - frame.left + box.x
  const y = image.top - frame.top + box.y
  const { offsetWidth: width, offsetHeight: height } = tools.value
  const maxY = view.clientHeight - height - 6
  const top = y - height - 14
  const bottom = y + box.height + 14
  const visible = x < view.clientWidth && x + box.width > 0 && y < view.clientHeight && y + box.height > 0
  toolbarPosition.value = visible ? {
    left: clamp(x + (box.width - width) / 2, 6, view.clientWidth - width - 6) + 'px',
    top: clamp(top >= 6 ? top : bottom, 6, maxY) + 'px',
  } : undefined
}
watch([selection, tools, size, pixels], placeTools, { flush: 'post' })
watch(selection, area => { if (!area) select() })

// 单指只编辑图内区域。双指按整个画布跟踪，第二指落在图外留白也要取消草稿。
interface Drag {
  pointer: number
  client: Point
  start: Point
  minExtent: number
  scroll: Point
  action: 'draw' | 'pan' | 'select' | 'move' | ResizeHandle
  area: Area | undefined
  moved: boolean
}
let drag: Drag | undefined
const pointers = new Map<number, Point>()

function start(e: PointerEvent) {
  if (comparing.value || e.button !== 0 || !viewport.value || !stage.value) return
  const target = e.target as HTMLElement
  const view = viewport.value
  const client = { x: e.clientX, y: e.clientY }
  view.setPointerCapture(e.pointerId)
  pointers.set(e.pointerId, client)
  if (pointers.size > 1 || !stage.value.contains(target)) {
    cancelDrag()
    select()
    return
  }
  if (!e.isPrimary) return
  const edge = target.dataset.edge as ResizeHandle | undefined
  const id = target.dataset.areaId
  const area = edge ? selection.value : props.areas.find(item => item.id === id)
  const adjusting = area && area.id === selected.value && !area.locked
  const action = adjusting ? edge ?? 'move'
    : !drawing.value ? 'pan' : area?.kind === 'mask' ? 'select' : 'draw'
  if (!area) select()
  const bounds = stage.value.getBoundingClientRect()
  drag = {
    pointer: e.pointerId, client, action, area, moved: false,
    start: clientToImagePoint(e.clientX, e.clientY, bounds, props.image),
    minExtent: resolveMinDragExtent(e.pointerType, bounds, props.image),
    scroll: { x: view.scrollLeft, y: view.scrollTop },
  }
}

function pinch() {
  const [a, b] = pointers.values()
  if (!a || !b) return
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) }
}

function move(e: PointerEvent) {
  if (!pointers.has(e.pointerId) || !viewport.value || !stage.value) return
  const before = pinch()
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  const after = pinch()
  if (before && after) {
    if (before.distance > 0) void zoom(scale.value * after.distance / before.distance, before, after)
    return
  }
  if (!drag || drag.pointer !== e.pointerId) return
  const dx = e.clientX - drag.client.x
  const dy = e.clientY - drag.client.y
  if (!drag.moved && Math.hypot(dx, dy) < (e.pointerType === 'touch' ? 5 : 3)) return
  drag.moved = true
  const { action, start, area, scroll } = drag
  if (action === 'pan') {
    viewport.value.scrollLeft = scroll.x - dx
    viewport.value.scrollTop = scroll.y - dy
    return
  }
  if (action === 'select') return
  const end = clientToImagePoint(e.clientX, e.clientY, stage.value.getBoundingClientRect(), props.image)
  if (action === 'draw') draft.value = createRectFromDrag(start, end, props.image, drag.minExtent)
  else if (area) draft.value = adjustArea(area, action, { x: end.x - start.x, y: end.y - start.y }, props.image)
  if (e.pointerType !== 'mouse') {
    if (draft.value) showDetail(e, end, draft.value)
    else if (magnifier.value) magnifier.value.hidden = true
  }
}

function cancelDrag() {
  drag = undefined
  draft.value = undefined
  if (magnifier.value) magnifier.value.hidden = true
}

function finish(e: PointerEvent) {
  move(e)
  pointers.delete(e.pointerId)
  if (!drag || drag.pointer !== e.pointerId) return
  const { area, action, moved } = drag
  const box = draft.value
  cancelDrag()
  if (!moved && area) activate(area)
  else if (box && action === 'draw') {
    select()
    emit('draw', box)
    void focusManual(box, false)
  } else if (area && box) adjust(area, box)
}

function cancelPointer(e: PointerEvent) {
  pointers.delete(e.pointerId)
  if (drag?.pointer === e.pointerId) cancelDrag()
}

// 放大镜跟随编辑画布的标记样式，不参与文件生成。
function showDetail(e: PointerEvent, end: Point, rect: Rect) {
  const lens = magnifier.value
  const image = stage.value?.querySelector('img')
  const frame = viewport.value?.getBoundingClientRect()
  const ctx = lens?.getContext('2d')
  if (!lens || !image?.naturalWidth || !ctx || !frame) return
  const x = e.clientX - frame.left
  const y = e.clientY - frame.top
  lens.hidden = false
  lens.style.left = clamp(x - 48, 4, frame.width - 100) + 'px'
  lens.style.top = clamp(y > 106 ? y - 130 : y + 34, 4, frame.height - 100) + 'px'
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, lens.width, lens.height)
  ctx.save()
  ctx.translate(96, 96)
  ctx.scale(scale.value * 4, scale.value * 4)
  ctx.translate(-end.x, -end.y)
  ctx.drawImage(image, 0, 0)
  ctx.strokeStyle = getComputedStyle(lens).getPropertyValue('--mask-outline')
  ctx.fillStyle = '#111'
  ctx.lineWidth = 1 / scale.value
  const mark = (box: Rect, solid = false) => {
    if (solid) ctx.fillRect(box.x, box.y, box.width, box.height)
    ctx.strokeRect(box.x, box.y, box.width, box.height)
  }
  const solid = displayMode.value === 'solid'
  for (const item of props.areas) {
    if (item.kind === 'mask') mark(item.rect, solid)
  }
  mark(rect, false)
  ctx.restore()
  ctx.fillStyle = '#111'
  ctx.fillRect(81, 94, 30, 4)
  ctx.fillRect(94, 81, 4, 30)
  ctx.fillStyle = '#fff'
  ctx.fillRect(82, 95, 28, 2)
  ctx.fillRect(95, 82, 2, 28)
}

function endCompare() {
  window.clearTimeout(compareTimer)
  comparing.value = false
}

function beginCompare(e: PointerEvent) {
  if (e.button !== 0 || !e.isPrimary || pointers.size) return
  const trigger = e.currentTarget as HTMLElement
  trigger.setPointerCapture(e.pointerId)
  window.clearTimeout(compareTimer)
  comparing.value = true
}

function accessibleCompare(e: MouseEvent) {
  // 辅助技术可能只派发 click；限制原图的可见时长。
  if (e.detail !== 0) return
  endCompare()
  comparing.value = true
  compareTimer = window.setTimeout(endCompare, 1800)
}

function reset() {
  pointers.clear()
  cancelDrag()
  endCompare()
  zoomOpen.value = false
  select()
  flashed.value = undefined
  emit('hover', undefined)
}

// 焦点跟随父组件确认的新框。指针画框后再点选才显示手柄，键盘添加时可立即微调。
async function focusManual(rect: Rect, pick: boolean) {
  await nextTick()
  const last = props.areas.at(-1)
  if (last?.kind !== 'mask' || last.fieldId || !rectsEqual(last.rect, rect)) return
  if (pick) select(last.id)
  stage.value?.querySelector<HTMLButtonElement>(`[data-area-id="${CSS.escape(last.id)}"]`)?.focus({ preventScroll: true })
}

function adjust(area: Area, rect: Rect) {
  if (rectsEqual(area.rect, rect)) return
  emit('adjust', area.id, rect)
  if (area.fieldId) void focusManual(rect, true)
}

function drawWithKeyboard() {
  const view = viewport.value?.getBoundingClientRect()
  const image = stage.value?.getBoundingClientRect()
  if (!view || !image) return
  const x = view.left + view.width / 2
  const y = view.top + view.height / 2
  const dx = Math.min(view.width, image.width) / 6
  const dy = Math.min(view.height, image.height) / 16
  const rect = createRectFromDrag(
    clientToImagePoint(x - dx, y - dy, image, props.image),
    clientToImagePoint(x + dx, y + dy, image, props.image),
    props.image,
  )
  if (!rect) return
  emit('draw', rect)
  void focusManual(rect, true)
}

function keydown(e: KeyboardEvent) {
  const target = e.target
  if (!(target instanceof HTMLElement) || target.closest('input,textarea,select,[contenteditable]')) return
  if (target.closest('dialog') !== board.value?.closest('dialog') || board.value?.closest('[inert]')) return
  if (e.key === 'Escape' && (pointers.size || selected.value || comparing.value || zoomOpen.value)) {
    e.preventDefault()
    if (zoomOpen.value) zoomTrigger.value?.focus()
    reset()
    return
  }
  if ((e.ctrlKey || e.metaKey) && e.key === '0' && !e.altKey && !e.isComposing) {
    e.preventDefault()
    changeZoom('fit')
    return
  }
  if (!viewport.value?.contains(target)) return
  if (comparing.value || pointers.size || e.altKey || e.metaKey || e.ctrlKey || e.isComposing) return
  const current = selection.value
  if (!current && target === viewport.value && drawing.value && e.key === 'Enter' && !e.repeat) {
    e.preventDefault()
    drawWithKeyboard()
    return
  }
  if (!current || current.locked || (target !== viewport.value && target.dataset.areaId !== current.id)) return
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault()
    removeSelected()
    return
  }
  if (!e.key.startsWith('Arrow')) return
  e.preventDefault()
  const delta = { x: Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft'),
    y: Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp') }
  const box = adjustArea(current, e.shiftKey ? 'se' : 'move', delta, props.image)
  adjust(current, box)
  reveal(box)
}

function outside(e: PointerEvent) {
  if (!(e.target instanceof Node)) return
  if (!zoomTrigger.value?.parentElement?.contains(e.target)) zoomOpen.value = false
  // 工具栏和浮动按钮不经过画布的 pointerdown，也不能让第一指继续提交。
  if (!board.value?.contains(e.target) || (pointers.size && !viewport.value?.contains(e.target))) reset()
}

onMounted(() => {
  window.addEventListener('keydown', keydown)
  window.addEventListener('blur', reset)
  document.addEventListener('visibilitychange', reset)
  document.addEventListener('pointerdown', outside, true)
})
onUnmounted(() => {
  window.removeEventListener('keydown', keydown)
  window.removeEventListener('blur', reset)
  document.removeEventListener('visibilitychange', reset)
  document.removeEventListener('pointerdown', outside, true)
  window.clearTimeout(flashTimer)
  window.clearTimeout(compareTimer)
  URL.revokeObjectURL(source)
})
defineExpose({ locate, revealArea, reset, focusCanvas, drawing })
</script>

<template>
  <section ref="board" class="board" aria-label="原图编辑">
    <div class="toolbar">
      <button type="button" class="draw-tool" :aria-pressed="drawing" aria-label="框选遮挡" title="在图上拖动添加遮挡"
        @click="drawing = true"><SquareDashed /><span>框选</span></button>
      <button type="button" class="pan-tool" :aria-pressed="!drawing" aria-label="移动画布" title="浏览与平移"
        @click="drawing = false"><Hand /><span>浏览</span></button>
      <span class="divider"></span>
      <button type="button" class="icon" title="撤销" aria-label="撤销" :disabled="!canUndo" @click="emit('undo')"><Undo2 /></button>
      <button type="button" class="icon" title="重做" aria-label="重做" :disabled="!canRedo" @click="emit('redo')"><Redo2 /></button>
      <slot name="mode" />
      <div class="zoom-controls" @focusout="leaveZoom">
        <button type="button" class="zoom-auto-fit" aria-label="自适应图片大小" title="自适应图片大小 (Ctrl+0)"
          :aria-pressed="isAutoFit" @click="changeZoom('fit')"><Maximize2 /><span>自适应</span></button>
        <button v-if="size.width >= 490" type="button" aria-label="缩小" class="zoom-out" title="缩小"
          :disabled="!canZoomOut" @click="changeZoom(scale / 1.4)"><Minus /></button>
        <button type="button" ref="zoomTrigger" class="zoom-trigger" aria-label="缩放选项" title="缩放选项"
          :aria-expanded="zoomOpen" @click="zoomOpen = !zoomOpen">
          {{ Math.max(1, Math.round(scale * 100)) }}%<ChevronDown />
        </button>
        <button v-if="size.width >= 490" type="button" aria-label="放大" class="zoom-in" title="放大"
          :disabled="!canZoomIn" @click="changeZoom(scale * 1.4)"><Plus /></button>
        <div v-if="zoomOpen" class="zoom-options">
          <template v-if="size.width < 490">
            <button type="button" class="zoom-in" :disabled="!canZoomIn" @click="changeZoom(scale * 1.4)">放大<Plus /></button>
            <button type="button" class="zoom-out" :disabled="!canZoomOut" @click="changeZoom(scale / 1.4)">缩小<Minus /></button>
          </template>
          <button type="button" class="zoom-fit" :aria-pressed="isAutoFit" @click="changeZoom('fit')">自适应大小</button>
          <button type="button" class="zoom-fit-width" :aria-pressed="isFitWidth" @click="changeZoom('fit-width')">适应宽度</button>
          <button type="button" class="zoom-original" @click="changeZoom(1)">原始大小</button>
        </div>
      </div>
      <button type="button" class="compare" aria-label="按住查看原图" title="按住查看原图" :aria-pressed="comparing"
        @pointerdown="beginCompare" @pointerup="endCompare" @pointercancel="endCompare" @lostpointercapture="endCompare"
        @blur="endCompare" @contextmenu.prevent @click="accessibleCompare"
        @keydown.space.prevent="comparing = true" @keydown.enter.prevent="comparing = true"
        @keyup.space.prevent="endCompare" @keyup.enter.prevent="endCompare">
        <EyeOff v-if="comparing" /><Eye v-else /><span>按住对比</span>
      </button>
    </div>
    <div class="board-view">
      <div class="canvas-area" ref="viewport" role="group" aria-label="截图画布" tabindex="0"
        :aria-description="drawing ? '回车添加遮挡，方向键移动，按住 Shift 和方向键调整大小，删除键删除' : '方向键浏览截图'"
        @pointerdown="start" @pointermove="move" @pointerup="finish" @pointercancel="cancelPointer"
        @lostpointercapture="cancelPointer" @scroll="placeTools" @wheel="onWheel">
        <div class="picture" ref="stage" :class="[displayMode === 'solid' ? 'mask-solid' : 'mask-outline', { comparing, sample, drawing, scrolls, unmeasured: !ready }]"
          :style="{ width: pixels.width + 'px', height: pixels.height + 'px' }">
          <img :src="source" alt="待处理的截图" draggable="false" />
          <template v-if="!comparing">
            <template v-for="area in areas" :key="area.id">
              <div v-if="area.kind === 'clear'" class="field-outline" :class="{ 'is-linked': linked(area.id) }"
                :style="rectToPercentStyle(area.rect, image)" />
              <button v-else type="button" :class="[area.kind, { 'is-linked': linked(area.id), 'is-selected': selected === area.id }]"
                :data-area-id="area.id" :style="rectToPercentStyle(area.rect, image)"
                :aria-pressed="area.kind === 'mask' ? selected === area.id : undefined"
                :aria-label="(area.kind === 'guide' ? '遮挡' : '选中遮挡框') + ' ' + area.label"
                @pointerenter="emit('hover', area.id)" @pointerleave="emit('hover', undefined)"
                @focus="focusArea($event, area)" @blur="emit('hover', undefined)"
                @click="$event.detail === 0 && activate(area)" />
            </template>
            <div v-if="selection && !selection.locked && !draft" class="resize-frame" :style="rectToPercentStyle(selection.rect, image)">
              <span v-for="edge in handles" :key="edge" class="resize-handle" :data-edge="edge"></span>
            </div>
            <div v-if="draft" class="draft" :style="rectToPercentStyle(draft, image)"></div>
          </template>
        </div>
      </div>
      <div v-if="selection && !draft && !comparing" ref="tools" class="area-tools"
        :style="toolbarPosition ?? { visibility: 'hidden' }">
        <span v-if="selection.locked">请在遮挡列表中取消整项勾选</span>
        <button v-else type="button" class="remove-mask" @click="removeSelected">
          <Eye v-if="selection.fieldId" /><Trash2 v-else />{{ selection.fieldId ? '取消遮挡' : '删除手动框' }}
        </button>
        <button type="button" title="取消选中" aria-label="取消选中" @click="select()"><Check /></button>
      </div>
      <canvas hidden ref="magnifier" class="magnifier" width="192" height="192" aria-hidden="true"></canvas>
      <p v-if="comparing" role="status" class="compare-note">正在查看原图</p>
    </div>
  </section>
</template>
