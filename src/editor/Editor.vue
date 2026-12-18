<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, onMounted, onUnmounted, watch, type Component } from 'vue'
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  Hash,
  LoaderCircle,
  MapPin,
  Package,
  Phone,
  Redo2,
  RotateCcw,
  ScanLine,
  Sparkles,
  SquareDashed,
  Tag,
  Trash2,
  Undo2,
  User,
  X,
} from '@lucide/vue'
import type { Edits, Field, FieldKind, MaskRegion, Mode, Rect, Suggestion, Visibility } from '../contracts/index.ts'
import type { EditorEmits, EditorProps } from './index.ts'
import {
  buildCardLayoutItems,
  formatCardDisplayText,
  moveCardField,
  reorderCardField,
  resetCardOrder,
  setEditorMode,
} from './card.ts'
import {
  FIELD_KIND_LABELS,
  VISIBILITY_LABELS,
  acceptSuggestions,
  clearFieldChoice,
  clearInvalidOriginalChoices,
  correctFieldValue,
  describeRecognition,
  displayFieldText,
  getFieldChoice,
  getFieldMasks,
  hasInvalidOriginalChoice,
  hasUnlocatedOccurrence,
  isFieldEffectivelyMasked,
  knownFieldRects,
  pendingSuggestions,
  rejectSuggestion,
  setFieldVisibility,
  visibilityOptionsFor,
} from './fields.ts'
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

const fieldIcons: Readonly<Record<FieldKind, Component>> = {
  recipient: User,
  phone: Phone,
  address: MapPin,
  order_id: Hash,
  product: Package,
  price: Tag,
  date: Calendar,
  other: ScanLine,
}

const props = defineProps<EditorProps>()
const emit = defineEmits<EditorEmits>()
const source = ref(URL.createObjectURL(props.image.file))
const comparing = ref(false)
const touchMode = ref(false)
const workspaceEl = ref<HTMLDivElement>()
const stage = ref<HTMLDivElement>()
const stageBox = shallowRef<StageBox>({ left: 0, top: 0, width: 0, height: 0 })
const selectedId = ref<string>()
const highlightedFieldId = ref<string>()
const editingFieldId = ref<string>()
const draggingCardFieldId = ref<string>()
const dragOverCardFieldId = ref<string>()
const correctionDraft = ref('')
const fieldNotice = ref('')
const draft = shallowRef<Rect>()
const activeMask = shallowRef<MaskRegion>()
const history = shallowRef<HistoryState>(createHistory())
let interaction: Interaction | undefined
let resizeObserver: ResizeObserver | undefined

function fieldMeta(field: Field) {
  return {
    icon: fieldIcons[field.kind] ?? ScanLine,
    label: FIELD_KIND_LABELS[field.kind] ?? '其他字段',
  }
}

const isCardMode = computed(() => props.edits.mode === 'card')

const recognitionStatus = computed(() => describeRecognition(
  props.recognition,
  props.fields.length,
  props.sample,
))

const fieldById = computed(() => new Map(props.fields.map(f => [f.id, f])))
const activeSuggestions = computed(() => pendingSuggestions(props.edits, props.suggestions, props.fields))
const actionableHideSuggestions = computed(() => activeSuggestions.value.filter(s => {
  if (s.action !== 'hide') return false
  const target = fieldById.value.get(s.fieldId)
  return Boolean(target && (isCardMode.value || getFieldMasks(target) !== null))
}))

const invalidChoiceCount = computed(() =>
  props.edits.choices.length - clearInvalidOriginalChoices(props.edits, props.fields).choices.length)

/** 原图画布仅对定位完整的已隐藏字段绘制黑框，避免把部分缺坐标字段伪装成已完整覆盖。 */
const fieldMasks = computed(() => props.fields.flatMap(field => {
  if (!isFieldEffectivelyMasked(field, props.edits)) return []
  return getFieldMasks(field) ?? []
}))

const manualMasks = computed(() => props.edits.masks.map(mask => (
  activeMask.value && activeMask.value.id === mask.id ? activeMask.value : mask
)))

const selectedMask = computed(() => manualMasks.value.find(mask => mask.id === selectedId.value))
const totalMasks = computed(() => props.edits.masks.length + fieldMasks.value.length)

const cardItems = computed(() => buildCardLayoutItems(props.fields, props.edits))
const includedCardCount = computed(() => cardItems.value.filter(item => item.included).length)

