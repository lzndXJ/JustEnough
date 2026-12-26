import type { CustomPurposeTemplate, Edits, Field, MaskRegion, Purpose, Rect, SourceImage } from '../contracts/index.ts'
import type { EditorProps } from '../editor/index.ts'
import { editsEqual } from '../editor/history.ts'
import type { Recognizer } from '../ocr/index.ts'
import {
  changeMode, photoAllowed, implicitMaskIds, knownFieldRects, rectsOverlap, refreshOriginalFields, resetForPurpose, type RuleEngine,
} from '../rules/index.ts'
import { createOutput, type Preview, type RenderAndVerify } from '../output/index.ts'
import { priceValue } from '../priceLabels.ts'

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

interface RegionResult {
  readonly region: Rect
  readonly fields: readonly Field[]
}

// 单独框出金额数字时，局部 OCR 可能没有货币符号，只能识别成普通文字。
function sameValue(candidate: Field, base: Field): boolean {
  if (base.kind === 'price' && (candidate.kind === 'price' || candidate.kind === 'other')) {
    const amount = priceValue(base.value)
    if (amount !== undefined) return amount === priceValue(candidate.value)
  }
  return base.kind === candidate.kind && normalizeText(base.value) === normalizeText(candidate.value)
}

/** 始终从原始证据重新关联。一个位置只豁免一个来源框，其余重叠框仍由卡片规则拦截。 */
function mergeMaskFields(baseFields: readonly Field[], results: ReadonlyMap<string, RegionResult>, previous?: readonly Field[]) {
  const base = [...baseFields]
  const unique: Field[] = []
  const aliases = new Map<string, string>()
  let matchedExisting = 0
  let ignoredImages = 0
  for (const [maskId, { region, fields }] of results) {
    if (!fields.length) ignoredImages++
    let matched = false
    for (const candidate of fields) {
      const touches = ({ rect }: Field['occurrences'][number]) => rect !== null
        && rectsOverlap(rect, region)
        && candidate.occurrences.some(part => !part.rect || rectsOverlap(rect, part.rect))
      const index = base.findIndex(field => sameValue(candidate, field) && field.occurrences.some(touches))
      if (index < 0) {
        unique.push(candidate)
        continue
      }
      matched = true
      const field = base[index]!
      aliases.set(candidate.id, field.id)
      base[index] = {
        ...field,
        ...(candidate.needsTextReview ? { needsTextReview: true } : {}),
        ...(candidate.labels?.length ? { labels: [...new Set([...(field.labels ?? []), ...candidate.labels])] } : {}),
        occurrences: field.occurrences.map(occ =>
          occ.sourceMaskId === undefined && touches(occ) ? { ...occ, sourceMaskId: maskId } : occ),
      }
    }
    if (matched) matchedExisting++
  }
  // 只复用上一版连续有效的来源。撤销画框退回整图时，不能复用画框前的对象，
  // 否则撤销快照里的旧卡片许可也会通过来源检查。
  base.forEach((field, index) => {
    const old = previous?.[index]
    if (!old || old === field) return
    if (old.needsTextReview === field.needsTextReview
      && old.labels?.join('\0') === field.labels?.join('\0')
      && field.occurrences.every((occ, i) => occ.sourceMaskId === old.occurrences[i]?.sourceMaskId)) {
      base[index] = old
    } else if (field === baseFields[index]) {
      base[index] = { ...field }
    }
  })
  return { fields: [...base, ...unique], aliases, status: { extracted: unique.length, matchedExisting, ignoredImages } }
}

function sameCustomTemplate(a?: CustomPurposeTemplate, b?: CustomPurposeTemplate): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.id === b.id && a.name === b.name && a.hideKinds.length === b.hideKinds.length
    && a.hideKinds.every((kind, index) => kind === b.hideKinds[index])
}

/** 两个入口、生成和确认都使用当前识别批次的证据。 */
export function photoIssue({ edits, recognition, fields, image }: Pick<EditorProps, 'edits' | 'recognition' | 'fields' | 'image'>) {
  if (edits.mode !== 'card' || !edits.cardPhoto) return
  if (recognition === 'unavailable') return 'PHOTO_UNAVAILABLE'
  if (recognition !== 'ready') return 'PHOTO_PENDING'
  if (!photoAllowed(edits.cardPhoto, image, fields, edits)) return 'INVALID_PHOTO'
}

