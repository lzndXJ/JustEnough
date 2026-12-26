<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, useSlots, watch } from 'vue'
import { ArrowLeft, ArrowRight, Check, ChevronDown, ImageMinus, ImagePlus, IdCard, LoaderCircle, Minus, Pencil, Redo2, Undo2 } from '@lucide/vue'
import type { Edits, Rect, Visibility } from '../contracts/index.ts'
import type { EditorEmits, EditorProps } from './index.ts'
import CanvasBoard, { type MaskDisplayMode } from './CanvasBoard.vue'
import { canvasAreas, chooseFields, editArea, fieldRows, keepVisible, type FieldRow } from './fieldState.ts'
import PhotoDialog from './PhotoDialog.vue'
import CardLayout from './CardLayout.vue'
import FieldDialog from './FieldDialog.vue'
import { clearInvalidOriginalChoices, FIELD_KIND_LABELS, getFieldMasks, manualReviewNotice, setFieldVisibility } from './fields.ts'
import { buildCardLayoutItems, setEditorMode } from './card.ts'
import { createHistory, isEditableTarget, matchHistoryShortcut, pushHistory, redoHistory, undoHistory } from './history.ts'
import { addMask } from './masks.ts'

const props = defineProps<EditorProps>()
const slots = useSlots()
const emit = defineEmits<EditorEmits>()
const root = ref<HTMLElement>()
const board = ref<InstanceType<typeof CanvasBoard>>()
const controls = ref<HTMLElement>()
const history = shallowRef(createHistory())
const pickingPhoto = ref(false)
const editing = ref<string>()
const maskDisplay = ref<MaskDisplayMode>('outline')
const currentField = computed(() => props.fields.find(f => f.id === editing.value))
const card = computed(() => props.edits.mode === 'card')
const cleaned = computed(() => clearInvalidOriginalChoices(props.edits, props.fields))
const collapsed = ref(matchMedia('(max-width: 760px) and (max-height: 620px)').matches)
const visibleFields = computed(() => card.value ? props.fields : props.fields.filter(field => !field.sourceMaskId && getFieldMasks(field) !== null))
const manualNotice = computed(() => manualReviewNotice(props.fields))
const rows = computed(() => fieldRows({ fields: visibleFields.value, edits: props.edits, suggestions: props.suggestions }))
// 识别进行中先保持左右分栏布局，避免识别结果返回后右侧面板弹出导致左侧画布宽度骤缩闪烁。
const showSidePanel = computed(() => !!slots.recognition || card.value || rows.value.length > 0 || props.recognition === 'loading')
const maskExtractedFields = computed(() => props.fields.filter(f => Boolean(f.sourceMaskId)))
const baseFieldIds = computed(() => props.fields.filter(f => !f.sourceMaskId).map(f => f.id).join('\0'))
const cardRows = computed(() => buildCardLayoutItems(props.fields, props.edits))
const included = computed(() => cardRows.value.filter(row => row.included).length)
const blocked = computed(() => cardRows.value.find(row => row.blockedReason))
const areas = computed(() => canvasAreas(rows.value, props.edits))
const count = computed(() => areas.value.filter(a => a.kind === 'mask').length)
const hovered = ref<string>()
const selected = ref<string>()
const fieldsHover = ref<string>()
const fieldsFocus = ref<string>()
const fieldsTouchHold = ref<string>()
const ocrHover = ref<string>()
const ocrTouchHold = ref<string>()
const LONG_PRESS_MS = 320
const LONG_PRESS_MOVE_TOLERANCE = 8
interface TouchHoldState {
  pointerId: number
  kind: 'field' | 'ocr'
  id: string
  startX: number
  startY: number
  timer: number | undefined
  active: boolean
}
interface SuppressedClick {
  kind: 'field' | 'ocr'
  id: string
  until: number
}
let touchHold: TouchHoldState | undefined
let suppressedClick: SuppressedClick | undefined

