/** 仅供接口联调。文件内容是测试标记，不能用于演示图片编解码或识别效果。 */
import type { Services } from '../src/app/index.ts'
import type { Field, MaskRegion, SourceImage } from '../src/contracts/index.ts'

export const source: SourceImage = {
  file: new File(['source'], 'mock-order.png', { type: 'image/png' }),
  width: 800,
  height: 1200,
}
export const mask: MaskRegion = { id: 'manual-1', x: 40, y: 100, width: 240, height: 36 }
export const address: Field = {
  id: 'address-1', kind: 'address', value: '示例市虚构路1号',
  occurrences: [{ id: 'pos-1', rect: mask }],
}

export const services: Services = {
  recognizer: { async recognize() { return [address] } },
  rules: {
    suggest: ({ fields }) => fields.map(field => ({
      id: 'hide-' + field.id, fieldId: field.id, action: 'hide', reason: '建议隐藏收件地址',
    })),
    resolve: ({ edits }) => edits.mode === 'card'
      ? { mode: 'card', rows: [{ label: '商品', text: '示例鼠标', corrected: false }] }
      : { mode: 'original', extraMasks: [] },
  },
  async renderAndVerify(input) {
    return new File(['mock-' + input.mode], 'processed.png', { type: 'image/png' })
  },
}
