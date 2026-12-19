// 订单识别和卡片复核使用相同的金额标签，避免两端对同一段文字作出不同判断。
export const priceLabel = /商品总价|商品金额|订单金额|支付金额|付款金额|总金额|订单总额|应付金额|实付金额|金额|总额|实付款?|合计|小计|运费|配送费|邮费|新品礼金|店铺优惠|平台优惠|优惠券|淘工厂秒杀立减|秒杀立减|满减|立减|商品价格|价格|单价|售价|(?:到手|券后|折后|优惠|活动|促销|会员|成交|实付|秒杀|拼团|原|特|总|现)价/
export const currency = /¥|CNY|RMB|人民币/
export const priceValuePattern = new RegExp(
  `^(?:-?(?:${currency.source}))?(\\d{1,9}|\\d{1,3}(?:,\\d{3}){1,2})(?:\\.(\\d{1,2}))?元?$`, 'i',
)

// 整图和裁剪结果比较金额绝对值。局部框可能只留下减号和数字。
export function priceValue(raw: string) {
  const value = raw.normalize('NFKC').replace(/\s/g, '').replace(/^−/, '-').replace(/^-(?=\d)/, '')
  const match = priceValuePattern.exec(value)
  return match ? Number(match[1]!.replaceAll(',', '') + '.' + (match[2] ?? '0')) : undefined
}

// 单位和配送方式属于标题。只捕获标准名称，不把括号内的文字带入卡片标签。
const unit = /(?:元|人民币元?|CNY|RMB|¥)(?:\/[一-龥a-z]{1,4})?/
const qualifier = `(?:快递|配送|含税|未税|不含税|${unit.source})`
export const priceHeading = new RegExp(
  String.raw`(${priceLabel.source})(?:\(${qualifier}\)|\[${qualifier}\]|【${qualifier}】|/${unit.source})?[:^⌃↑]?`, 'i',
)
