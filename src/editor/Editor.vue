<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, onMounted, onUnmounted, watch } from 'vue'
import { ArrowRight, Check, Eye, EyeOff, Hash, MapPin, Phone, Redo2, ScanLine, SquareDashed, Trash2, Undo2, User, X } from '@lucide/vue'
import type { Edits, Field, MaskRegion, Rect } from '../contracts/index.ts'
import type { EditorEmits, EditorProps } from './index.ts'
import {
  clearHistory,
  createHistory,
  isEditableTarget,
  matchHistoryShortcut,
  pushHistory,
  redoHistory,
  undoHistory,
  type HistoryState,
} from './history.ts'
import {
  addMask,
  clientToImagePoint,
  createRectFromDrag,
  isCompactMaskOnStage,
  moveMask,
  nextMaskId,
  rectToPercentStyle,
  rectsEqual,
  removeMask,
  resizeMask,
  resolveMinDragExtent,
  updateMask,
  type Point,
  type ResizeHandle,
  type StageBox,
} from './masks.ts'

type Interaction =
  | { readonly kind: 'draw'; readonly origin: Point; readonly pointer: number; readonly minExtent: number }
  | { readonly kind: 'move'; readonly initial: MaskRegion; readonly origin: Point; readonly pointer: number }
  | { readonly kind: 'resize'; readonly initial: MaskRegion; readonly handle: ResizeHandle; readonly origin: Point; readonly pointer: number }

const resizeHandles: readonly { readonly id: ResizeHandle; readonly label: string }[] = [
  { id: 'nw', label: '从左上角缩放遮挡框' },
  { id: 'n', label: '从上边缩放遮挡框' },
  { id: 'ne', label: '从右上角缩放遮挡框' },
  { id: 'e', label: '从右边缩放遮挡框' },
  { id: 'se', label: '从右下角缩放遮挡框' },
  { id: 's', label: '从下边缩放遮挡框' },
  { id: 'sw', label: '从左下角缩放遮挡框' },
  { id: 'w', label: '从左边缩放遮挡框' },
]

const props = defineProps<EditorProps>()
const emit = defineEmits<EditorEmits>()
const source = ref(URL.createObjectURL(props.image.file))
const comparing = ref(false)
const touchMode = ref(false)
const workspaceEl = ref<HTMLDivElement>()
const stage = ref<HTMLDivElement>()
const stageBox = shallowRef<StageBox>({ left: 0, top: 0, width: 0, height: 0 })
const selectedId = ref<string>()
const draft = shallowRef<Rect>()
const activeMask = shallowRef<MaskRegion>()
const history = shallowRef<HistoryState>(createHistory())
let interaction: Interaction | undefined
let resizeObserver: ResizeObserver | undefined

const fields = {
  recipient: { icon: User, label: '收件人' }, phone: { icon: Phone, label: '手机号码' },
  address: { icon: MapPin, label: '收货地址' }, order_id: { icon: Hash, label: '订单编号' },
}
function info(field: Field) {
  return fields[field.kind as keyof typeof fields] ?? { icon: ScanLine, label: '其他字段' }
}

const hidden = computed(() => new Set(props.edits.choices
  .filter(choice => choice.visibility === 'hidden').map(choice => choice.fieldId)))
const suggested = computed(() => new Set(props.suggestions
  .filter(item => item.action === 'hide').map(item => item.fieldId)))
const remaining = computed(() => [...suggested.value].filter(id => !hidden.value.has(id)))
const fieldMasks = computed(() => props.fields.filter(f => hidden.value.has(f.id))
  .flatMap(f => f.occurrences.flatMap(o => o.rect ? [o.rect] : [])))
const manualMasks = computed(() => props.edits.masks.map(mask => (
  activeMask.value && activeMask.value.id === mask.id ? activeMask.value : mask
)))
const selectedMask = computed(() => manualMasks.value.find(mask => mask.id === selectedId.value))
const totalMasks = computed(() => props.edits.masks.length + fieldMasks.value.length)
const outlines = computed(() => props.fields.filter(f => remaining.value.includes(f.id))
  .flatMap(f => f.occurrences.flatMap(o => o.rect ? [o.rect] : [])))
const canUndo = computed(() => history.value.past.length > 0)
const canRedo = computed(() => history.value.future.length > 0)

