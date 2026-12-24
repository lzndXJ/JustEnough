import type { EditContext, Edits, SourceImage, Suggestion } from '../contracts/index.ts'

export { default as CardActions } from './CardActions.vue'
export { default as Editor } from './Editor.vue'

/** 遮挡区局部 OCR 识别状态汇总（用于右侧工作台提示）。 */
export interface MaskOcrStatus {
  readonly pending: number
  readonly extracted: number
  readonly matchedExisting: number
  readonly ignoredImages: number
}

/** B 的 Vue 编辑器。父页面传入只读快照和候选，编辑器不直接调用 OCR 或导出。 */
export interface EditorProps extends EditContext {
  readonly sample?: boolean
  readonly busy?: boolean
  readonly message?: string
  readonly image: SourceImage
  readonly suggestions: readonly Suggestion[]
  readonly recognition: 'idle' | 'loading' | 'ready' | 'unavailable'
  readonly maskOcr?: MaskOcrStatus
}

/** 用于 defineEmits<EditorEmits>()。一次撤销、重做或批量采纳只发一次更新。 */
export type EditorEmits = {
  'update:edits': [next: Edits]
  preview: []
}

export { acceptSuggestions, clearInvalidOriginalChoices, manualReviewNotice } from './fields.ts'
export { fieldRows } from './fieldState.ts'
export { editsEqual } from './history.ts'