/** 待处理的隐藏建议与定位不完整字段中已知位置的核对提示虚线框。 */
const outlines = computed(() => {
  const guideFieldIds = new Set(
    activeSuggestions.value.map(s => s.fieldId),
  )
  for (const field of props.fields) {
    if (hasUnlocatedOccurrence(field)) guideFieldIds.add(field.id)
  }
  return props.fields
    .filter(f => guideFieldIds.has(f.id) && !isFieldEffectivelyMasked(f, props.edits))
    .flatMap(f => knownFieldRects(f))
})

const highlightedRects = computed(() => {
  if (!highlightedFieldId.value || isCardMode.value) return []
  const target = fieldById.value.get(highlightedFieldId.value)
  return target ? knownFieldRects(target) : []
})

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

/** 提交新的不可变编辑快照；若无实质变更则忽略，不污染历史栈。 */
function commit(next: Edits) {
  const result = pushHistory(history.value, props.edits, next)
  if (!result.changed) return
  history.value = result.state
  comparing.value = false
  emit('update:edits', next)
}

/** 执行一步撤销或重做，并清理未完成的拖动状态，每次仅发一次更新。 */
function step(direction: 'undo' | 'redo') {
  const result = direction === 'undo'
    ? undoHistory(history.value, props.edits)
    : redoHistory(history.value, props.edits)
  if (!result.target) return
  resetInteraction()
  fieldNotice.value = ''
  history.value = result.state
  comparing.value = false
  emit('update:edits', result.target)
  focusMaskOrWorkspace(selectedId.value)
}

/**
 * 切换原图遮挡或信息卡编辑模式：
 * - 保留手动遮挡框、修正文本和排序，但撤回跨模式展示许可；
 * - 清空跨模式的撤销/重做历史，防止通过撤销把信息卡中的展示授权带回原图。
 */
function switchMode(mode: Mode) {
  if (props.edits.mode === mode) return
  resetInteraction()
  comparing.value = false
  editingFieldId.value = undefined
  correctionDraft.value = ''
  fieldNotice.value = ''
  const next = setEditorMode({ fields: props.fields, edits: props.edits }, mode)
  history.value = clearHistory()
  emit('update:edits', next)
  focusMaskOrWorkspace()
}

/** 上下移动信息卡中的字段展示顺位。 */
function moveCardRow(fieldId: string, direction: 'up' | 'down') {
  commit(moveCardField(props.fields, props.edits, fieldId, direction))
}

/** 重置信息卡布局顺序为识别原始顺序。 */
function restoreDefaultCardOrder() {
  commit(resetCardOrder(props.edits))
}

function onCardDragStart(fieldId: string, event: DragEvent) {
  draggingCardFieldId.value = fieldId
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', fieldId)
  }
}

function onCardDragOver(fieldId: string) {
  if (draggingCardFieldId.value && draggingCardFieldId.value !== fieldId) {
    dragOverCardFieldId.value = fieldId
  }
}

function onCardDrop(targetId: string) {
  const fromId = draggingCardFieldId.value
  draggingCardFieldId.value = undefined
  dragOverCardFieldId.value = undefined
  if (!fromId || fromId === targetId) return
  commit(reorderCardField(props.fields, props.edits, fromId, targetId))
}

function onCardDragEnd() {
  draggingCardFieldId.value = undefined
  dragOverCardFieldId.value = undefined
}

/**
 * 判断字段在当前模式下是否处于隐藏（未公开）状态：
 * - 原图模式下，仅当明确设为 hidden 且具备完整坐标时为已遮挡；
 * - 信息卡模式下，未明确选择（choice 缺失）或设为 hidden 均视为隐藏不展示。
 */
function isMasked(field: Field): boolean {
  if (isCardMode.value) {
    const choice = getFieldChoice(props.edits.choices, field.id)
    return !choice || choice.visibility === 'hidden'
  }
  return isFieldEffectivelyMasked(field, props.edits)
}

function isInvalidInOriginal(field: Field): boolean {
  return hasInvalidOriginalChoice(field, props.edits)
}

function canAutoMaskInOriginal(field: Field): boolean {
  return isCardMode.value || getFieldMasks(field) !== null
}

/** 获取指定字段在当前模式下的有效可见范围（卡片模式未明确授权时保守视为 hidden）。 */
function fieldVisibility(fieldId: string): Visibility {
  const choice = getFieldChoice(props.edits.choices, fieldId)
  if (choice) return choice.visibility
  return isCardMode.value ? 'hidden' : 'full'
}

// 信息卡侧栏与工作台共用审核结果。只有主动打开编辑时才回填原值。
function fieldTextInfo(field: Field) {
  if (!isCardMode.value) return displayFieldText(field, getFieldChoice(props.edits.choices, field.id))
  const item = cardItems.value.find(row => row.field.id === field.id)
  return { text: item?.included ? item.text : '未展示', corrected: !!item?.corrected }
}

