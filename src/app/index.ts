import type { Edits, Field, MaskRegion, Purpose, Rect, SourceImage } from '../contracts/index.ts'
import type { EditorProps, MaskOcrStatus } from '../editor/index.ts'
import type { Recognizer } from '../ocr/index.ts'
import { getFieldMasks, rectsOverlap, resetForPurpose, type RuleEngine } from '../rules/index.ts'
import { createOutput, type Preview, type RenderAndVerify } from '../output/index.ts'

export { readImage } from './readImage.ts'

/** 两种入口共用的输入检查。A 检查真实类型、尺寸、解码能力，失败时拒绝。 */
export type ReadImage = (file: File) => Promise<SourceImage>

export interface Services {
  readonly rules: RuleEngine
  readonly recognizer?: Recognizer
  /** 用于手动遮挡区局部 OCR 识别；未单独指定时回落到 recognizer.recognizeRegion。 */
  readonly regionRecognizer?: Pick<Recognizer, 'recognizeRegion'>
  readonly renderAndVerify: RenderAndVerify
  /** 后台异步状态更新回调（如遮挡区局部 OCR 完成）；invalidated 为 true 时表示当前预览已失效。 */
  readonly onAsyncUpdate?: (event: { readonly invalidated: boolean }) => void
}

function rectKey(rect: Rect): string {
  return [rect.x, rect.y, rect.width, rect.height].join(',')
}

function normalizeText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
}

function isUserManualMask(mask: MaskRegion): boolean {
  return !mask.id.startsWith('spot:')
}

/** 仅允许对同类型、同规范文本且坐标重叠的整图字段建立来源框关联。 */
function isMatchingBaseField(candidate: Field, base: Field, region: Rect): boolean {
  if (base.kind !== candidate.kind) return false
  if (normalizeText(base.value) !== normalizeText(candidate.value)) return false
  return base.occurrences.some(occ => occ.rect !== null && rectsOverlap(occ.rect, region))
}

