import type { Field } from '../contracts/index.ts'
import type { Recognizer } from './index.ts'

// 与内置订单共用布局。只对程序生成的那一个 File 对象返回预设字段。
export const sampleProduct = 'H7 无线降噪耳机'
export const orderRows = [
  { kind: 'recipient', label: '收件人', value: '林晓然', width: 61 },
  { kind: 'phone', label: '手机号码', value: '138 0000 0268', width: 125 },
  { kind: 'address', label: '收货地址', value: '上海市嘉定区 · 示例路 28 号 306 室', width: 282 },
  { kind: 'order_id', label: '订单编号', value: 'JE202612081036', width: 156 },
] as const

export const rowTop = (index: number) => 246 + 47 * index

export function sampleRecognizer(sample: File): Recognizer {
  return {
    async recognize(image, signal): Promise<readonly Field[]> {
      signal.throwIfAborted()
      if (image.file !== sample) throw new Error('NO_LOCAL_OCR')
      const fields: Field[] = orderRows.map(({ kind, value, width }, i) => ({
        id: kind, kind, value,
        occurrences: [{
          id: kind + '-1',
          rect: { x: 316, y: 2 * rowTop(i), width: width * 2, height: 60 },
        }],
      }))
      fields.push(
        { id: 'price', kind: 'price', value: '¥649.00', labels: ['单价'],
          occurrences: [{ id: 'price-1', rect: { x: 306, y: 312, width: 228, height: 76 } }] },
        { id: 'date', kind: 'date', value: '2026-12-08 10:36:24', labels: ['下单时间'],
          occurrences: [{ id: 'date-1', rect: { x: 316, y: 866, width: 365, height: 60 } }] },
        { id: 'product', kind: 'product', value: sampleProduct,
          occurrences: [{ id: 'product-1', rect: { x: 306, y: 178, width: 370, height: 58 } }] },
      )
      return fields
    },
  }
}