const canvasTip = computed(() => {
  if (comparing.value) return '原图对比中，点击「返回编辑」继续'
  if (selectedMask.value) {
    return touchMode.value
      ? '单指拖动遮挡框可移动，拖动边角手柄可缩放，点击删除图标移除'
      : '拖动遮挡框可移动，拖动边角手柄可缩放，按 Delete 删除'
  }
  return '拖动空白处添加遮挡框，点击已有框可移动、缩放或删除'
})

/** 刷新画布当前显示矩形，用于触屏阈值与紧凑遮挡框布局判断。 */
function syncStageBox(): StageBox {
  if (!stage.value) return stageBox.value
  const rect = stage.value.getBoundingClientRect()
  const next = { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
  stageBox.value = next
  return next
}

function isCompactMask(mask: MaskRegion): boolean {
  // 两侧各有 28px 的触控手柄，中间至少留出 16px 用于移动。
  return isCompactMaskOnStage(mask, stageBox.value, props.image, 72)
}

function isNearTopEdge(mask: MaskRegion): boolean {
  return mask.y / props.image.height * stageBox.value.height < 62
}

/** 提交新的不可变编辑快照；若无实质变更则忽略，不污染历史栈。 */
function commit(next: Edits) {
  const result = pushHistory(history.value, props.edits, next)
  if (!result.changed) return
  history.value = result.state
  comparing.value = false
  emit('update:edits', next)
}

/** 将键盘焦点移至指定手动遮挡框，若目标不存在则回落到可聚焦的工作区容器。 */
function focusMaskOrWorkspace(maskId?: string) {
  void nextTick(() => {
    if (maskId && stage.value) {
      const target = stage.value.querySelector<HTMLElement>(`[data-mask-id="${maskId}"]`)
      if (target) {
        target.focus({ preventScroll: true })
        return
      }
    }
    const active = document.activeElement
    if (!active || active === document.body || !workspaceEl.value?.contains(active)) {
      workspaceEl.value?.focus({ preventScroll: true })
    }
  })
}

/** 执行一步撤销或重做，并清理未完成的拖动状态，每次仅发一次更新。 */
function step(direction: 'undo' | 'redo') {
  const result = direction === 'undo'
    ? undoHistory(history.value, props.edits)
    : redoHistory(history.value, props.edits)
  if (!result.target) return
  resetInteraction()
  history.value = result.state
  comparing.value = false
  emit('update:edits', result.target)
  focusMaskOrWorkspace(selectedId.value)
}

function select(ids: string[], hide: boolean) {
  const rest = props.edits.choices.filter(choice => !ids.includes(choice.fieldId))
  commit({
    ...props.edits,
    choices: [...rest, ...ids.map(fieldId => ({ fieldId, visibility: hide ? 'hidden' as const : 'full' as const }))],
  })
}

function location(rect: Rect) {
  return rectToPercentStyle(rect, props.image)
}

/** 读取当前画布视口位置并将指针换算为原图像素坐标。 */
function position(event: PointerEvent): Point {
  const area = syncStageBox()
  return clientToImagePoint(event.clientX, event.clientY, area, props.image)
}

/** 清理正在进行的画框、移动或缩放临时态。 */
function resetInteraction() {
  draft.value = undefined
  activeMask.value = undefined
  interaction = undefined
}

// 第二根手指即使落在画布外，也要先放弃第一根手指尚未提交的操作。
function interruptGesture(event: PointerEvent) {
  if (interaction && interaction.pointer !== event.pointerId) resetInteraction()
}

function trackPointerDown(event: PointerEvent): boolean {
  if (!event.isPrimary || event.button !== 0 || comparing.value || interaction) return false
  if (event.pointerType === 'touch') touchMode.value = true
  else if (event.pointerType === 'mouse') touchMode.value = false
  return true
}

/** 在空白画布上按下指针，开始绘制新的手动遮挡框。 */
function startDraw(event: PointerEvent) {
  if (!trackPointerDown(event)) return
  selectedId.value = undefined
  const area = syncStageBox()
  stage.value!.setPointerCapture(event.pointerId)
  interaction = {
    kind: 'draw',
    origin: clientToImagePoint(event.clientX, event.clientY, area, props.image),
    pointer: event.pointerId,
    minExtent: resolveMinDragExtent(event.pointerType, area, props.image),
  }
}

/** 在已有手动遮挡框上按下指针，选中并进入拖动移动状态。 */
function startMove(mask: MaskRegion, event: PointerEvent) {
  if (!trackPointerDown(event)) return
  event.stopPropagation()
  selectedId.value = mask.id
  stage.value!.setPointerCapture(event.pointerId)
  interaction = { kind: 'move', initial: mask, origin: position(event), pointer: event.pointerId }
  activeMask.value = mask
}

/** 在选中遮挡框的缩放手柄上按下指针，记录按下起点并进入对应方向缩放状态。 */
function startResize(mask: MaskRegion, handle: ResizeHandle, event: PointerEvent) {
  if (!trackPointerDown(event)) return
  event.stopPropagation()
  selectedId.value = mask.id
  stage.value!.setPointerCapture(event.pointerId)
  interaction = { kind: 'resize', initial: mask, handle, origin: position(event), pointer: event.pointerId }
  activeMask.value = mask
}

/** 随指针移动实时更新画框草稿、平移预览或缩放预览。 */
function onPointerMove(event: PointerEvent) {
  if (!interaction || interaction.pointer !== event.pointerId) return
  const point = position(event)
  if (interaction.kind === 'draw') {
    draft.value = createRectFromDrag(interaction.origin, point, props.image, interaction.minExtent)
    return
  }
  const deltaX = point.x - interaction.origin.x
  const deltaY = point.y - interaction.origin.y
  if (interaction.kind === 'move') {
    activeMask.value = moveMask(interaction.initial, deltaX, deltaY, props.image)
    return
  }
  activeMask.value = resizeMask(interaction.initial, interaction.handle, deltaX, deltaY, props.image)
}

/** 释放指针时结束交互，并在坐标确有变更时提交一次不可变快照。 */
function onPointerUp(event: PointerEvent) {
  if (interaction?.pointer !== event.pointerId) return
  onPointerMove(event)
  const current = interaction
  const pendingDraft = draft.value
  const pendingMask = activeMask.value
  resetInteraction()
  if (!current) return

  if (current.kind === 'draw') {
    if (!pendingDraft) {
      focusMaskOrWorkspace()
      return
    }
    const id = nextMaskId(props.edits.masks)
    selectedId.value = id
    commit({ ...props.edits, masks: addMask(props.edits.masks, pendingDraft, props.image, id) })
    focusMaskOrWorkspace(id)
    return
  }

  focusMaskOrWorkspace(current.initial.id)
  if (!pendingMask || rectsEqual(current.initial, pendingMask)) return
  commit({ ...props.edits, masks: updateMask(props.edits.masks, pendingMask, props.image) })
}

function onPointerCancel(event: PointerEvent) {
  if (interaction?.pointer === event.pointerId) resetInteraction()
}

/** 删除指定手动遮挡框，并支持通过撤销恢复。 */
function deleteMask(id: string) {
  if (comparing.value) return
  const nextMasks = removeMask(props.edits.masks, id)
  if (nextMasks.length === props.edits.masks.length) return
  resetInteraction()
  if (selectedId.value === id) selectedId.value = undefined
  commit({ ...props.edits, masks: nextMasks })
  focusMaskOrWorkspace()
}

/** 检查是否存在不包含当前工作区的顶层模态弹窗（如预览弹窗或说明弹窗）。 */
function hasBlockingModal(): boolean {
  if (!workspaceEl.value) return true
  for (const dialog of document.querySelectorAll('dialog[open]')) {
    if (!dialog.contains(workspaceEl.value)) return true
  }
  return false
}

/** 处理 Ctrl/Cmd+Z 撤销与重做快捷键，保留原生输入框自身的撤销行为。 */
function onGlobalKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented || isEditableTarget(event.target) || hasBlockingModal()) return
  const action = matchHistoryShortcut(event)
  if (!action) return
  event.preventDefault()
  step(action)
}

