import type { FieldKind, Mode, Visibility } from '../contracts/index.ts'

const partial: Partial<Record<FieldKind, Visibility>> = {
  recipient: 'masked_name',
  phone: 'last_four',
  address: 'city',
  price: 'price_range',
  date: 'date_only',
}

/** 原图输出仅支持不透明矩形，不能用字符数估算局部遮挡坐标。 */
export function visibilityOptions(kind: FieldKind, mode: Mode): readonly Visibility[] {
  const option = mode === 'card' && partial[kind]
  return option ? ['hidden', option, 'full'] : ['hidden', 'full']
}

export function cleanValue(value: string): string {
  const text = value.trim()
  if (!text || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) throw new Error('INVALID_FIELD_VALUE')
  return text
}

function dateOnly(value: string): string | undefined {
  const match = /^(\d{4})([-./年])(\d{1,2})([-./月])(\d{1,2})(日)?(?:[T ]?(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/.exec(value)
  if (!match) return
  const [, year, first, month, second, day, suffix] = match
  if (first === '年' ? second !== '月' : first !== second || suffix) return
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1
    || date.getUTCDate() !== Number(day)) return
  return date.toISOString().slice(0, 10)
}

function cityOnly(value: string): string | undefined {
  // 只截取开头的行政区，不向后搜索街道、市场或小区名中的“市”。
  const place = value.replace(/^中国/, '').replace(/^(?:\p{Script=Han}{2,4}省|内蒙古自治区|新疆维吾尔自治区|广西壮族自治区|宁夏回族自治区|西藏自治区)/u, '')
  const city = /^(\p{Script=Han}{2,7}?市)/u.exec(place)?.[1]
  if (!city || /[省区县镇村街路巷弄号楼栋室]/.test(city)) return
  return city
}

/** 只有明确选择 full 才能返回全文。解析失败时禁止回退到输入值。 */
export function displayText(kind: FieldKind, raw: string, visibility: Visibility): string {
  if (visibility === 'hidden' || !visibilityOptions(kind, 'card').includes(visibility)) {
    throw new Error('UNSUPPORTED_VISIBILITY')
  }
  const text = cleanValue(raw)
  if (visibility === 'full') return text
  const value = text.normalize('NFKC').replace(/\s/g, '')
  switch (visibility) {
    case 'last_four': {
      const number = value.replace(/^(?:\(\+?86\)|\+?86)-?/, '')
      if (/^1[3-9]\d-?\d{4}-?\d{4}$/.test(number)) return '*******' + number.slice(-4)
      break
    }
    case 'masked_name': {
      if (/^\p{Script=Han}[\p{Script=Han}·]{1,19}$/u.test(value)) {
        const chars = Array.from(value)
        return chars[0] + '*'.repeat(chars.length - 1)
      }
      break
    }
    case 'city': {
      const city = cityOnly(value)
      if (city) return city
      break
    }
    case 'price_range': {
      const amount = /^(?:¥|CNY|人民币)?(\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,2})?元?$/i.exec(value)
      if (!amount) break
      // 人民币区间左闭右开。只需整数元，避免浮点舍入跨过边界。
      const start = Math.floor(Number(amount[1]!.replaceAll(',', '')) / 500) * 500
      return '¥' + start + '–' + (start + 500)
    }
    case 'date_only': {
      const date = dateOnly(value)
      if (date) return date
      break
    }
  }
  throw new Error('INVALID_FIELD_VALUE')
}