/** 获取字段原始/修正后的编辑基准文本（供修正输入框回填）。 */
function editableFieldText(field: Field): string {
  return displayFieldText(field, getFieldChoice(props.edits.choices, field.id)).text
}

/** 快捷勾选切换单个字段的整项隐藏或完整显示；缺坐标字段在原图模式引导手动画框。 */
function toggleFieldHidden(field: Field) {
  if (!isCardMode.value && !canAutoMaskInOriginal(field)) {
    if (isInvalidInOriginal(field)) {
      commit(clearFieldChoice(props.edits, field.id))
      fieldNotice.value = `已清除「${fieldMeta(field).label}」的无效自动遮挡选择，请在左侧画布逐处手动画框覆盖。`
      return
    }
    fieldNotice.value = `「${fieldMeta(field).label}」至少有一处位置未可靠定位，无法自动整项遮挡，请在左侧原图中逐处手动画框覆盖。`
    return
  }
  fieldNotice.value = ''
  const nextVisibility: Visibility = isMasked(field) ? 'full' : 'hidden'
  commit(setFieldVisibility(props.edits, field, nextVisibility))
}

/** 在信息卡行中切换字段是否授权展示（未授权/隐藏 → 允许展示；已授权 → 隐藏）。 */
function toggleCardRowAuthorization(field: Field) {
  fieldNotice.value = ''
  const choice = getFieldChoice(props.edits.choices, field.id)
  const nextVisibility: Visibility = !choice || choice.visibility === 'hidden' ? 'full' : 'hidden'
  commit(setFieldVisibility(props.edits, field, nextVisibility))
}

/** 在展开的编辑表单中切换字段可见范围。 */
function chooseVisibility(field: Field, visibility: Visibility) {
  if (!isCardMode.value && visibility === 'hidden' && !canAutoMaskInOriginal(field)) {
    fieldNotice.value = `「${fieldMeta(field).label}」缺少完整位置坐标，原图模式请直接在画布上逐处手动画框。`
    return
  }
  if (isCardMode.value && visibility !== 'hidden') {
    const raw = editableFieldText(field)
    if (formatCardDisplayText(field.kind, raw, visibility) === undefined) {
      fieldNotice.value = `「${fieldMeta(field).label}」当前文本格式无法按「${VISIBILITY_LABELS[visibility]}」脱敏，请先修正文本或选择其他范围。`
      return
    }
  }
  fieldNotice.value = ''
  commit(setFieldVisibility(props.edits, field, visibility))
}

/** 清除单个或全部阻碍原图预览的无效字段选择，保留全部手动画框。 */
function clearSingleInvalidChoice(field: Field) {
  commit(clearFieldChoice(props.edits, field.id))
  fieldNotice.value = `已清除「${fieldMeta(field).label}」的无效选择，保留已有手动遮挡框。`
}

function clearAllInvalidChoices() {
  commit(clearInvalidOriginalChoices(props.edits, props.fields))
  fieldNotice.value = '已清除所有阻碍预览的无效字段选择，已画的手动遮挡框均已保留。'
}

/** 批量或单条采纳隐藏建议，一次性发出单次编辑快照更新。 */
function applySuggestionList(items: readonly Suggestion[]) {
  fieldNotice.value = ''
  commit(acceptSuggestions(props.edits, items, props.fields))
}

/** 忽略单条建议，记录到 rejectedSuggestionIds 中。 */
function dismissSuggestion(suggestion: Suggestion) {
  fieldNotice.value = ''
  commit(rejectSuggestion(props.edits, suggestion))
}

/** 展开或收起单个字段的详细编辑面板。 */
function toggleFieldEditor(field: Field) {
  fieldNotice.value = ''
  if (editingFieldId.value === field.id) {
    editingFieldId.value = undefined
    correctionDraft.value = ''
    return
  }
  editingFieldId.value = field.id
  correctionDraft.value = editableFieldText(field)
}

/** 从信息卡行直接定位并展开右侧字段详细编辑抽屉。 */
function openFieldEditor(field: Field) {
  fieldNotice.value = ''
  editingFieldId.value = field.id
  correctionDraft.value = editableFieldText(field)
}

/** 保存用户修正后的字段文本，并按契约重置为 hidden 要求重新选择可见范围。 */
function saveFieldCorrection(field: Field) {
  if (!canAutoMaskInOriginal(field)) {
    fieldNotice.value = `「${fieldMeta(field).label}」在原图模式下位置不完整，不能保存自动遮挡状态，请在画布逐处手动画框。`
    return
  }
  const next = correctFieldValue(props.edits, field, correctionDraft.value)
  if (next === props.edits) return
  commit(next)
  correctionDraft.value = correctionDraft.value.trim()
  fieldNotice.value = `已更新「${fieldMeta(field).label}」内容，旧公开许可已重置为隐藏遮挡，请重新确认可见范围。`
}