const activeField = computed(() => fieldsTouchHold.value ?? fieldsHover.value ?? fieldsFocus.value)
const activeOcrMask = computed(() => ocrTouchHold.value ?? ocrHover.value)
const canvasLinkedField = computed(() => areas.value.find(a => a.id === (hovered.value ?? selected.value))?.fieldId)
const linked = computed(() => activeField.value ?? canvasLinkedField.value)
const highlight = computed(() => {
  if (activeField.value) {
    const row = rows.value.find(r => r.id === activeField.value)
    if (!row) return []
    const ids = new Set(row.areas.map(a => a.id))
    for (const maskId of row.coveringMasks) ids.add(maskId)
    return [...ids]
  }
  return activeOcrMask.value ? [activeOcrMask.value] : []
})

function clearTouchHold(keepSuppress = false) {
  if (touchHold?.timer !== undefined) window.clearTimeout(touchHold.timer)
  if (keepSuppress && touchHold?.active) {
    suppressedClick = { kind: touchHold.kind, id: touchHold.id, until: Date.now() + 450 }
  } else if (!keepSuppress) {
    suppressedClick = undefined
  }
  touchHold = undefined
  fieldsTouchHold.value = undefined
  ocrTouchHold.value = undefined
}

function revealFieldTarget(kind: 'field' | 'ocr', id: string) {
  if (kind === 'ocr') {
    board.value?.revealArea(id)
    return
  }
  const row = rows.value.find(r => r.id === id)
  const targetId = row?.areas[0]?.id ?? row?.coveringMasks[0]
  if (targetId) board.value?.revealArea(targetId)
}

function onRowPointerEnter(event: PointerEvent, kind: 'field' | 'ocr', id: string) {
  if (event.pointerType === 'touch') return
  if (kind === 'field') fieldsHover.value = id
  else ocrHover.value = id
}

function onRowPointerLeave(event: PointerEvent, kind: 'field' | 'ocr', id: string) {
  if (event.pointerType === 'touch') return
  if (kind === 'field' && fieldsHover.value === id) fieldsHover.value = undefined
  else if (kind === 'ocr' && ocrHover.value === id) ocrHover.value = undefined
}

function onRowPointerDown(event: PointerEvent, kind: 'field' | 'ocr', id: string) {
  // 任意新一次指针按下都代表新交互开始，清理上一次长按遗留的点击拦截，避免误吞后续操作。
  suppressedClick = undefined
  if (event.pointerType !== 'touch' || !event.isPrimary) return
  clearTouchHold()
  const state: TouchHoldState = {
    pointerId: event.pointerId,
    kind,
    id,
    startX: event.clientX,
    startY: event.clientY,
    timer: undefined,
    active: false,
  }
  state.timer = window.setTimeout(() => {
    if (touchHold !== state) return
    state.active = true
    suppressedClick = { kind, id, until: Date.now() + 500 }
    if (kind === 'field') fieldsTouchHold.value = id
    else ocrTouchHold.value = id
    revealFieldTarget(kind, id)
  }, LONG_PRESS_MS)
  touchHold = state
}

function onRowPointerMove(event: PointerEvent) {
  if (!touchHold || touchHold.pointerId !== event.pointerId || touchHold.active) return
  if (Math.hypot(event.clientX - touchHold.startX, event.clientY - touchHold.startY) > LONG_PRESS_MOVE_TOLERANCE) {
    clearTouchHold()
  }
}

function onRowPointerEnd(event: PointerEvent) {
  if (!touchHold || touchHold.pointerId !== event.pointerId) return
  clearTouchHold(true)
}

function isSuppressedTarget(kind: 'field' | 'ocr', id: string) {
  return !!suppressedClick
    && suppressedClick.kind === kind
    && suppressedClick.id === id
    && Date.now() < suppressedClick.until
}

function onRowContextMenu(event: MouseEvent, kind: 'field' | 'ocr', id: string) {
  const holdingSame = touchHold?.kind === kind && touchHold.id === id
  if (holdingSame || isSuppressedTarget(kind, id)) event.preventDefault()
}

function onRowClickCapture(event: MouseEvent, kind: 'field' | 'ocr', id: string) {
  if (event.detail === 0 || !suppressedClick) return
  if (Date.now() >= suppressedClick.until) {
    suppressedClick = undefined
    return
  }
  if (suppressedClick.kind !== kind || suppressedClick.id !== id) {
    suppressedClick = undefined
    return
  }
  suppressedClick = undefined
  event.preventDefault()
  event.stopPropagation()
}