/** A 的页面和嵌入弹窗共用此会话。每次选图新建，退出时 close。 */
export function createSession(
  image: SourceImage,
  purpose: Purpose,
  services: Services,
  initialCustomTemplate?: CustomPurposeTemplate,
) {
  let customTemplate: CustomPurposeTemplate | undefined = purpose === 'custom' ? initialCustomTemplate : undefined
  const output = createOutput(async (input, signal) => {
    const crop = input.mode === 'card' && edits.cardPhoto
    let photo: ImageBitmap | undefined
    let file: File
    try {
      if (crop) {
        // 先独立裁切，再交给输出模块缩放，避免采样到框外像素。
        photo = await createImageBitmap(image.file, crop.x, crop.y, crop.width, crop.height)
        signal?.throwIfAborted()
      }
      file = await services.renderAndVerify(input, signal, photo)
    } finally {
      photo?.close()
    }
    // 卡片渲染器不接收原图，只有会话能在此模式下排除误返回的原文件。
    if (file === image.file) throw new Error('INVALID_OUTPUT')
    return file
  })
  let baseFields: readonly Field[] = []
  let hasRecognized = false
  const maskResults = new Map<string, RegionResult>()
  const maskSignatures = new Map<string, string>()
  const maskTasks = new Map<string, AbortController>()
  let merged: ReturnType<typeof mergeMaskFields> | undefined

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

  function currentResult() {
    return merged ??= mergeMaskFields(baseFields, maskResults)
  }

  /** 只允许同一来源继续使用许可。局部字段并入整图时，仅将保护决定传给合并后的全部位置。 */
  function sanitizeStaleMaskRefs(target: Edits, before?: readonly Field[]): Edits {
    const { fields, aliases } = currentResult()
    const live = new Map(fields.map(field => [field.id, field]))
    let dirty = false
    function isStaleMaskField(id: string) {
      const stale = id.startsWith('mask-ocr-') && !live.has(id)
      if (stale) dirty = true
      return stale
    }
    const changed = new Map<string, Field>()
    if (before && before !== fields) {
      for (const field of before) {
        if (live.has(field.id) && live.get(field.id) !== field) changed.set(field.id, field)
      }
    }
    const expired = new Set(changed.keys())
    const cardLimits = new Map(target.cardLimits)
    const protect = (id: string) => {
      dirty = true
      const source = live.get(aliases.get(id) ?? id)
      if (!source) return
      expired.add(source.id)
      cardLimits.set(source.id, { source, visibility: 'hidden' })
    }
    const nextChoices = target.choices.filter(c => {
      if (isStaleMaskField(c.fieldId)) return false
      const prior = changed.get(c.fieldId)
      if (target.mode !== 'card' || !prior) return true
      const field = live.get(c.fieldId)!
      // 删除重叠框后，同一批次每个位置仍有等值来源时，保留已选的脱敏档位。
      // 全文许可和人工修正不能转给另一个来源。
      const limit = cardLimits.get(c.fieldId)
      if (limit?.source === prior && limit.visibility === c.visibility && c.visibility !== 'hidden'
        && c.correctedValue === undefined && prior.occurrences.some(o => o.sourceMaskId)
        && prior.needsTextReview === field.needsTextReview
        && prior.occurrences.every((o, i) => !!o.sourceMaskId === !!field.occurrences[i]?.sourceMaskId)) {
        cardLimits.set(field.id, { ...limit, source: field })
        dirty = true
        return true
      }
      protect(c.fieldId)
      return false
    })
    const nextOrder = target.cardOrder.filter(id => !isStaleMaskField(id))
    const nextRejected = target.rejectedSuggestionIds.filter(id => !isStaleMaskField(id))
    const entries = new Map(target.cardDraft?.entries)
    for (const [id, entry] of entries) {
      if (live.get(id) === entry.source) continue
      if (live.has(id)) protect(id)
      dirty = true
      entries.delete(id)
    }
    for (const [id, limit] of cardLimits) {
      if (live.get(id) === limit.source) continue
      if (isStaleMaskField(id)) cardLimits.delete(id)
      protect(id)
    }
    const originalMaskIds = target.originalMaskIds?.map(id => {
      if (aliases.has(id)) dirty = true
      return aliases.get(id) ?? id
    }).filter(id => !isStaleMaskField(id))
    const draft = target.originalDraft
    const originalChoices = draft?.choices.filter(c => !isStaleMaskField(c.fieldId))
    if (!dirty && !expired.size) return target
    const next = {
      ...target,
      ...(target.cardDraft && { cardDraft: { ...target.cardDraft, entries } }),
      cardLimits,
      ...(originalMaskIds && { originalMaskIds }),
      choices: nextChoices,
      cardOrder: nextOrder,
      rejectedSuggestionIds: nextRejected,
    }
    // 原图立即重算。卡片中先移除草稿内的过期来源，返回时应用同一套规则。
    if (target.mode === 'original') {
      return refreshOriginalFields({ fields, edits: next, purpose, customTemplate }, expired, services.rules)
    }
    if (!draft || !originalChoices) return next
    const retained = draft.fields.filter(f => !expired.has(f.id) && live.has(f.id))
    return { ...next, originalDraft: { ...draft, choices: originalChoices, fields: retained } }
  }

  function clearMaskResult(maskId: string) {
    maskTasks.get(maskId)?.abort()
    maskTasks.delete(maskId)
    maskSignatures.delete(maskId)
    if (maskResults.delete(maskId)) merged = mergeMaskFields(baseFields, maskResults, merged?.fields)
  }

  /** 对新增或尺寸/位置发生变化的手动遮挡框异步触发本地 OCR 识别。 */
  function syncMaskOcr(nextMasks: readonly MaskRegion[]) {
    const manualMasks = nextMasks.filter(isUserManualMask)
    const activeIds = new Set(manualMasks.map(m => m.id))

    for (const id of maskSignatures.keys()) {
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
          const before = currentResult().fields
          maskResults.set(mask.id, { region: maskRect, fields: extracted })
          merged = mergeMaskFields(baseFields, maskResults, before)
          edits = sanitizeStaleMaskRefs(edits, before)
          const invalidated = extracted.length > 0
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
    const { fields, status } = currentResult()
    const context = customTemplate ? { purpose, customTemplate, fields, edits } : { purpose, fields, edits }
    return {
      ...context,
      image,
      recognition,
      suggestions: services.rules.suggest(context),
      maskOcr: { ...status, pending: maskTasks.size },
    }
  }

  function update(next: Edits) {
    ensureOpen()
    // 重试只获准重置开始前的字段和草稿。手动框会随结果保留，无需中断识别。
    if (pending && hasRecognized && !editsEqual(edits, { ...next, masks: edits.masks })) {
      cancelRecognition()
    }
    output.invalidate()
    const before = currentResult().fields
    syncMaskOcr(next.masks)
    // 防止撤销删框等操作恢复已失效的局部 OCR 字段选择，同时完整保留手动遮挡框。
    edits = sanitizeStaleMaskRefs(next, before)
  }

  function changePurpose(next: Purpose, nextTemplate?: CustomPurposeTemplate) {
    ensureOpen()
    const resolvedTemplate = next === 'custom' ? nextTemplate : undefined
    if (purpose === next && sameCustomTemplate(customTemplate, resolvedTemplate)) return
    if (pending && hasRecognized) cancelRecognition()
    purpose = next
    customTemplate = resolvedTemplate
    // 整图重试后即使没有原图草稿，也要清除卡片冲突提示并保留隐藏决定。其余无变化时沿用原快照。
    const needsReset = edits.originalDraft || edits.cardDraft || edits.cardPhoto || edits.originalMaskIds?.length
      || edits.rejectedSuggestionIds.length > 0 || edits.choices.some(c => c.visibility !== 'hidden' || c.blockedFull)
    update(needsReset ? resetForPurpose(edits, currentResult().fields) : edits)
  }

  // 整图重试时，先把有效的保护还原到仍在场的局部证据。新批次通过同值、同位置
  // 匹配后再由 sanitizeStaleMaskRefs 扩展到全部位置，旧字段 ID 和展示许可不跨批次。
  function localProtections(): Pick<Edits, 'cardLimits' | 'originalMaskIds'> {
    if (!maskResults.size || (!edits.cardLimits?.size && !edits.originalMaskIds?.length)) return {}
    const { fields, aliases } = currentResult()
    const live = new Map(fields.map(field => [field.id, field]))
    const cardLimits = new Map<string, { source: Field; visibility: 'hidden' }>()
    const originalMaskIds: string[] = []
    for (const result of maskResults.values()) {
      for (const local of result.fields) {
        const id = aliases.get(local.id) ?? local.id
        const limit = edits.cardLimits?.get(id)
        if (limit && limit.source === live.get(id)) cardLimits.set(local.id, { source: local, visibility: 'hidden' })
        if (edits.originalMaskIds?.includes(id)) originalMaskIds.push(local.id)
      }
    }
    return {
      ...(cardLimits.size && { cardLimits }),
      ...(originalMaskIds.length && { originalMaskIds }),
    }
  }

  async function recognize() {
    ensureOpen()
    if (edits.mode === 'card' && edits.cardPhoto) output.invalidate()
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
      if (hasRecognized) {
        // 字段 ID 只在当前批次内有效。保留已遮住的原图像素，旧许可不能转移给新内容。
        const masks = [...edits.masks]
        if (edits.mode === 'original' || edits.originalDraft || edits.cardLimits?.size || edits.originalMaskIds?.length) {
          const original = changeMode(editorProps(), 'original')
          const hidden = implicitMaskIds(original)
          for (const c of original.choices) if (c.visibility === 'hidden') hidden.add(c.fieldId)
          const ids = new Set(masks.map(mask => mask.id))
          let serial = 0
          for (const field of baseFields) {
            if (!hidden.has(field.id)) continue
            for (const rect of knownFieldRects(field)) {
              if (masks.some(m => m.x <= rect.x && m.y <= rect.y
                && m.x + m.width >= rect.x + rect.width && m.y + m.height >= rect.y + rect.height)) continue
              while (ids.has('prior-' + serial)) serial++
              const id = 'prior-' + serial++
              masks.push({ ...rect, id })
              // 初始位置只保留遮挡，避免逐个重跑局部 OCR。用户移动或缩放后仍按手动框处理。
              maskSignatures.set(id, rectKey(rect))
            }
          }
        }
        edits = {
          mode: edits.mode, masks, choices: [], cardOrder: [], rejectedSuggestionIds: [],
          ...localProtections(),
        }
      }
      hasRecognized = true
      baseFields = result
      merged = undefined
      edits = sanitizeStaleMaskRefs(edits)
      recognition = 'ready'
      // 新证据可能使卡片的字段需要重新核对，不能覆盖用户的编辑。
      output.invalidate()
    } catch {
      if (!controller.signal.aborted) recognition = 'unavailable'
    } finally {
      if (pending === controller) pending = undefined
    }
  }

  /** 只停止整图任务，手动框和局部识别仍然有效。 */
  function cancelRecognition() {
    ensureOpen()
    if (!pending) return
    pending.abort()
    pending = undefined
    recognition = 'unavailable'
    output.invalidate()
  }

  function checkPhoto() {
    const issue = photoIssue({ edits, recognition, image, fields: currentResult().fields })
    if (issue) throw new Error(issue)
  }

  async function preview(): Promise<Preview> {
    ensureOpen()
    return output.preview(() => {
      checkPhoto()
      const content = services.rules.resolve(
        customTemplate
          ? { purpose, customTemplate, fields: currentResult().fields, edits }
          : { purpose, fields: currentResult().fields, edits },
      )
      if (content.mode !== edits.mode) throw new Error('MODE_MISMATCH')
      if (content.mode === 'card') return { mode: 'card', rows: content.rows }
      return {
        mode: 'original', source: image, masks: [...edits.masks, ...content.extraMasks],
      }
    })
  }

  function confirm(shown: Preview) {
    ensureOpen()
    checkPhoto()
    return output.confirm(shown)
  }

  function close() {
    closed = true
    pending?.abort()
    for (const controller of maskTasks.values()) controller.abort()
    maskTasks.clear()
    maskResults.clear()
    maskSignatures.clear()
    baseFields = []
    merged = undefined
    output.invalidate()
  }

  return {
    editorProps, update, changePurpose, recognize, cancelRecognition, preview, confirm,
    backToEdit: output.invalidate, close,
  }
}
