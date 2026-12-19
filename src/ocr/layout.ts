import type { OcrWord } from './fields.ts'
import { currency, priceHeading } from '../priceLabels.ts'
import { mobileNumber, phoneTitle } from '../phone.ts'
import { dateName } from '../fieldLabels.ts'

const amountLabel = new RegExp(`(?:${priceHeading.source}|${currency.source})$`, 'i')
const amountStart = new RegExp(`^(?:-?(?:${currency.source}))?\\d`, 'i')
const phoneLabel = new RegExp(`^${phoneTitle.source}:?$`)
const timeLabel = new RegExp('^(?:' + dateName.source + '|时间|日期):?$')
const orderLabel = /^(?:订单编号|订单号码|订单号|订单ID|(?:支付宝|微信)?交易单?号|OrderID|OrderNo\.?)[:#]?$/i
const money = new RegExp(`^-?(?:${currency.source})\\d`, 'i')
const trailingMoney = new RegExp(
  String.raw`(?:${priceHeading.source}(?:-?(?:${currency.source}))?|-?(?:${currency.source}))\d+(?:\.\d{1,2})?元?$`, 'i',
)
const compact = (w: OcrWord) => w.text.normalize('NFKC').replace(/\s/g, '')
const height = (w: OcrWord) => w.bbox.y1 - w.bbox.y0
const mid = (w: OcrWord) => (w.bbox.y0 + w.bbox.y1) / 2

function isPair(left: OcrWord, right: OcrWord) {
  const key = compact(left)
  const value = compact(right)
  if (amountLabel.test(key)) return amountStart.test(value)
  if (timeLabel.test(key)) return /^(?:19|20)\d\d/.test(value)
  if (orderLabel.test(key)) return /^[A-Za-z0-9-]{6,40}(?:[|｜]?复制)?$/.test(value)
  if (phoneLabel.test(key) || /^(?:姓名|收件人|收货人|联系人|收件地址|收货地址|配送地址|地址|商品名称|商品标题):?$/.test(key)) return true
  return /^[\p{Script=Han}*·]{2,5}[,，]?$/u.test(key) && mobileNumber.test(value)
    && right.bbox.x0 - left.bbox.x1 <= 2 * height(right)
}

function possibleTitle(text: string) {
  return text.length >= 5 && text.length <= 90 && /\p{Script=Han}/u.test(text)
    && !/收件|收货|订单|电话|客服|运费|支付|金额|总价|优惠|合计|实付|折扣|立减|退款|补贴|发票|快递|物流|签收|送达|省|市.{1,6}区|地址|[:¥*]|\d{8}|专享|津贴|服务费|礼金|红包|减免/.test(text)
}

// 检测器给出独立文本行。只相连具有业务关系的相邻框，不把同一高度的两栏拼成长句。
export function layoutLines(words: readonly OcrWord[]): OcrWord[][] {
  const sorted = [...words].sort((a, b) => mid(a) - mid(b))
  const lines: OcrWord[][] = []
  for (let i = 0; i < sorted.length;) {
    const first = sorted[i++]!
    const row = [first]
    while (i < sorted.length && mid(sorted[i]!) - mid(first) <= 0.52 * Math.min(height(first), height(sorted[i]!))) {
      row.push(sorted[i++]!)
    }
    row.sort((a, b) => a.bbox.x0 - b.bbox.x0)
    for (let j = 0; j < row.length; j++) {
      const word = row[j]!
      const right = row[j + 1]
      const text = compact(word)
      if (right && isPair(word, right)) {
        lines.push([word, right])
        j++
        continue
      }
      // 商品名可能和标价共用检测框，也可能靠近独立价格框。不得将上方的优惠说明当作标题。
      const title = text.replace(trailingMoney, '')
      const besidePrice = right && money.test(compact(right)) && right.bbox.x0 - word.bbox.x1 < 16 * height(word)
      const aboveQuantity = sorted.slice(i, i + 5).some(next => /^[xX×]\d+$/.test(compact(next))
        && mid(next) - mid(word) < 3 * height(word) && next.bbox.x0 >= word.bbox.x1 - 2 * height(word))
      if (possibleTitle(title) && (besidePrice || aboveQuantity)) {
        lines.push([{ ...word, inferred: 'product' }])
      } else if (/^\d{15,24}(?:\|?复制)?$/.test(text) && !/^(?:1[3-9]\d{9}){2}/.test(text)) {
        lines.push([{ ...word, text: text.replace(/\|?复制$/, ''), inferred: 'order_id' }])
      } else if (/^\p{Script=Han}{2,16}[市省区县].{3,}/u.test(text)
        && !/订单|客服|取件码|商品|[:¥]/.test(text)
        && (!/签收|快递|物流|已送达/.test(text) || /社区|小区|街道|校区|园区|公寓|驿站/.test(text))
        && sorted.some(other => Math.abs(mid(other) - mid(word)) < 3 * height(word)
          && other.bbox.x0 < word.bbox.x1 && other.bbox.x1 > word.bbox.x0 && mobileNumber.test(compact(other)))) {
        lines.push([{ ...word, inferred: 'address' }])
      } else {
        lines.push([word])
      }
    }
  }
  return lines
}