function isOcrItemLinked(maskId?: string) {
  if (!maskId) return false
  return activeOcrMask.value === maskId || hovered.value === maskId || selected.value === maskId
}

function commit(next: Edits) {
  const change = pushHistory(history.value, props.edits, next)
  if (!change.changed) return
  history.value = change.state
  emit('update:edits', next)
}

async function step(direction: 'undo' | 'redo') {
  const applyStep = direction === 'undo' ? undoHistory : redoHistory
  const result = applyStep(history.value, props.edits)
  if (!result.target) return
  history.value = result.state
  board.value?.reset()
  emit('update:edits', result.target)
  await nextTick()
  // 撤销后刚才的框可能已移除，焦点需要留在当前编辑器内。
  if (document.activeElement === document.body) board.value?.focusCanvas()
}

function keydown(event: KeyboardEvent) {
  const el = event.target
  if (!(el instanceof HTMLElement) || event.isComposing || event.defaultPrevented) return
  if (isEditableTarget(el) && !el.matches('input[type=radio]')) return
  if (el.closest('dialog') !== root.value?.closest('dialog') || root.value?.closest('[inert]')) return
  const action = matchHistoryShortcut(event)
  if (!action) return
  event.preventDefault()
  void step(action)
}

async function switchMode() {
  if (props.busy && !card.value) return
  // 确认切换后清空跨模式历史，各自的有效选择由规则恢复。
  const next = setEditorMode(props, card.value ? 'original' : 'card')
  emit('update:edits', card.value ? clearInvalidOriginalChoices(next, props.fields) : next)
  await nextTick()
  root.value?.querySelector<HTMLButtonElement>('.mode-switch')?.focus({ preventScroll: true })
}

function setVisibility(visibility: Visibility) {
  const field = currentField.value
  if (!field) return
  if (card.value) commit(setFieldVisibility(props.edits, field, visibility, props.fields))
  else {
    const row = rows.value.find(item => item.id === field.id)
    if (row && (visibility === 'hidden' || visibility === 'full')) {
      commit(chooseFields(props.edits, [row], visibility === 'hidden'))
    }
  }
}

function draw(rect: Rect) {
  commit({ ...props.edits, masks: addMask(props.edits.masks, rect, props.image) })
}

function edit(id: string, rect?: Rect) {
  const area = areas.value.find(a => a.id === id)
  if (area) commit(editArea(props, rows.value, area, rect))
}

function fieldButton(id: string) {
  const list = controls.value?.querySelectorAll<HTMLElement>('.field-row')
  return Array.from(list ?? []).find(el => el.dataset.field === id)?.querySelector('button')
}

function choose(row: FieldRow) {
  if (!row.available) return
  const manual = row.coveringMasks[0]
  if (manual && !row.partial && !row.count) {
    board.value?.locate(manual, true)
    return
  }
  commit(chooseFields(props.edits, [row], row.partial || !row.count))
}

function keep(row: FieldRow) {
  commit(keepVisible(props.edits, row))
  fieldButton(row.id)?.focus({ preventScroll: true })
}

function scrollToField(id: string) {
  const button = fieldButton(id)
  if (!button) return
  const list = button.closest<HTMLElement>('.options')
  const box = list && list.scrollHeight > list.clientHeight ? list : controls.value
  if (box) {
    const bounds = box.getBoundingClientRect()
    const rect = button.getBoundingClientRect()
    if (rect.top < bounds.top) box.scrollTop += rect.top - bounds.top
    if (rect.bottom > bounds.bottom) box.scrollTop += rect.bottom - bounds.bottom
  }
}

async function locate(id: string) {
  collapsed.value = false
  await nextTick()
  const row = rows.value.find(r => r.id === id)
  const area = row?.pending[0] ?? row?.areas[0]
  fieldButton(id)?.focus({ preventScroll: true })
  scrollToField(id)
  if (area) board.value?.locate(area.id)
}