/** 支持键盘删除、取消选中与方向键微调选中遮挡框。 */
function onMaskKeydown(mask: MaskRegion, event: KeyboardEvent) {
  if (comparing.value) return
  if (matchHistoryShortcut(event)) return
  if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault()
    deleteMask(mask.id)
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    resetInteraction()
    selectedId.value = undefined
    workspaceEl.value?.focus({ preventScroll: true })
    return
  }
  const distance = event.shiftKey ? 1 : 10
  const offsets: Record<string, readonly [number, number]> = {
    ArrowLeft: [-distance, 0],
    ArrowRight: [distance, 0],
    ArrowUp: [0, -distance],
    ArrowDown: [0, distance],
  }
  const delta = offsets[event.key]
  if (!delta) return
  event.preventDefault()
  const moved = moveMask(mask, delta[0], delta[1], props.image)
  if (!rectsEqual(mask, moved)) {
    commit({ ...props.edits, masks: updateMask(props.edits.masks, moved, props.image) })
  }
}

function toggleCompare() {
  resetInteraction()
  comparing.value = !comparing.value
}

watch(() => props.edits.masks, masks => {
  if (selectedId.value && !masks.some(mask => mask.id === selectedId.value)) {
    selectedId.value = undefined
  }
})

watch(() => props.purpose, () => {
  resetInteraction()
  selectedId.value = undefined
  history.value = clearHistory()
  comparing.value = false
})

