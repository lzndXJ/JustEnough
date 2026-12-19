import { ref } from 'vue'
import type { CustomPurposeTemplate, FieldKind, Purpose } from '../contracts/index.ts'

export interface BuiltinPurposeMeta {
  readonly id: Purpose
  readonly label: string
  readonly note: string
  readonly cardNote: string
  readonly badge: string
}

/** 四项内置分享用途模板定义。 */
export const BUILTIN_PURPOSES: readonly BuiltinPurposeMeta[] = [
  {
    id: 'public_post',
    label: '公开晒单',
    note: '自动勾选姓名、手机号、地址、订单号、金额和时间。',
    cardNote: '推荐展示商品和价格区间。',
    badge: '默认严格遮挡',
  },
  {
    id: 'recommend',
    label: '推荐朋友',
    note: '自动勾选收件信息、订单号和时间，可保留价格。',
    cardNote: '推荐展示商品和实际金额。',
    badge: '保留价格',
  },
  {
    id: 'customer_support',
    label: '联系客服',
    note: '自动勾选收件信息，可保留订单号、金额和时间供客服核对。',
    cardNote: '推荐展示商品、订单编号、金额和时间。',
    badge: '保留订单核对项',
  },
  {
    id: 'custom',
    label: '自己选择',
    note: '仅保留手动遮挡，可自行勾选或框选。',
    cardNote: '清空推荐，自行选择展示内容。',
    badge: '完全手动',
  },
] as const

export interface TemplateFieldOption {
  readonly kind: FieldKind
  readonly label: string
  readonly hint: string
}

/** 自定义遮挡模板支持自动识别并遮挡的信息类型。 */
export const TEMPLATE_FIELD_OPTIONS: readonly TemplateFieldOption[] = [
  { kind: 'recipient', label: '收件人', hint: '姓名与收货人称呼' },
  { kind: 'phone', label: '手机号码', hint: '手机号与联系方式' },
  { kind: 'address', label: '收货地址', hint: '省市区与门牌详情' },
  { kind: 'order_id', label: '订单编号', hint: '订单号与交易单号' },
  { kind: 'price', label: '金额', hint: '单价、实付与优惠金额' },
  { kind: 'date', label: '日期与时间', hint: '下单及支付时间' },
  { kind: 'product', label: '商品名称', hint: '商品标题与规格描述' },
] as const

export const DEFAULT_CUSTOM_HIDE_KINDS: readonly FieldKind[] = ['recipient', 'phone', 'address']

const ALLOWED_KINDS = new Set<FieldKind>(TEMPLATE_FIELD_OPTIONS.map(item => item.kind))
const KIND_LABEL_MAP = new Map<FieldKind, string>(TEMPLATE_FIELD_OPTIONS.map(item => [item.kind, item.label]))
const STORAGE_KEY = 'justenough.custom-purpose-templates.v1'

let templateSerial = 0

function normalizeHideKinds(kinds: readonly unknown[]): FieldKind[] {
  const unique = new Set<FieldKind>()
  for (const item of kinds) {
    if (typeof item === 'string' && ALLOWED_KINDS.has(item as FieldKind)) {
      unique.add(item as FieldKind)
    }
  }
  return TEMPLATE_FIELD_OPTIONS.map(option => option.kind).filter(kind => unique.has(kind))
}

function readStoredTemplates(): CustomPurposeTemplate[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const result: CustomPurposeTemplate[] = []
    const seen = new Set<string>()
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const id = typeof item.id === 'string' ? item.id.trim() : ''
      const name = typeof item.name === 'string' ? item.name.trim().slice(0, 24) : ''
      const hideKinds = Array.isArray(item.hideKinds) ? normalizeHideKinds(item.hideKinds) : []
      if (!id || !name || !hideKinds.length || seen.has(id)) continue
      seen.add(id)
      result.push({ id, name, hideKinds })
    }
    return result
  } catch {
    return []
  }
}

function persistTemplates(list: readonly CustomPurposeTemplate[]) {
  try {
    if (typeof localStorage === 'undefined') return
    // 仅持久化用户自定义的模板名称与字段类型枚举，绝不写入任何图片或识别正文。
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    // 隐私模式或禁用存储时回退到内存态。
  }
}

const templates = ref<CustomPurposeTemplate[]>(readStoredTemplates())

/** 生成自定义模板的自动遮挡说明。 */
export function describeCustomTemplate(template: CustomPurposeTemplate): string {
  const labels = template.hideKinds.map(kind => KIND_LABEL_MAP.get(kind) ?? kind)
  return labels.length ? '自动遮挡：' + labels.join('、') : '不自动遮挡，可手动勾选'
}

/** 构造用于界面绑定的统一用途键值。 */
export function purposeOptionKey(purpose: Purpose, customTemplate?: CustomPurposeTemplate): string {
  return purpose === 'custom' && customTemplate ? 'template:' + customTemplate.id : purpose
}

/** 解析统一用途键值，返回对应的内置用途与自定义模板。 */
export function resolvePurposeOptionKey(
  key: string,
  list: readonly CustomPurposeTemplate[] = templates.value,
): { purpose: Purpose; customTemplate?: CustomPurposeTemplate } {
  if (key.startsWith('template:')) {
    const id = key.slice('template:'.length)
    const found = list.find(item => item.id === id)
    if (found) return { purpose: 'custom', customTemplate: found }
    return { purpose: 'custom' }
  }
  if (key === 'public_post' || key === 'recommend' || key === 'customer_support' || key === 'custom') {
    return { purpose: key }
  }
  return { purpose: 'public_post' }
}

/** 保存（新建或更新）自定义自动遮挡模板。 */
export function saveCustomTemplate(input: {
  id?: string
  name: string
  hideKinds: readonly FieldKind[]
}): CustomPurposeTemplate {
  const name = input.name.trim().slice(0, 24)
  const hideKinds = normalizeHideKinds(input.hideKinds)
  if (!name) throw new Error('EMPTY_TEMPLATE_NAME')
  if (!hideKinds.length) throw new Error('EMPTY_TEMPLATE_FIELDS')

  const existingIndex = input.id ? templates.value.findIndex(item => item.id === input.id) : -1
  const next: CustomPurposeTemplate = {
    id: existingIndex >= 0 ? templates.value[existingIndex]!.id : `tpl-${Date.now()}-${++templateSerial}`,
    name,
    hideKinds,
  }
  const updated = existingIndex >= 0
    ? templates.value.map((item, idx) => idx === existingIndex ? next : item)
    : [...templates.value, next]
  templates.value = updated
  persistTemplates(updated)
  return next
}

/** 删除指定 ID 的自定义模板。 */
export function deleteCustomTemplate(id: string) {
  const updated = templates.value.filter(item => item.id !== id)
  if (updated.length === templates.value.length) return
  templates.value = updated
  persistTemplates(updated)
}

/** 获取响应式自定义模板列表及增删改方法。 */
export function usePurposeTemplates() {
  return {
    templates,
    saveTemplate: saveCustomTemplate,
    deleteTemplate: deleteCustomTemplate,
  }
}