async function toggleFields() {
  collapsed.value = !collapsed.value
  await nextTick()
  if (!collapsed.value && matchMedia('(max-height: 620px)').matches) {
    controls.value?.scrollIntoView({ block: 'nearest' })
  }
}

function focusPreview() {
  root.value?.querySelector<HTMLButtonElement>('.panel-end .action')?.focus({ preventScroll: true })
}
defineExpose({ locate, focusPreview })

function onSelect(id?: string) {
  selected.value = id
  const field = areas.value.find(a => a.id === id)?.fieldId
  if (field && !collapsed.value) scrollToField(field)
}

function focusVisible(event: FocusEvent) {
  return event.target instanceof HTMLElement && event.target.matches(':focus-visible')
}

function fieldStatus(row: FieldRow) {
  if (!row.available) return ''
  if (row.protectedByCard) return '信息卡自动遮挡'
  if (row.review) return '可选'
  if (row.partial) return '将遮挡 ' + (row.count + row.handCovered) + '/' + row.total + ' 处' + (row.kept ? '，其余已保留' : '')
  if (row.handCovered && !row.pending.length && !row.kept) return '含手动遮挡'
  if (row.kept) return '已保留'
  if (row.pending.length) return '建议'
  return ''
}

watch([() => props.edits, () => props.recognition, () => props.fields], ([edits, status, fields], [before, prevStatus, prevFields]) => {
  // 新证据可能清理已去重的局部字段引用。此时等用户核对，不能自动重建预览。
  if ((status === 'ready' && prevStatus !== 'ready') || (fields !== prevFields && edits.mode === before.mode)) return
  if (edits !== before && card.value && included.value && !blocked.value) emit('preview')
})
// 模板名称、ID 或字段类型任一变化均视为用途变更，统一清空跨用途撤销与重做历史。
const purposeSignature = computed(() => [
  props.purpose,
  props.customTemplate?.id ?? '',
  props.customTemplate?.name ?? '',
  props.customTemplate?.hideKinds.join(',') ?? '',
].join('\0'))

watch([purposeSignature, baseFieldIds, () => props.edits, () => props.image, () => props.recognition, () => props.fields],
  ([purpose, baseIds, edits, image, status, fields], [prevPurpose, prevBaseIds, prevEdits, prevImage, prevStatus, prevFields]) => {
    // 首次识别期间保留原图画框历史。信息卡的旧快照则不能恢复到新证据上。
    if (!prevBaseIds.length && baseIds.length && edits.mode === 'original') {
      // 识别期间的历史只包含手动画框。撤销画框时不要同时撤销新识别的自动勾选。
      const withDefaults = (step: Edits) => ({ ...step, choices: edits.choices })
      history.value = { past: history.value.past.map(withDefaults), future: history.value.future.map(withDefaults) }
    }
    const recognized = status === 'ready' && prevStatus !== 'ready'
    const replaced = edits.mode === 'card' && fields !== prevFields && prevFields.some(f => !fields.includes(f))
    const changedSource = image !== prevImage || replaced || (baseIds !== prevBaseIds && prevBaseIds.length > 0)
      || (recognized && (edits.mode === 'card' || prevBaseIds.length > 0))
    if (!changedSource && purpose === prevPurpose && edits.mode === prevEdits.mode) return
    board.value?.reset()
    editing.value = undefined
    selected.value = fieldsHover.value = fieldsFocus.value = ocrHover.value = undefined
    clearTouchHold()
    // 即使当前快照不变，旧用途下的撤销和重做记录也可能包含展示许可。
    history.value = createHistory()
  })
function onWindowBlur() {
  clearTouchHold()
}

onMounted(() => {
  window.addEventListener('keydown', keydown)
  window.addEventListener('pointerup', onRowPointerEnd)
  window.addEventListener('pointercancel', onRowPointerEnd)
  window.addEventListener('blur', onWindowBlur)
})
onUnmounted(() => {
  clearTouchHold()
  window.removeEventListener('keydown', keydown)
  window.removeEventListener('pointerup', onRowPointerEnd)
  window.removeEventListener('pointercancel', onRowPointerEnd)
  window.removeEventListener('blur', onWindowBlur)
})
</script>