/** A 的页面和嵌入弹窗共用此会话。每次选图新建，退出时 close。 */
export function createSession(image: SourceImage, purpose: Purpose, services: Services) {
  const output = createOutput(async (input, signal) => {
    const file = await services.renderAndVerify(input, signal)
    // 卡片渲染器不接收原图，只有会话能在此模式下排除误返回的原文件。
    if (file === image.file) throw new Error('INVALID_OUTPUT')
    return file
  })
  let baseFields: readonly Field[] = []
  const maskFields = new Map<string, readonly Field[]>()
  const maskSignatures = new Map<string, string>()
  const maskTasks = new Map<string, AbortController>()
  const maskMatchedBase = new Set<string>()
  const ignoredImageMasks = new Set<string>()
  let cachedFields: readonly Field[] = []
  let fieldsDirty = false

  let recognition: EditorProps['recognition'] = 'idle'
  let edits: Edits = {
    mode: 'original', masks: [], choices: [], cardOrder: [], rejectedSuggestionIds: [],
  }
  let pending: AbortController | undefined
  let closed = false

  const regionOcr = services.regionRecognizer?.recognizeRegion ?? services.recognizer?.recognizeRegion

  function ensureOpen() {
    if (closed) throw new Error('SESSION_CLOSED')
  }

  function currentFields(): readonly Field[] {
    if (fieldsDirty) {
      cachedFields = [...baseFields, ...Array.from(maskFields.values()).flat()]
      fieldsDirty = false
    }
    return cachedFields
  }

  function maskOcrStatus(): MaskOcrStatus {
    let extracted = 0
    for (const list of maskFields.values()) extracted += list.length
    return {
      pending: maskTasks.size,
      extracted,
      matchedExisting: maskMatchedBase.size,
      ignoredImages: ignoredImageMasks.size,
    }
  }

  /** 将局部识别命中的整图字段出现位置关联到来源手动框，仅在尚未被其他框占有时绑定。 */
  function linkExtractedAgainstBase(maskId: string, region: Rect, extracted: readonly Field[]) {
    const unique: Field[] = []
    let matchedAny = false
    let nextBase: Field[] | undefined

    for (const candidate of extracted) {
      const targetList = nextBase ?? baseFields
      const baseIndex = targetList.findIndex(base => isMatchingBaseField(candidate, base, region))
      if (baseIndex === -1) {
        unique.push(candidate)
        continue
      }
      matchedAny = true
      const base = targetList[baseIndex]!
      let occUpdated = false
      const nextOccurrences = base.occurrences.map(occ => {
        if (!occ.rect || occ.sourceMaskId !== undefined || !rectsOverlap(occ.rect, region)) return occ
        occUpdated = true
        return { ...occ, sourceMaskId: maskId }
      })
      if (occUpdated) {
        if (!nextBase) nextBase = [...baseFields]
        nextBase[baseIndex] = { ...base, occurrences: nextOccurrences }
      }
    }

    const linkedChanged = nextBase !== undefined
    if (nextBase) {
      baseFields = nextBase
      fieldsDirty = true
    }
    return { unique, matchedAny, linkedChanged }
  }

  /** 解除整图字段中指向指定已删除/已修改手动框的来源关联。 */
  function unlinkMaskFromBase(maskId: string): boolean {
    let changed = false
    const nextBase = baseFields.map(field => {
      if (!field.occurrences.some(occ => occ.sourceMaskId === maskId)) return field
      changed = true
      return {
        ...field,
        occurrences: field.occurrences.map(occ => {
          if (occ.sourceMaskId !== maskId) return occ
          const { sourceMaskId: _, ...rest } = occ
          return rest
        }),
      }
    })
    if (changed) {
      baseFields = nextBase
      fieldsDirty = true
    }
    return changed
  }

  /** 清理 edits 中已不存在于当前字段集合的局部 OCR 字段引用，保留所有手动遮挡框与其他字段选择。 */
  function sanitizeStaleMaskRefs(target: Edits): Edits {
    const liveIds = new Set(currentFields().map(f => f.id))
    const isStaleMaskField = (id: string) => id.startsWith('mask-ocr-') && !liveIds.has(id)
    const nextChoices = target.choices.filter(c => !isStaleMaskField(c.fieldId))
    const nextOrder = target.cardOrder.filter(id => !isStaleMaskField(id))
    const nextRejected = target.rejectedSuggestionIds.filter(id => !isStaleMaskField(id))
    if (nextChoices.length === target.choices.length
      && nextOrder.length === target.cardOrder.length
      && nextRejected.length === target.rejectedSuggestionIds.length) return target
    return {
      ...target,
      choices: nextChoices,
      cardOrder: nextOrder,
      rejectedSuggestionIds: nextRejected,
    }
  }

  function clearMaskResult(maskId: string) {
    maskTasks.get(maskId)?.abort()
    maskTasks.delete(maskId)
    maskSignatures.delete(maskId)
    maskMatchedBase.delete(maskId)
    ignoredImageMasks.delete(maskId)
    unlinkMaskFromBase(maskId)
    const prev = maskFields.get(maskId)
    if (prev?.length) {
      maskFields.delete(maskId)
      fieldsDirty = true
    }
  }

  /** 对新增或尺寸/位置发生变化的手动遮挡框异步触发本地 OCR 识别。 */
  function syncMaskOcr(nextMasks: readonly MaskRegion[]) {
    const manualMasks = nextMasks.filter(isUserManualMask)
    const activeIds = new Set(manualMasks.map(m => m.id))

    for (const id of [
      ...maskSignatures.keys(),
      ...maskFields.keys(),
      ...maskTasks.keys(),
      ...maskMatchedBase,
      ...ignoredImageMasks,
    ]) {
      if (!activeIds.has(id)) clearMaskResult(id)
    }

    if (!regionOcr) return

    for (const mask of manualMasks) {
      const signature = rectKey(mask)
      if (maskSignatures.get(mask.id) === signature) continue

      // 区域发生变更时取消旧任务并撤回该框此前提取的旧字段许可。
      clearMaskResult(mask.id)
      maskSignatures.set(mask.id, signature)

      const controller = new AbortController()
      maskTasks.set(mask.id, controller)
      const maskRect: Rect = { x: mask.x, y: mask.y, width: mask.width, height: mask.height }

      void regionOcr(image, maskRect, mask.id, controller.signal)
        .then(extracted => {
          if (closed || controller.signal.aborted || maskSignatures.get(mask.id) !== signature) return
          maskTasks.delete(mask.id)
          const { unique, matchedAny, linkedChanged } = linkExtractedAgainstBase(mask.id, maskRect, extracted)
          let invalidated = linkedChanged

          if (unique.length) {
            maskFields.set(mask.id, unique)
            fieldsDirty = true
            invalidated = true
          } else {
            maskFields.delete(mask.id)
          }

          if (matchedAny) {
            maskMatchedBase.add(mask.id)
            ignoredImageMasks.delete(mask.id)
          } else if (unique.length) {
            maskMatchedBase.delete(mask.id)
            ignoredImageMasks.delete(mask.id)
          } else {
            // 未识别出有效文字（纯图片/非文字区域），不做后续处理。
            maskMatchedBase.delete(mask.id)
            ignoredImageMasks.add(mask.id)
          }

          if (invalidated) output.invalidate()
          services.onAsyncUpdate?.({ invalidated })
        })
        .catch(() => {
          if (closed || controller.signal.aborted) return
          if (maskTasks.get(mask.id) === controller) maskTasks.delete(mask.id)
          services.onAsyncUpdate?.({ invalidated: false })
        })
    }
  }

  function editorProps(): EditorProps {
    ensureOpen()
    const fields = currentFields()
    const context = { purpose, fields, edits }
    return {
      ...context,
      image,
      recognition,
      suggestions: services.rules.suggest(context),
      maskOcr: maskOcrStatus(),
    }
  }

  function update(next: Edits) {
    ensureOpen()
    output.invalidate()
    syncMaskOcr(next.masks)
    // 防止撤销删框等操作恢复已失效的局部 OCR 字段选择，同时完整保留手动遮挡框。
    edits = sanitizeStaleMaskRefs(next)
  }

  function changePurpose(next: Purpose) {
    ensureOpen()
    if (purpose === next) return
    purpose = next
    // 无许可需要撤回时沿用原快照，单独切换用途不会被误判为未保存的图片编辑。
    const needsReset = edits.rejectedSuggestionIds.length > 0 || edits.choices.some(c => c.visibility !== 'hidden')
    update(needsReset ? resetForPurpose(edits) : edits)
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
      if (baseFields.length) {
        // 字段 ID 只在当前批次内有效。保留已遮住的原图像素，旧许可不能转移给新内容。
        const masks = [...edits.masks]
        if (edits.mode === 'original') {
          const hidden = new Set(edits.choices.filter(c => c.visibility === 'hidden').map(c => c.fieldId))
          const ids = new Set(masks.map(mask => mask.id))
          let serial = 0
          for (const field of baseFields) {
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
      baseFields = result
      // 整图识别到达后，将此前已完成的局部识别字段重新与新整图字段对齐去重并关联来源框。
      for (const [maskId, extracted] of [...maskFields.entries()]) {
        const mask = edits.masks.find(m => m.id === maskId)
        if (!mask) continue
        const { unique, matchedAny } = linkExtractedAgainstBase(maskId, mask, extracted)
        if (unique.length) maskFields.set(maskId, unique)
        else maskFields.delete(maskId)
        if (matchedAny) {
          maskMatchedBase.add(maskId)
          ignoredImageMasks.delete(maskId)
        }
      }
      fieldsDirty = true
      edits = sanitizeStaleMaskRefs(edits)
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
      const content = services.rules.resolve({ purpose, fields: currentFields(), edits })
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
    for (const controller of maskTasks.values()) controller.abort()
    maskTasks.clear()
    maskFields.clear()
    maskSignatures.clear()
    maskMatchedBase.clear()
    ignoredImageMasks.clear()
    baseFields = []
    cachedFields = []
    fieldsDirty = false
    output.invalidate()
  }

  return {
    editorProps, update, changePurpose, recognize, preview, confirm,
    backToEdit: output.invalidate, close,
  }
}