/** 恢复字段的原始识别文本。 */
function restoreOriginalFieldValue(field: Field) {
  if (!canAutoMaskInOriginal(field)) {
    clearSingleInvalidChoice(field)
    correctionDraft.value = field.value
    return
  }
  correctionDraft.value = field.value
  const next = correctFieldValue(props.edits, field, field.value)
  if (next === props.edits) return
  commit(next)
  fieldNotice.value = `已恢复「${fieldMeta(field).label}」原始识别值，可见范围已重置为隐藏遮挡。`
}

function suggestionFieldLabel(suggestion: Suggestion): string {
  const target = fieldById.value.get(suggestion.fieldId)
  return target ? fieldMeta(target).label : suggestion.fieldId
}

function canAcceptSuggestion(suggestion: Suggestion): boolean {
  if (suggestion.action !== 'hide') return false
  const target = fieldById.value.get(suggestion.fieldId)
  return Boolean(target && canAutoMaskInOriginal(target))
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

watch(() => props.fields, (_, previous) => {
  // 不把上一批的修正草稿和授权记录带入新字段。首次返回保留在途的手动操作。
  if (!previous.length) return
  resetInteraction()
  editingFieldId.value = undefined
  correctionDraft.value = ''
  fieldNotice.value = ''
  history.value = clearHistory()
})

watch(() => props.purpose, () => {
  resetInteraction()
  selectedId.value = undefined
  fieldNotice.value = ''
  history.value = clearHistory()
  comparing.value = false
})

watch(() => props.image, (next, prev) => {
  if (next.file === prev.file) return
  URL.revokeObjectURL(source.value)
  source.value = URL.createObjectURL(next.file)
  resetInteraction()
  selectedId.value = undefined
  editingFieldId.value = undefined
  fieldNotice.value = ''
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
    <section class="board" :aria-label="isCardMode ? '信息卡布局编辑' : '原图编辑'">
      <div class="toolbar">
        <div class="mode-switch" role="group" aria-label="编辑模式">
          <button type="button" class="mode-btn" :aria-pressed="!isCardMode"
            @click="switchMode('original')">
            <SquareDashed />原图遮挡
          </button>
          <button type="button" class="mode-btn" :aria-pressed="isCardMode"
            @click="switchMode('card')">
            <FileText />信息卡
          </button>
        </div>
        <span class="divider"></span>
        <button class="icon" :title="`撤销 (${history.past.length})`" aria-label="撤销"
          :disabled="!canUndo" @click="step('undo')"><Undo2 /></button>
        <button class="icon" :title="`重做 (${history.future.length})`" aria-label="重做"
          :disabled="!canRedo" @click="step('redo')"><Redo2 /></button>

        <template v-if="!isCardMode">
          <button class="icon danger" title="删除选中遮挡框" aria-label="删除选中遮挡框"
            :disabled="!selectedMask || comparing" @click="selectedMask && deleteMask(selectedMask.id)"><Trash2 /></button>
          <button class="compare" :aria-pressed="comparing" @click="toggleCompare">
            <EyeOff v-if="comparing" /><Eye v-else />{{ comparing ? '返回编辑' : '查看原图' }}
          </button>
        </template>
        <template v-else>
          <button type="button" class="compare" :disabled="!props.edits.cardOrder.length"
            @click="restoreDefaultCardOrder">
            <RotateCcw />默认排序
          </button>
        </template>
      </div>

      <div v-if="!isCardMode" class="canvas-area">
        <div class="picture" ref="stage" :class="{ comparing, sample }"
          @pointerdown="startDraw" @pointermove="onPointerMove" @pointerup="onPointerUp"
          @pointercancel="onPointerCancel" @lostpointercapture="onPointerCancel">
          <img :src="source" alt="待处理的截图" draggable="false" @load="syncStageBox" />
          <template v-if="!comparing">
            <div v-for="(rect, i) in outlines" :key="'guide' + i" class="guide" :style="location(rect)"></div>
            <div v-for="(rect, i) in highlightedRects" :key="'hl' + i" class="field-highlight" :style="location(rect)"></div>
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

      <div v-else class="canvas-area card-stage">
        <div class="info-card" aria-label="信息卡排版工作台">
          <header class="info-card-head">
            <div>
              <h2>订单摘要信息卡</h2>
              <p class="muted">仅导出明确授权公开的脱敏行，切换模式将自动撤回跨模式公开许可</p>
            </div>
            <span class="badge">展示 {{ includedCardCount }} / {{ cardItems.length }} 项</span>
          </header>

          <div v-if="cardItems.length" class="card-rows" role="list">
            <div v-for="(item, index) in cardItems" :key="item.field.id"
              role="listitem"
              class="card-row-item"
              :class="{
                excluded: !item.included,
                'drag-over': dragOverCardFieldId === item.field.id,
              }"
              :data-card-field-id="item.field.id"
              draggable="true"
              @dragstart="onCardDragStart(item.field.id, $event)"
              @dragover.prevent="onCardDragOver(item.field.id)"
              @drop.prevent="onCardDrop(item.field.id)"
              @dragend="onCardDragEnd">
              <span class="card-index">{{ index + 1 }}</span>
              <component :is="fieldMeta(item.field).icon" class="card-field-icon" />
              <div class="card-row-body">
                <div class="card-row-title">
                  <strong>{{ fieldMeta(item.field).label }}</strong>
                  <span class="badge" :class="{ 'warn-badge': Boolean(item.blockedReason) }">
                    {{ item.visibilityLabel }}
                  </span>
                  <span v-if="item.corrected" class="badge edited-badge">已修正</span>
                </div>
                <p class="card-row-value" :class="{ muted: !item.included }">
                  {{ item.text }}
                </p>
              </div>
              <div class="card-row-controls">
                <button type="button" class="icon" title="上移一行" :aria-label="`上移${fieldMeta(item.field).label}`"
                  :disabled="index === 0" @click="moveCardRow(item.field.id, 'up')">
                  <ChevronUp />
                </button>
                <button type="button" class="icon" title="下移一行" :aria-label="`下移${fieldMeta(item.field).label}`"
                  :disabled="index === cardItems.length - 1" @click="moveCardRow(item.field.id, 'down')">
                  <ChevronDown />
                </button>
                <button type="button" class="mini-btn"
                  @click="toggleCardRowAuthorization(item.field)">
                  {{ !item.authorized ? '允许展示' : '隐藏' }}
                </button>
                <button type="button" class="icon" :title="`编辑${fieldMeta(item.field).label}`"
                  :aria-label="`在面板中编辑${fieldMeta(item.field).label}`"
                  @click="openFieldEditor(item.field)">
                  <Edit3 />
                </button>
              </div>
            </div>
          </div>

          <div v-else class="card-empty">
            <ScanLine />
            <p v-if="props.recognition === 'loading'">正在本地识别字段，识别完成后可在此编排信息卡顺序…</p>
            <p v-else>当前图片暂无结构化识别字段，无法编排信息卡行。</p>
            <button type="button" class="btn secondary" @click="switchMode('original')">
              <SquareDashed />切回原图遮挡手动画框
            </button>
          </div>
        </div>
        <p class="canvas-tip">可通过上下箭头或拖拽调整卡片字段顺序；切换回原图模式时将保留手动框并自动恢复字段遮挡</p>
      </div>
    </section>

    <aside class="panel">
      <slot name="purpose" />

      <div class="field-head">
        <h2>{{ props.fields.length ? '隐私字段与建议' : '手动处理' }}</h2>
        <button v-if="actionableHideSuggestions.length" class="apply"
          @click="applySuggestionList(actionableHideSuggestions)">
          应用建议 ({{ actionableHideSuggestions.length }})
        </button>
      </div>

      <div class="recognition-bar" :class="'tone-' + recognitionStatus.tone" role="status">
        <LoaderCircle v-if="recognitionStatus.tone === 'loading'" class="spin" />
        <Sparkles v-else-if="recognitionStatus.tone === 'ready'" />
        <ScanLine v-else />
        <span>{{ recognitionStatus.text }}</span>
      </div>

      <div v-if="invalidChoiceCount" class="invalid-choice-banner" role="alert">
        <div class="invalid-banner-text">
          <AlertTriangle />
          <span>存在 {{ invalidChoiceCount }} 项原图无法自动处理的字段选择，需清除并改用手动画框后才能预览。</span>
        </div>
        <button type="button" class="mini-btn primary-mini" @click="clearAllInvalidChoices">
          清除无效选择
        </button>
      </div>

      <section v-if="activeSuggestions.length" class="suggestion-box" aria-label="保护建议">
        <div v-for="item in activeSuggestions" :key="item.id"
          class="suggestion-item" :class="{ review: !canAcceptSuggestion(item) }"
          :data-suggestion-id="item.id"
          @mouseenter="highlightedFieldId = item.fieldId"
          @mouseleave="highlightedFieldId = undefined">
          <div class="suggestion-main">
            <div class="suggestion-title">
              <AlertTriangle v-if="!canAcceptSuggestion(item)" />
              <strong>{{ suggestionFieldLabel(item) }}</strong>
              <span class="badge">{{ canAcceptSuggestion(item) ? '建议遮挡' : '需手动画框核对' }}</span>
            </div>
            <p class="muted">{{ item.reason }}</p>
          </div>
          <div class="suggestion-actions">
            <button v-if="canAcceptSuggestion(item)" type="button" class="mini-btn primary-mini"
              @click="applySuggestionList([item])">采纳</button>
            <button type="button" class="mini-btn"
              @click="dismissSuggestion(item)">忽略</button>
          </div>
        </div>
      </section>

      <p v-if="fieldNotice" role="status" class="field-notice">{{ fieldNotice }}</p>

      <div v-if="props.fields.length" class="options field-list">
        <div v-for="field in props.fields" :key="field.id"
          class="field-card" :class="{ expanded: editingFieldId === field.id }"
          :data-field-id="field.id"
          @mouseenter="highlightedFieldId = field.id"
          @mouseleave="highlightedFieldId = undefined">
          <div class="field-row">
            <button type="button" class="option field-toggle"
              :class="{ 'manual-only': !canAutoMaskInOriginal(field) }"
              role="checkbox"
              :aria-checked="isMasked(field)"
              :aria-disabled="!canAutoMaskInOriginal(field) && !isInvalidInOriginal(field)"
              @click="toggleFieldHidden(field)">
              <component :is="fieldMeta(field).icon" />
              <span class="field-text">
                <span class="field-label-line">
                  <span>{{ fieldMeta(field).label }}</span>
                  <span v-if="field.occurrences.length > 1" class="badge">×{{ field.occurrences.length }}</span>
                  <span v-if="!isCardMode && hasUnlocatedOccurrence(field)" class="badge warn-badge">需手动画框</span>
                  <span v-if="isInvalidInOriginal(field)" class="badge warn-badge">选择无效</span>
                  <span v-if="fieldTextInfo(field).corrected" class="badge edited-badge">已修正</span>
                  <span v-if="!isInvalidInOriginal(field) && fieldVisibility(field.id) !== 'hidden' && fieldVisibility(field.id) !== 'full'"
                    class="badge">{{ VISIBILITY_LABELS[fieldVisibility(field.id)] }}</span>
                </span>
                <span class="field-preview">{{ fieldTextInfo(field).text }}</span>
              </span>
              <span class="tick" :class="{ disabled: !canAutoMaskInOriginal(field) }">
                <Check v-if="isMasked(field)" />
              </span>
            </button>
            <button v-if="isInvalidInOriginal(field)" type="button" class="mini-btn warn-btn"
              :aria-label="`清除${fieldMeta(field).label}的无效选择`"
              @click="clearSingleInvalidChoice(field)">清除</button>
            <button type="button" class="icon edit-trigger"
              :aria-expanded="editingFieldId === field.id"
              :aria-label="`编辑${fieldMeta(field).label}`"
              :title="`编辑${fieldMeta(field).label}`"
              @click="toggleFieldEditor(field)">
              <Edit3 />
            </button>
          </div>

          <div v-if="editingFieldId === field.id" class="field-drawer">
            <template v-if="canAutoMaskInOriginal(field)">
              <div class="drawer-block">
                <span class="drawer-label">可见范围</span>
                <div class="visibility-pills" role="group" :aria-label="`${fieldMeta(field).label}可见范围`">
                  <button v-for="opt in visibilityOptionsFor(field.kind, props.edits.mode)" :key="opt.value"
                    type="button" class="pill-btn"
                    :aria-pressed="!isInvalidInOriginal(field) && fieldVisibility(field.id) === opt.value"
                    @click="chooseVisibility(field, opt.value)">
                    {{ opt.label }}
                  </button>
                </div>
                <div v-if="isInvalidInOriginal(field)" class="invalid-drawer-row">
                  <span class="drawer-hint warn-text">当前可见范围在原图模式下无效，请重新选择或清除：</span>
                  <button type="button" class="mini-btn warn-btn" @click="clearSingleInvalidChoice(field)">
                    清除无效选择
                  </button>
                </div>
              </div>

              <div class="drawer-block">
                <label class="drawer-label" :for="`correct-${field.id}`">修正识别文本</label>
                <div class="correction-row">
                  <input :id="`correct-${field.id}`" v-model="correctionDraft" type="text"
                    class="correction-input" :placeholder="field.value"
                    @keydown.enter.prevent="saveFieldCorrection(field)" />
                  <button type="button" class="mini-btn primary-mini"
                    :disabled="!correctionDraft.trim() || correctionDraft.trim() === editableFieldText(field)"
                    @click="saveFieldCorrection(field)">保存</button>
                  <button v-if="fieldTextInfo(field).corrected" type="button" class="mini-btn"
                    title="恢复原始识别文本" aria-label="恢复原始识别文本"
                    @click="restoreOriginalFieldValue(field)"><RotateCcw /></button>
                </div>
              </div>
            </template>

            <div v-else class="drawer-block">
              <p class="drawer-hint warn-text">
                该字段共出现 {{ field.occurrences.length || 1 }} 处，其中存在未定位区域，原图模式不能自动整项遮挡或写入字段选择。请在左侧原图中逐处核对并手动画框覆盖。
              </p>
              <button v-if="isInvalidInOriginal(field)" type="button" class="mini-btn warn-btn"
                @click="clearSingleInvalidChoice(field)">
                清除无效选择（保留手动画框）
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="manual" v-else>
        <ScanLine />
        <p>请直接在左侧画布拖动框选要隐藏的姓名、电话、地址或其他敏感内容。</p>
        <p class="muted">识别结果就绪后将在此展示字段建议与编辑选项。</p>
      </div>

      <div class="panel-end">
        <p v-if="message" role="status" class="feedback">{{ message }}</p>
        <p v-if="!isCardMode" class="summary">已遮挡 <b>{{ totalMasks }}</b> 处</p>
        <p v-else class="summary">
          信息卡展示 <b>{{ includedCardCount }}</b> / {{ cardItems.length }} 项
          <span v-if="props.edits.masks.length"> · 原图保留 {{ props.edits.masks.length }} 处手动框</span>
        </p>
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

.mode-switch {
  display: inline-flex;
  padding: 3px;
  border-radius: 9px;
  background: #131518;
  border: 1px solid #2e3138;
  gap: 3px;
  flex-shrink: 0;
}

.mode-btn {
  height: 31px;
  padding: 0 11px;
  border-radius: 7px;
  font-size: 13px;
  font-weight: 550;
  color: var(--muted);
  gap: 6px;
  white-space: nowrap;
}

.mode-btn svg {
  width: 15px;
  height: 15px;
}

.mode-btn:hover {
  color: #e4e7ee;
}

.mode-btn[aria-pressed="true"] {
  background: var(--active);
  color: var(--yellow);
  font-weight: 650;
}

.danger:hover:not(:disabled) {
  color: #ffa998;
}

.field-highlight {
  position: absolute;
  pointer-events: none;
  border: 2px solid var(--yellow);
  background: #ffda482e;
  border-radius: 4px;
  z-index: 2;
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
  z-index: 3;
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

.card-stage {
  align-items: stretch;
}

.info-card {
  width: min(620px, 100%);
  margin: auto;
  background: var(--bg);
  border: 1px solid #32363f;
  border-radius: 14px;
  padding: 22px;
  box-shadow: 0 14px 36px #07070857;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.info-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--line);
}

.info-card-head h2 {
  margin-bottom: 4px;
}

.card-rows {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.card-row-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 12px;
  border-radius: 10px;
  background: var(--surface);
  border: 1px solid #353942;
  cursor: grab;
  transition: border-color .15s, opacity .15s, background .15s;
}

.card-row-item.excluded {
  opacity: .62;
  background: #1a1c20;
  border-style: dashed;
}

.card-row-item.drag-over {
  border-color: var(--yellow);
  background: var(--active);
}

.card-index {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: #16181c;
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.card-field-icon {
  width: 18px;
  height: 18px;
  color: var(--yellow);
  flex-shrink: 0;
}

.card-row-body {
  flex: 1;
  min-width: 0;
}

.card-row-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13.5px;
  margin-bottom: 3px;
}

.card-row-value {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-row-controls {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.card-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 14px;
  padding: 28px 16px;
  color: #cfd2da;
}

.card-empty > svg {
  width: 26px;
  height: 26px;
  color: var(--yellow);
}

.recognition-bar {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border-radius: 9px;
  background: var(--surface);
  border: 1px solid #30343b;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--muted);
  margin-bottom: 10px;
}

.recognition-bar svg {
  width: 15px;
  height: 15px;
  margin-top: 2px;
  flex-shrink: 0;
}

.recognition-bar.tone-ready svg {
  color: var(--yellow);
}

.recognition-bar.tone-loading {
  border-color: #5b502a;
  color: #e6e1cf;
}

.recognition-bar.tone-loading svg {
  color: var(--yellow);
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.spin {
  animation: spin 1s linear infinite;
}

.invalid-choice-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 11px;
  border-radius: 9px;
  background: #2d1e1b;
  border: 1px solid #6b3b31;
  color: #ffc1b3;
  font-size: 12px;
  line-height: 1.45;
  margin-bottom: 10px;
}

.invalid-banner-text {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  flex: 1;
}

.invalid-banner-text svg {
  width: 15px;
  height: 15px;
  margin-top: 2px;
  color: #ffa998;
  flex-shrink: 0;
}

.suggestion-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}

.suggestion-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 11px;
  border-radius: 9px;
  background: #23221a;
  border: 1px solid #4d4425;
}

.suggestion-item.review {
  background: #281f1b;
  border-color: #633d2e;
}

.suggestion-main {
  min-width: 0;
  flex: 1;
}

.suggestion-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  margin-bottom: 2px;
}

.suggestion-title svg {
  width: 14px;
  height: 14px;
  color: #ffa998;
}

.suggestion-main p {
  font-size: 12px;
  line-height: 1.45;
}

.suggestion-actions {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}

.mini-btn {
  height: 28px;
  padding: 0 9px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 550;
  background: var(--surface);
  border: 1px solid #3c4048;
  color: #d7dae0;
  flex-shrink: 0;
}

.mini-btn:hover:not(:disabled) {
  background: #32363f;
}

.mini-btn svg {
  width: 13px;
  height: 13px;
}

.primary-mini {
  background: var(--yellow);
  border-color: var(--yellow);
  color: #1c180c;
  font-weight: 700;
}

.primary-mini:hover:not(:disabled) {
  background: #ffe36d;
}

.warn-btn {
  background: #3b221e;
  border-color: #703e34;
  color: #ffbfb0;
}

.warn-btn:hover:not(:disabled) {
  background: #4d2c26;
}

.field-notice {
  font-size: 12px;
  line-height: 1.5;
  color: var(--yellow);
  background: #272419;
  border: 1px solid #4e4523;
  border-radius: 8px;
  padding: 8px 10px;
  margin-bottom: 10px;
}

.field-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 4px 0 14px;
}