<template>
  <div ref="root" class="workspace" :class="{ 'manual-view': !showSidePanel, collapsed }">
    <section v-if="card" class="board" aria-label="信息卡编辑">
      <div class="toolbar">
        <button type="button" class="mode-switch" @click="switchMode"><ArrowLeft />原图遮挡</button>
        <span class="divider"></span>
        <button type="button" class="icon" aria-label="撤销" :disabled="!history.past.length" @click="step('undo')"><Undo2 /></button>
        <button type="button" class="icon" aria-label="重做" :disabled="!history.future.length" @click="step('redo')"><Redo2 /></button>
        <button type="button" class="mode-switch" :aria-label="edits.cardPhoto ? '更换照片' : '添加照片'" @click="pickingPhoto = true">
          <ImagePlus /><span>{{ edits.cardPhoto ? '更换照片' : '添加照片' }}</span>
        </button>
        <button v-if="edits.cardPhoto" type="button" class="mode-switch" aria-label="移除照片"
          @click="commit({ ...edits, cardPhoto: undefined })"><ImageMinus /><span>移除照片</span></button>
      </div>
      <div class="board-view">
        <div class="card-stage" aria-label="信息卡预览" role="region" tabindex="0">
          <div v-if="blocked || !included" class="card-empty">
            <IdCard />
            <h2>{{ blocked ? '有字段需要核对' : '选择要展示的字段' }}</h2>
            <p>{{ blocked ? '修正或隐藏冲突项后，预览将自动更新。' : '勾选字段展示全文，或点击铅笔选择展示范围。' }}</p>
          </div>
          <slot v-else name="card-preview" :commit="commit" :edit="(id: string) => editing = id" :photo="() => pickingPhoto = true" />
        </div>
      </div>
    </section>
    <CanvasBoard v-else ref="board" :image="image" :areas="areas" :highlight="highlight" :sample="!!sample"
      :mask-display="maskDisplay" :can-undo="!!history.past.length" :can-redo="!!history.future.length"
      @undo="step('undo')" @redo="step('redo')"
      @draw="draw" @adjust="edit" @remove="edit" @hide="edit" @select="onSelect" @hover="hovered = $event">
      <template v-if="props.fields.length" #mode>
        <button type="button" class="mode-switch" aria-label="信息卡" title="编辑信息卡布局" :disabled="busy"
          @click="switchMode"><IdCard /><span>信息卡</span></button>
      </template>
    </CanvasBoard>
    <section class="panel" aria-label="遮挡设置">
      <div v-if="showSidePanel" class="panel-controls" ref="controls">
        <slot name="purpose" />
        <slot name="recognition" />
        <CardLayout v-if="card" :rows="cardRows" :fields="fields" :edits="edits"
          @change="commit" @edit="editing = $event" />
        <template v-else>
          <div class="mask-display-group" role="group" aria-label="框选显示">
            <span class="mask-display-label">框选显示</span>
            <div class="mask-display-options">
              <button type="button" class="mask-display-btn" :aria-pressed="maskDisplay === 'solid'"
                @click="maskDisplay = 'solid'">遮挡</button>
              <button type="button" class="mask-display-btn" :aria-pressed="maskDisplay === 'outline'"
                @click="maskDisplay = 'outline'">中空线框</button>
            </div>
          </div>
          <div v-if="maskOcr?.pending || maskExtractedFields.length || maskOcr?.matchedExisting || maskOcr?.ignoredImages" class="mask-ocr-card" role="status">
            <div v-if="maskOcr?.pending" class="mask-ocr-head">
              <LoaderCircle class="spin" /><span>正在识别遮挡区文字…</span>
            </div>
            <template v-else-if="maskExtractedFields.length">
              <div class="mask-ocr-head">
                <span>已从遮挡区识别 {{ maskExtractedFields.length }} 项文字</span>
                <button type="button" class="mask-ocr-link" :disabled="busy" @click="switchMode">查看信息卡</button>
              </div>
              <ul class="mask-ocr-list">
                <li v-for="item in maskExtractedFields" :key="item.id" :data-source-mask="item.sourceMaskId"
                  :class="{ 'is-linked': isOcrItemLinked(item.sourceMaskId) }"
                  @pointerenter="item.sourceMaskId && onRowPointerEnter($event, 'ocr', item.sourceMaskId)"
                  @pointerleave="item.sourceMaskId && onRowPointerLeave($event, 'ocr', item.sourceMaskId)"
                  @pointerdown="item.sourceMaskId && onRowPointerDown($event, 'ocr', item.sourceMaskId)"
                  @pointermove="onRowPointerMove" @pointerup="onRowPointerEnd" @pointercancel="onRowPointerEnd"
                  @contextmenu="item.sourceMaskId && onRowContextMenu($event, 'ocr', item.sourceMaskId)"
                  @click.capture="item.sourceMaskId && onRowClickCapture($event, 'ocr', item.sourceMaskId)">
                  <b>{{ FIELD_KIND_LABELS[item.kind] }}</b>：{{ item.value }}
                </li>
              </ul>
            </template>
            <div v-else-if="maskOcr?.matchedExisting" class="mask-ocr-head">
              <span>遮挡区文字已关联现有字段</span>
              <button type="button" class="mask-ocr-link" :disabled="busy" @click="switchMode">查看信息卡</button>
            </div>
            <div v-else class="mask-ocr-head muted">
              <span>遮挡区为图片，暂不做后续处理</span>
            </div>
          </div>
          <template v-if="rows.length">
            <div class="field-head">
              <h2 :title="sample ? '示例订单字段' : undefined">选择要遮挡的内容</h2>
              <button class="collapse-fields" type="button" :aria-expanded="!collapsed" aria-controls="field-list"
                @click="toggleFields">选择遮挡项<ChevronDown /></button>
              <button class="icon edit-fields" type="button" aria-label="编辑字段" title="编辑字段"
                @click="editing = rows[0]?.id"><Pencil /></button>
            </div>
            <p v-if="manualNotice" class="invalid-notice" role="status">{{ manualNotice }}</p>
            <div v-if="cleaned !== edits" class="invalid-notice">
              <p>有些勾选项无法自动遮挡。请清除无效选择，再手动框选。已画的框会保留。</p>
              <button type="button" class="invalid-choice" @click="commit(cleaned)">清除无效选择</button>
            </div>
            <div class="options" id="field-list">
              <div v-for="row in rows" :key="row.id" class="field-row" :data-field="row.id"
                :class="{ 'is-linked': linked === row.id, 'is-checked': row.available && row.count + row.handCovered > 0 }"
                @pointerenter="onRowPointerEnter($event, 'field', row.id)"
                @pointerleave="onRowPointerLeave($event, 'field', row.id)"
                @pointerdown="onRowPointerDown($event, 'field', row.id)"
                @pointermove="onRowPointerMove" @pointerup="onRowPointerEnd" @pointercancel="onRowPointerEnd"
                @contextmenu="onRowContextMenu($event, 'field', row.id)"
                @click.capture="onRowClickCapture($event, 'field', row.id)"
                @focusin="fieldsFocus = focusVisible($event) ? row.id : undefined" @focusout="fieldsFocus = undefined">
                <button type="button" class="option" role="checkbox" :title="row.review ? row.reviewReason : undefined"
                  :aria-checked="row.partial ? 'mixed' : row.count + row.handCovered > 0"
                  @click="choose(row)">
                  <span class="tick"><Minus v-if="row.partial" /><Check v-else-if="row.count || row.handCovered" /></span>
                  <span class="field-copy">
                    <span>{{ row.label }}</span>
                    <span v-if="row.detail" class="field-detail">{{ row.detail }}<template v-if="row.total > 1"> · {{ row.total }} 处</template></span>
                  </span>
                  <span v-if="fieldStatus(row)" class="field-state" :class="{ badge: row.pending.length && !row.partial }">
                    {{ fieldStatus(row) }}
                  </span>
                </button>
                <button type="button" class="icon edit-row" :aria-label="'编辑' + row.label" :title="'编辑' + row.label"
                  @click="editing = row.id"><Pencil /></button>
                <button v-if="row.protectedByCard || row.pending.length" type="button" class="keep" :aria-label="'保留' + row.label + (row.partial ? '的其余位置' : '')"
                  @click="keep(row)">{{ row.partial ? '保留其余' : '保留' }}</button>
              </div>
            </div>
          </template>
          <p v-else-if="recognition === 'loading' && !$slots.recognition" class="recognizing-status" role="status">
            <LoaderCircle class="spin" />正在检查图片，仍可手动框选
          </p>
          <p v-else-if="manualNotice" class="invalid-notice" role="status">{{ manualNotice }}</p>
        </template>
      </div>
      <div v-else class="manual">
        <div class="manual-info">
          <p v-if="maskOcr?.pending" class="manual-ocr"><LoaderCircle class="spin" />正在识别遮挡区文字…</p>
          <p v-else-if="maskExtractedFields.length" class="manual-ocr">
            已识别 {{ maskExtractedFields.length }} 项遮挡文字
            <button type="button" class="mask-ocr-link" :disabled="busy" @click="switchMode">查看信息卡</button>
          </p>
          <p v-else-if="maskOcr?.matchedExisting" class="manual-ocr">
            遮挡区文字已关联现有字段
            <button type="button" class="mask-ocr-link" :disabled="busy" @click="switchMode">查看信息卡</button>
          </p>
          <p v-else-if="maskOcr?.ignoredImages">遮挡区为图片，暂不做后续处理</p>
          <p v-else-if="recognition === 'loading'">正在检查图片，仍可手动框选</p>
          <p v-else-if="manualNotice" role="status">{{ manualNotice }}</p>
          <p v-else-if="selected">拖动边缘调整大小</p>
          <p v-else-if="recognition === 'unavailable'">识别不可用，请手动框选</p>
          <p v-else-if="recognition === 'ready'">未识别到字段，请手动框选</p>
          <p v-else>选择「框选」添加遮挡</p>
          <button v-if="cleaned !== edits" type="button" class="invalid-choice"
            @click="commit(cleaned)">清除无效选择</button>
        </div>
        <div class="mask-display-group manual-display" role="group" aria-label="框选显示">
          <span class="mask-display-label">框选显示</span>
          <div class="mask-display-options">
            <button type="button" class="mask-display-btn" :aria-pressed="maskDisplay === 'solid'"
              @click="maskDisplay = 'solid'">遮挡</button>
            <button type="button" class="mask-display-btn" :aria-pressed="maskDisplay === 'outline'"
              @click="maskDisplay = 'outline'">中空线框</button>
          </div>
        </div>
      </div>
      <div v-if="card && (blocked || !included)" class="panel-end card-note">
        <p role="status">{{ blocked ? blocked.visibilityLabel + '，请核对或隐藏该项' : '请至少勾选一项展示内容' }}</p>
        <button v-if="blocked" class="btn secondary" type="button" @click="editing = blocked.field.id">核对字段</button>
        <button v-else class="btn secondary" type="button" @click="switchMode">返回原图</button>
      </div>
      <div v-else class="panel-end">
        <p v-if="message" role="status" class="feedback">{{ message }}</p>
        <p v-if="card" class="summary" aria-live="polite">将展示 <b>{{ included }}</b> 项</p>
        <p v-else class="summary" aria-live="polite" aria-atomic="true">将遮挡 <b>{{ count }}</b> 处</p>
        <slot name="progress">
          <slot v-if="card" name="card-action" />
          <button v-else type="button" class="btn primary action" aria-label="预览处理结果" :disabled="busy" @click="emit('preview')">
            预览<ArrowRight />
          </button>
        </slot>
      </div>
    </section>
    <PhotoDialog v-if="card && pickingPhoto" :image="image" :fields="fields" :edits="edits"
      @close="pickingPhoto = false" @change="commit" />
    <FieldDialog v-if="currentField" :field="currentField" :fields="visibleFields" :edits="edits"
      :reason="rows.find(row => row.id === editing && row.review)?.reviewReason"
      @pick="editing = $event" @change="commit" @visibility="setVisibility" @close="editing = undefined" />
  </div>
</template>
