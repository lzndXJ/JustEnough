import type { Edits, Purpose, SourceImage } from '../contracts/index.ts'
import type { EditorProps } from '../editor/index.ts'
import type { Recognizer } from '../ocr/index.ts'
import { getFieldMasks, resetForPurpose, type RuleEngine } from '../rules/index.ts'
import { createOutput, type Preview, type RenderAndVerify } from '../output/index.ts'

export { readImage } from './readImage.ts'

/** 两种入口共用的输入检查。A 检查真实类型、尺寸、解码能力，失败时拒绝。 */
export type ReadImage = (file: File) => Promise<SourceImage>

export interface Services {
  readonly rules: RuleEngine
  readonly recognizer?: Recognizer
  readonly renderAndVerify: RenderAndVerify
}

/** A 的页面和嵌入弹窗共用此会话。每次选图新建，退出时 close。 */
export function createSession(image: SourceImage, purpose: Purpose, services: Services) {
  const output = createOutput(services.renderAndVerify)
  let fields: EditorProps['fields'] = []
  let recognition: EditorProps['recognition'] = 'idle'
  let edits: Edits = {
    mode: 'original', masks: [], choices: [], cardOrder: [], rejectedSuggestionIds: [],
  }
  let pending: AbortController | undefined
  let closed = false

  function ensureOpen() {
    if (closed) throw new Error('SESSION_CLOSED')
  }

  function editorProps(): EditorProps {
    ensureOpen()
    const context = { purpose, fields, edits }
    return { ...context, image, recognition, suggestions: services.rules.suggest(context) }
  }

  function update(next: Edits) {
    ensureOpen()
    output.invalidate()
    edits = next
  }

  function changePurpose(next: Purpose) {
    ensureOpen()
    if (purpose === next) return
    purpose = next
    // 只在当前原图会话沿用用户主动拒绝过的建议。历史 full、信息卡等仍由规则模块重新复核。
    const explicit = (id: string) => edits.rejectedSuggestionIds.includes(id)
    if (edits.mode === 'original' && edits.choices.every(c =>
      c.visibility === 'hidden' || (c.visibility === 'full' && explicit(c.fieldId)))) {
      output.invalidate()
      return
    }
    const reset = resetForPurpose(edits)
    if (edits.mode === 'card') return update(reset)
    const keep = edits.choices.filter(c => c.visibility === 'full' && explicit(c.fieldId))
    const kept = new Set(keep.map(c => c.fieldId))
    update({
      ...reset,
      choices: [...reset.choices.filter(c => !kept.has(c.fieldId)), ...keep],
      rejectedSuggestionIds: [...kept],
    })
  }

  async function recognize() {
    ensureOpen()
    if (!services.recognizer) {
      recognition = 'unavailable'
      return
    }
    pending?.abort()
    const controller = new AbortController()
    pending = controller
    recognition = 'loading'
    try {
      const result = await services.recognizer.recognize(image, controller.signal)
      if (controller.signal.aborted) return
      if (fields.length) {
        // 字段 ID 只在当前批次内有效。保留已遮住的原图像素，旧许可不能转移给新内容。
        const masks = [...edits.masks]
        if (edits.mode === 'original') {
          const hidden = new Set(edits.choices.filter(c => c.visibility === 'hidden').map(c => c.fieldId))
          const ids = new Set(masks.map(mask => mask.id))
          let serial = 0
          for (const field of fields) {
            if (!hidden.has(field.id)) continue
            for (const rect of getFieldMasks(field) ?? []) {
              if (masks.some(m => m.x === rect.x && m.y === rect.y && m.width === rect.width && m.height === rect.height)) continue
              while (ids.has('prior-' + serial)) serial++
              masks.push({ ...rect, id: 'prior-' + serial++ })
            }
          }
        }
        edits = { ...edits, masks, choices: [], cardOrder: [], rejectedSuggestionIds: [] }
      }
      fields = result
      recognition = 'ready'
      // 新证据可能使卡片的字段需要重新核对，不能覆盖用户的编辑。
      output.invalidate()
    } catch {
      if (!controller.signal.aborted) recognition = 'unavailable'
    }
  }

  async function preview(): Promise<Preview> {
    ensureOpen()
    return output.preview(() => {
      const content = services.rules.resolve({ purpose, fields, edits })
      if (content.mode !== edits.mode) throw new Error('MODE_MISMATCH')
      if (content.mode === 'card') return { mode: 'card', rows: content.rows }
      return {
        mode: 'original', source: image, masks: [...edits.masks, ...content.extraMasks],
      }
    })
  }

  function confirm(shown: Preview) {
    ensureOpen()
    return output.confirm(shown)
  }

  function close() {
    closed = true
    pending?.abort()
    fields = []
    output.invalidate()
  }

  return {
    editorProps, update, changePurpose, recognize, preview, confirm,
    backToEdit: output.invalidate, close,
  }
}