watch(() => props.image, (next, prev) => {
  if (next.file === prev.file) return
  URL.revokeObjectURL(source.value)
  source.value = URL.createObjectURL(next.file)
  resetInteraction()
  selectedId.value = undefined
  history.value = clearHistory()
  comparing.value = false
})

onMounted(() => {
  syncStageBox()
  window.addEventListener('keydown', onGlobalKeydown)
  window.addEventListener('pointerdown', interruptGesture, true)
  if (typeof ResizeObserver !== 'undefined' && stage.value) {
    resizeObserver = new ResizeObserver(() => syncStageBox())
    resizeObserver.observe(stage.value)
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  window.removeEventListener('pointerdown', interruptGesture, true)
  resizeObserver?.disconnect()
  URL.revokeObjectURL(source.value)
})
</script>

<template>
  <div ref="workspaceEl" tabindex="-1" class="workspace" :class="{ 'touch-mode': touchMode }">
    <section class="board" aria-label="原图编辑">
      <div class="toolbar">
        <span class="tool"><SquareDashed />框选遮挡</span>
        <span class="divider"></span>
        <button class="icon" :title="`撤销 (${history.past.length})`" aria-label="撤销"
          :disabled="!canUndo" @click="step('undo')"><Undo2 /></button>
        <button class="icon" :title="`重做 (${history.future.length})`" aria-label="重做"
          :disabled="!canRedo" @click="step('redo')"><Redo2 /></button>
        <button class="icon danger" title="删除选中遮挡框" aria-label="删除选中遮挡框"
          :disabled="!selectedMask || comparing" @click="selectedMask && deleteMask(selectedMask.id)"><Trash2 /></button>
        <button class="compare" :aria-pressed="comparing" @click="toggleCompare">
          <EyeOff v-if="comparing" /><Eye v-else />{{ comparing ? '返回编辑' : '查看原图' }}
        </button>
      </div>
      <div class="canvas-area">
        <div class="picture" ref="stage" :class="{ comparing, sample }"
          @pointerdown="startDraw" @pointermove="onPointerMove" @pointerup="onPointerUp"
          @pointercancel="onPointerCancel" @lostpointercapture="onPointerCancel">
          <img :src="source" alt="待处理的截图" draggable="false" @load="syncStageBox" />
          <template v-if="!comparing">
            <div v-for="(rect, i) in outlines" :key="'guide' + i" class="guide" :style="location(rect)"></div>
            <div v-for="(rect, i) in fieldMasks" :key="'field-mask' + i" class="mask" :style="location(rect)"></div>
            <div v-for="(mask, index) in manualMasks" :key="mask.id"
              class="mask manual-mask"
              :class="{
                selected: selectedId === mask.id,
                compact: isCompactMask(mask),
                'near-top': isNearTopEdge(mask),
              }"
              :data-mask-id="mask.id"
              :style="location(mask)"
              role="button"
              tabindex="0"
              :aria-label="`手动遮挡框 ${index + 1}`"
              :aria-pressed="selectedId === mask.id"
              @pointerdown="startMove(mask, $event)"
              @focus="selectedId = mask.id"
              @keydown="onMaskKeydown(mask, $event)">
              <template v-if="selectedId === mask.id">
                <button type="button" class="mask-remove" title="删除遮挡框" aria-label="删除遮挡框"
                  @pointerdown.stop @click.stop="deleteMask(mask.id)"><X /></button>
                <span v-for="handle in resizeHandles" :key="handle.id"
                  class="handle" :class="'handle-' + handle.id"
                  :data-handle="handle.id"
                  role="presentation"
                  :aria-label="handle.label"
                  @pointerdown="startResize(mask, handle.id, $event)"></span>
              </template>
            </div>
            <div v-if="draft" class="mask draft" :style="location(draft)"></div>
          </template>
        </div>
        <p class="canvas-tip">{{ canvasTip }}</p>
      </div>
    </section>
    <aside class="panel">
      <slot name="purpose" />
      <div class="field-head">
        <h2>{{ sample ? '隐私字段' : '手动处理' }}</h2>
        <button v-if="remaining.length" class="apply" @click="select(remaining, true)">应用建议 ({{ remaining.length }})</button>
      </div>
      <template v-if="sample">
        <p class="muted">示例预设字段，勾选即可遮挡</p>
        <div class="options">
          <button v-for="field in props.fields" :key="field.id" class="option" role="checkbox"
            :aria-checked="hidden.has(field.id)" @click="select([field.id], !hidden.has(field.id))">
            <component :is="info(field).icon" />{{ info(field).label }}
            <span v-if="remaining.includes(field.id)" class="badge">建议</span>
            <span class="tick"><Check v-if="hidden.has(field.id)" /></span>
          </button>
        </div>
      </template>
      <div class="manual" v-else>
        <ScanLine />
        <p>本地识别尚未接入。请直接框选要隐藏的姓名、电话或其他内容。</p>
        <p class="muted">用途建议仅在示例图中提供。</p>
      </div>
      <div class="panel-end">
        <p v-if="message" role="status" class="feedback">{{ message }}</p>
        <p class="summary">已遮挡 <b>{{ totalMasks }}</b> 处</p>
        <button class="btn primary action" :disabled="busy" @click="emit('preview')">
          {{ busy ? '正在生成…' : '预览处理结果' }}<ArrowRight />
        </button>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.workspace:focus {
  outline: none;
}

