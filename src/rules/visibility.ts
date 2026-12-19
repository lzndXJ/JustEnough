import areas from '@province-city-china/area'
import cities from '@province-city-china/city'
import provinces from '@province-city-china/province'
import type { FieldKind, Mode, Visibility } from '../contracts/index.ts'

const partial: Partial<Record<FieldKind, readonly [Visibility, Visibility]>> = {
  recipient: ['masked_name', 'name_edges'],
  phone: ['last_two', 'last_four'],
  order_id: ['order_two', 'order_four'],
  address: ['city', 'district'],
  price: ['price_range', 'price_band'],
  date: ['month_only', 'date_only'],
}

/** 原图输出仅支持不透明矩形，不能用字符数估算局部遮挡坐标。 */
export function visibilityOptions(kind: FieldKind, mode: Mode): readonly Visibility[] {
  const option = mode === 'card' && partial[kind]
  return option ? ['hidden', ...option, 'full'] : ['hidden', 'full']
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

// 只从本地区划表取值，按上级代码约束区县，不截取任意 OCR 前缀。
function locality(value: string, district: boolean): string | undefined {
  const address = value.replace(/^中国/, '')
  const province = provinces.find(p => address.startsWith(p.name)
    || (p.name.endsWith('市') && address.startsWith(p.name.slice(0, -1) + p.name)))
  const direct = province?.name.endsWith('市')
  const place = address.slice(province?.name.length ?? 0)
  const city = direct ? province : cities.find(c => c.name.endsWith('市') && place.startsWith(c.name)
    && (!province || c.province === province.province))
  if (!city || !district) return city?.name
  const rest = direct
    ? address.slice(address.indexOf(city.name) + city.name.length).replace(/^市辖区/, '')
    : place.slice(city.name.length)
  const tail = rest.startsWith(city.name) ? rest.slice(city.name.length) : rest
  const area = areas.find(a => a.province === city.province && (direct || a.city === city.code.slice(2, 4))
    && tail.replace(/^[·,、]/, '').startsWith(a.name))
  if (area) return city.name + area.name
}

// 左闭右开，按整元计算。细档不越过粗档边界。
function priceBounds(yuan: number, fine: boolean) {
  if (yuan < 10) {
    const steps = fine ? [0, 1, 3, 5, 10] : [0, 10]
    const i = steps.findIndex(limit => limit > yuan)
    return [steps[i - 1], steps[i]]
  }
  const unit = 10 ** Math.floor(Math.log10(yuan))
  const step = fine ? unit : unit * 5
  const start = Math.floor(yuan / step) * step
  return [Math.max(unit, start), start + step]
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
    case 'order_two':
    case 'order_four': {
      const id = value.replaceAll('-', '')
      const keep = visibility === 'order_two' ? 2 : 4
      if (/^[a-zA-Z0-9]{6,40}$/.test(id)) return '****' + id.slice(-keep)
      break
    }
    case 'last_two':
    case 'last_four': {
      const number = value.replace(/\p{Dash}/gu, '-').replace(/^(?:\(\+?86\)|\+?86)-?/, '')
      if (/^1[3-9]\d-?(?:\d{4}|\*{2,6})-?\d{4}$/.test(number)) {
        return visibility === 'last_two' ? '*********' + number.slice(-2) : '*******' + number.slice(-4)
      }
      break
    }
    case 'name_edges':
    case 'masked_name': {
      if (/^\p{Script=Han}[\p{Script=Han}·*]{1,19}$/u.test(value)) {
        const chars = Array.from(value)
        if (visibility === 'name_edges') {
          if (chars.length < 3 || !/^\p{Script=Han}$/u.test(chars.at(-1)!)) break
          return chars[0] + '*'.repeat(chars.length - 2) + chars.at(-1)
        }
        return chars[0] + '*'.repeat(chars.length - 1)
      }
      break
    }
    case 'district':
    case 'city': {
      const city = locality(value, visibility === 'district')
      if (city) return city
      break
    }
    case 'price_band':
    case 'price_range': {
      const amount = /^(?:-?(?:¥|CNY|人民币))?(\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,2})?元?$/i.exec(value)
      if (!amount) break
      const [low, high] = priceBounds(Number(amount[1]!.replaceAll(',', '')), visibility === 'price_band')
      return (value.startsWith('-') ? '减免 ' : '') + '约 ' + low + '–' + high + ' 元'
    }
    case 'month_only':
    case 'date_only': {
      const date = dateOnly(value)
      if (date) return visibility === 'month_only' ? date.slice(0, 7) : date
      break
    }
  }
  throw new Error('INVALID_FIELD_VALUE')
}
