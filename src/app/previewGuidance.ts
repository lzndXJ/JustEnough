import type { EditContext, Field, Rect } from '../contracts/index.ts'
import type { EditorProps, fieldRows } from '../editor/index.ts'
import { basicRules, getPurposeAdvice, rectsOverlap } from '../rules/index.ts'

interface PreviewField {
  id: string
  label: string
}

/** 仅在选择展示全文时提示核对可能混入该行的其他内容。 */
export function cardGuidance({ fields, edits }: Pick<EditContext, 'fields' | 'edits'>) {
  const full = new Set(edits.choices.filter(c => c.visibility === 'full').map(c => c.fieldId))
  const kinds = new Set(fields.filter(field => full.has(field.id)).map(field => field.kind))
  const checks: string[] = []
  if (kinds.has('product')) checks.push('商品名中的金额')
  if (kinds.has('address')) checks.push('地址中的电话')
  return checks.length ? '请核对人工修正项，留意' + checks.join('和') + '。' : '请核对展示内容和人工修正项。'
}

export interface PreviewGuidance {
  manualNotice: string
  pending: (PreviewField & { canLocate: boolean })[]
  review: PreviewField[]
  retained: PreviewField[]
  covered: PreviewField[]
  hint: string
}

// 与成图一致，按原图像素向外取整。局部重叠时请用户核对，不推断文字是否还能辨认。
function pixels(rect: Rect) {
  const x = Math.floor(rect.x)
  const y = Math.floor(rect.y)
  return { x, y, width: Math.ceil(rect.x + rect.width) - x, height: Math.ceil(rect.y + rect.height) - y }
}

function coverage(rect: Rect, masks: readonly Rect[]) {
  const r = pixels(rect)
  let partial = false
  for (const m of masks) {
    if (m.x <= r.x && m.y <= r.y && m.x + m.width >= r.x + r.width && m.y + m.height >= r.y + r.height) {
      return 'covered'
    }
    if (rectsOverlap(m, r)) partial = true
  }
  return partial ? 'partial' : 'visible'
}

function checkForOmissions(fields: readonly Field[]) {
  const risks: string[] = []
  const phones = fields.filter(f => f.kind === 'phone').reduce((sum, f) => sum + f.occurrences.length, 0)
  const hasAddress = fields.some(f => f.kind === 'address')
  if (phones && hasAddress && !fields.some(f => f.kind === 'recipient')) risks.push('收件人姓名')
  if (phones) risks.push('重复号码')
  if (hasAddress) risks.push('跨行门牌')
  if (fields.some(f => f.kind === 'product' || f.kind === 'price')) risks.push('商品旁的单价')
  if (risks.length === 1 && phones === 1) return '仅识别到 1 处手机号，请核对备用电话和重复号码。'
  return risks.length ? '请核对' + risks.join('、') + '。' : '请检查是否漏遮。'
}

/** 仅用于已生成的原图副本。按位置核对实际遮挡，不改变编辑器的选择或历史。 */
export function previewGuidance(
  state: EditorProps, rows: ReturnType<typeof fieldRows>, sample: boolean, manualNotice: string,
): PreviewGuidance {
  const result: PreviewGuidance = { manualNotice, pending: [], review: [], retained: [], covered: [], hint: '' }
  if (state.recognition === 'loading') result.hint = '识别尚未完成，请核对手动遮挡范围。'
  else if (state.recognition === 'unavailable') result.hint = '识别不可用，请逐处核对手动遮挡。'
  else if (!rows.length) result.hint = '未识别到字段，请逐处核对手动遮挡。'
  if (!rows.length) return result

  // 与会话生成原图副本时一致，包含定位不完整字段的已知位置。
  const content = basicRules.resolve(state)
  if (content.mode !== 'original') throw new Error('MODE_MISMATCH')
  const masks = [...state.edits.masks, ...content.extraMasks].map(pixels)
  const kinds = new Map(state.fields.map(field => [field.id, field.kind]))
  for (const row of rows) {
    // 未能完整定位的字段已由编辑器的 manualReviewNotice 统一提醒，不提供跳转。
    if (row.hidden || !row.available) continue
    const { id, label } = row
    const field = { id, label }
    const locations = row.areas.map(area => ({ area, status: coverage(area.rect, masks) }))
    const visible = locations.filter(item => item.status !== 'covered')
    if (!visible.length) {
      if (row.kept || state.edits.choices.some(c => c.fieldId === id && c.visibility === 'full')) {
        result.covered.push(field)
      }
      continue
    }
    const kind = kinds.get(id)
    const custom = state.purpose === 'custom' && kind && getPurposeAdvice('public_post', kind) === 'hide'
    if (row.review || visible.some(item => item.status === 'partial')) {
      result.review.push(field)
    } else if (row.kept && row.total === 1) {
      result.retained.push(field)
    } else if (custom || row.keptCount > 0 || visible.some(item => item.area.kind === 'guide')) {
      // 多位置只报告可见数量，不能把其他框移走后露出的内容都说成用户主动保留。
      // 编辑器默认定位到首个建议或首个位置。目标已被别的框遮住时不提供错误跳转。
      const target = row.pending[0] ?? row.areas[0]
      result.pending.push({
        id, label: row.total > 1 ? label + '（' + visible.length + ' 处）' : label,
        canLocate: visible.some(item => item.area.id === target?.id),
      })
    }
  }
  if (!sample && state.recognition === 'ready' && !manualNotice) result.hint = checkForOmissions(state.fields)
  return result
}