.danger:hover:not(:disabled) {
  color: #ffa998;
}

.manual-mask {
  pointer-events: auto;
  cursor: move;
  touch-action: none;
  box-shadow: inset 0 0 0 1px #ffffff38;
}

.manual-mask:hover {
  box-shadow: inset 0 0 0 1.5px #ffda48b3;
}

.manual-mask.selected {
  box-shadow: inset 0 0 0 2px var(--yellow);
  z-index: 2;
}

.manual-mask:focus-visible {
  outline: 2px solid var(--yellow);
  outline-offset: 2px;
}

.mask-remove {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  background: #191b1fe6;
  border: 1px solid var(--yellow);
  color: var(--yellow);
  z-index: 4;
  touch-action: manipulation;
}

.manual-mask.compact .mask-remove {
  top: -42px;
  right: 0;
}

.manual-mask.compact.near-top .mask-remove {
  top: auto;
  bottom: -42px;
}

.mask-remove:hover {
  background: var(--yellow);
  color: #161719;
}

.mask-remove svg {
  width: 13px;
  height: 13px;
}

/* 每侧最多占框内四分之一，窄框的中心始终可拖动。 */
.handle {
  --grip: 14px;
  --edge: min(0px, calc(25% - var(--grip)));
  position: absolute;
  width: 14px;
  height: 14px;
  display: grid;
  place-items: center;
  z-index: 3;
  touch-action: none;
}

.handle::after {
  content: "";
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: var(--yellow);
  border: 1px solid #141619;
}

.handle-nw { top: var(--edge); left: var(--edge); cursor: nwse-resize; }
.handle-n { top: var(--edge); left: 50%; transform: translateX(-50%); cursor: ns-resize; }
.handle-ne { top: var(--edge); right: var(--edge); cursor: nesw-resize; }
.handle-e { top: 50%; right: var(--edge); transform: translateY(-50%); cursor: ew-resize; }
.handle-se { bottom: var(--edge); right: var(--edge); cursor: nwse-resize; }
.handle-s { bottom: var(--edge); left: 50%; transform: translateX(-50%); cursor: ns-resize; }
.handle-sw { bottom: var(--edge); left: var(--edge); cursor: nesw-resize; }
.handle-w { top: 50%; left: var(--edge); transform: translateY(-50%); cursor: ew-resize; }

.touch-mode .handle {
  --grip: 28px;
  width: 28px;
  height: 28px;
}

.touch-mode .handle::after {
  width: 10px;
  height: 10px;
  border-radius: 3px;
}

.touch-mode .mask-remove {
  width: 28px;
  height: 28px;
}

.touch-mode .manual-mask.compact .mask-remove {
  top: -62px;
}

.touch-mode .manual-mask.compact.near-top .mask-remove {
  top: auto;
  bottom: -62px;
}

@media (pointer: coarse) {
  .handle {
    --grip: 28px;
    width: 28px;
    height: 28px;
  }

  .handle::after {
    width: 10px;
    height: 10px;
    border-radius: 3px;
  }

  .mask-remove {
    width: 28px;
    height: 28px;
  }
}
</style>
