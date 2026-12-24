import type { Edits, FieldChoice, MaskRegion } from '../contracts/index.ts'

/** 历史记录最大步数上限。 */
export const MAX_HISTORY_STEPS = 50

/** 不可变撤销/重做历史状态。 */
export interface HistoryState {
  readonly past: readonly Edits[]
  readonly future: readonly Edits[]
}

/** 键盘事件最小子集，便于在无 DOM 环境下单元测试快捷键判定。 */
export interface ShortcutKeyInput {
  readonly key: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
  readonly altKey: boolean
}

function masksEqual(a: readonly MaskRegion[], b: readonly MaskRegion[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const left = a[i]
    const right = b[i]
    if (!left || !right) return false
    if (
      left.id !== right.id
      || left.x !== right.x
      || left.y !== right.y
      || left.width !== right.width
      || left.height !== right.height
    ) return false
  }
  return true
}

function choicesEqual(a: readonly FieldChoice[], b: readonly FieldChoice[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const left = a[i]
    const right = b[i]
    if (!left || !right) return false
    if (
      left.fieldId !== right.fieldId
      || left.visibility !== right.visibility
      || left.automatic !== right.automatic
      || left.blockedFull !== right.blockedFull
      || left.correctedValue !== right.correctedValue
    ) return false
  }
  return true
}

function stringsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

// 主动选择与推荐相同的档位，也会影响下次换用途，必须可以单独撤销。
function limitsEqual(a: Edits['cardLimits'], b: Edits['cardLimits']) {
  if (a === b) return true
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false
  for (const [id, limit] of a ?? []) {
    const other = b?.get(id)
    if (limit.source !== other?.source || limit.visibility !== other.visibility) return false
  }
  return true
}

function photosEqual(a: Edits['cardPhoto'], b: Edits['cardPhoto']) {
  return a === b || (a?.x === b?.x && a?.y === b?.y && a?.width === b?.width && a?.height === b?.height)
}

function originalDraftsEqual(a: Edits['originalDraft'], b: Edits['originalDraft']) {
  return a === b || (!!a && !!b && a.fields.length === b.fields.length
    && a.fields.every((field, index) => field === b.fields[index])
    && choicesEqual(a.choices, b.choices)
    && stringsEqual(a.rejectedSuggestionIds, b.rejectedSuggestionIds))
}

function cardDraftsEqual(a: Edits['cardDraft'], b: Edits['cardDraft']) {
  if (a === b) return true
  if (!photosEqual(a?.photo, b?.photo) || (a?.entries.size ?? 0) !== (b?.entries.size ?? 0)) return false
  for (const [id, entry] of a?.entries ?? []) {
    const other = b?.entries.get(id)
    if (!other || entry.source !== other.source || !choicesEqual([entry.choice], [other.choice])) return false
  }
  return true
}

/** 深度比较两份 Edits 快照在业务语义上是否完全等价。 */
export function editsEqual(a: Edits, b: Edits): boolean {
  if (a === b) return true
  return (
    a.mode === b.mode
    && originalDraftsEqual(a.originalDraft, b.originalDraft)
    && cardDraftsEqual(a.cardDraft, b.cardDraft)
    && stringsEqual(a.originalMaskIds ?? [], b.originalMaskIds ?? [])
    && photosEqual(a.cardPhoto, b.cardPhoto)
    && masksEqual(a.masks, b.masks)
    && choicesEqual(a.choices, b.choices)
    && limitsEqual(a.cardLimits, b.cardLimits)
    && stringsEqual(a.cardOrder, b.cardOrder)
    && stringsEqual(a.rejectedSuggestionIds, b.rejectedSuggestionIds)
  )
}

/** 创建空历史状态。 */
export function createHistory(): HistoryState {
  return { past: [], future: [] }
}

/** 清空历史状态（例如切换分享用途或更换源图片时调用）。 */
export function clearHistory(): HistoryState {
  return createHistory()
}

/**
 * 记录一次新的编辑提交。
 * 若新旧快照等价则不压栈、不标记变更，同时在有效提交时清空重做栈。
 */
export function pushHistory(
  history: HistoryState,
  current: Edits,
  next: Edits,
  limit = MAX_HISTORY_STEPS,
): { readonly state: HistoryState; readonly changed: boolean } {
  if (editsEqual(current, next)) {
    return { state: history, changed: false }
  }
  const safeLimit = Math.max(1, Math.floor(limit))
  const trimmed = history.past.slice(Math.max(0, history.past.length - safeLimit + 1))
  return {
    state: {
      past: [...trimmed, current],
      future: [],
    },
    changed: true,
  }
}

/** 执行一步撤销，返回更新后的历史状态与目标快照。 */
export function undoHistory(
  history: HistoryState,
  current: Edits,
): { readonly state: HistoryState; readonly target: Edits | undefined } {
  const target = history.past.at(-1)
  if (!target) return { state: history, target: undefined }
  return {
    state: {
      past: history.past.slice(0, -1),
      future: [...history.future, current],
    },
    target,
  }
}

/** 执行一步重做，返回更新后的历史状态与目标快照。 */
export function redoHistory(
  history: HistoryState,
  current: Edits,
): { readonly state: HistoryState; readonly target: Edits | undefined } {
  const target = history.future.at(-1)
  if (!target) return { state: history, target: undefined }
  return {
    state: {
      past: [...history.past, current],
      future: history.future.slice(0, -1),
    },
    target,
  }
}

/** 解析键盘组合键对应的撤销或重做动作。 */
export function matchHistoryShortcut(event: ShortcutKeyInput): 'undo' | 'redo' | undefined {
  if (event.altKey || (!event.ctrlKey && !event.metaKey)) return undefined
  const lower = event.key.toLowerCase()
  if (lower === 'z') {
    return event.shiftKey ? 'redo' : 'undo'
  }
  if (lower === 'y' && event.ctrlKey && !event.metaKey && !event.shiftKey) {
    return 'redo'
  }
  return undefined
}

/** 判断事件目标是否为原生文本输入或可编辑元素，避免抢占输入框自身的撤销快捷键。 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const element = target as { tagName?: unknown; isContentEditable?: unknown }
  if (element.isContentEditable === true) return true
  if (typeof element.tagName !== 'string') return false
  const tag = element.tagName.toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}
