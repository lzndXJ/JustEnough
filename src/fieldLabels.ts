import type { Field } from './contracts/index.ts'
import { priceLabel } from './priceLabels.ts'
import { completePhone } from './phone.ts'

export const dateName = /(?:购买|下单|付款|支付|成交|创建|交易|订单|发货|签收|收货|完成|配送|退款|开票)(?:日期|时间)/
const priceName = new RegExp('^(?:' + priceLabel.source + ')$')
const timeName = new RegExp('^' + dateName.source + '$')

// 卡片和编辑器只使用已知的业务名称，不能把相邻的 OCR 原文当作标签带出。
export function fieldTitle(field: Field, fallback: string) {
  if (field.kind === 'phone' && field.value.startsWith('0') && completePhone.test(field.value)) return '固定电话'
  const known = field.kind === 'price' ? priceName : field.kind === 'date' ? timeName : undefined
  if (!known) return fallback
  return field.labels?.filter(label => known.test(label)).join('、') || fallback
}
