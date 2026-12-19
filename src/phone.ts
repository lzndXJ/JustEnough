// OCR 匹配前保留分隔符长度，使每个命中仍能映射回原词框。
export const phoneTitle = /(?:备用|联系)?(?:固定电话|座机|电话|手机号码|手机号|手机)/
const gap = /[\p{Dash}.·・。•/]?/u.source
export const mobileNumber = new RegExp(
  String.raw`(?:(?:\(\+?86\)|\+?86)${gap})?1[3-9]\d${gap}(?:\d{4}|\*{2,6}|[•●·]{2,6})${gap}\d{4}`, 'u',
)
export const landline = /(?:\(0(?:[12]\d|[3-9]\d{2})\)|0(?:[12]\d|[3-9]\d{2}))[\p{Dash}.·/]?\d{7,8}/u
export const completePhone = new RegExp(`^(?:${mobileNumber.source}|${landline.source})$`, 'u')