.field-card {
  border-radius: 10px;
  border: 1px solid transparent;
  transition: background .15s, border-color .15s;
}

.field-card.expanded {
  background: #1d2025;
  border-color: #343841;
  padding-bottom: 10px;
}

.field-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.field-toggle {
  flex: 1;
  min-width: 0;
  height: auto;
  min-height: 48px;
  padding: 7px 8px;
  border-radius: 8px;
}

.field-toggle.manual-only {
  opacity: .88;
}

.tick.disabled {
  border-style: dashed;
  opacity: .45;
}

.field-text {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
  flex: 1;
  gap: 2px;
}

.field-label-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 14px;
  font-weight: 550;
}

.field-preview {
  font-size: 12px;
  color: var(--muted);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.warn-badge {
  color: #ffb4a4 !important;
  background: #3d2420 !important;
}

.edited-badge {
  color: #9be2b8 !important;
  background: #1e3729 !important;
}

.edit-trigger {
  flex-shrink: 0;
}

.field-drawer {
  padding: 6px 10px 2px;
  border-top: 1px solid #2d3037;
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.drawer-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.drawer-label {
  font-size: 12px;
  color: var(--muted);
  font-weight: 550;
}

.visibility-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.pill-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  font-size: 12px;
  background: var(--surface);
  border: 1px solid #373b43;
  color: #d6d9e0;
}

.pill-btn[aria-pressed="true"] {
  border-color: #d7b744;
  background: var(--active);
  color: var(--yellow);
  font-weight: 600;
}

.invalid-drawer-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 2px;
}

.drawer-hint {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--muted);
}

.warn-text {
  color: #ffb4a4;
}

.correction-row {
  display: flex;
  gap: 6px;
  align-items: center;
}

.correction-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid #3a3e47;
  background: #131518;
  color: inherit;
  font: inherit;
  font-size: 12.5px;
}

.correction-input:focus-visible {
  outline: 2px solid var(--yellow);
  outline-offset: 1px;
}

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

@media (max-width: 760px) {
  .mode-btn {
    padding: 0 8px;
    font-size: 12.5px;
    gap: 4px;
  }

  .compare {
    white-space: nowrap;
  }

  .info-card {
    padding: 15px;
  }

  .card-row-item {
    flex-wrap: wrap;
  }

  .card-row-controls {
    width: 100%;
    justify-content: flex-end;
    padding-top: 6px;
    border-top: 1px solid #2b2e35;
  }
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
