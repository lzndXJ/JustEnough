import test from 'node:test'
import assert from 'node:assert/strict'
import { readImage } from '../src/app/index.ts'
import { sampleRecognizer } from '../src/ocr/index.ts'
import { basicRules } from '../src/rules/index.ts'
import { source } from './fixtures.ts'

const edits = { mode: 'original', masks: [], choices: [], cardOrder: [], rejectedSuggestionIds: [] }
const demo = { ...source, width: 1000, height: 984 }
const recognizer = sampleRecognizer(demo.file)
const fields = await recognizer.recognize(demo, new AbortController().signal)
const context = { fields, purpose: 'public_post', edits }

test('内置字段绑定到示例文件，同名同类型的外部图片不能复用', async () => {
  const other = new File(['new'], source.file.name, { type: source.file.type })
  await assert.rejects(recognizer.recognize({ ...demo, file: other }, new AbortController().signal), /NO_LOCAL_OCR/)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(recognizer.recognize(demo, controller.signal), { name: 'AbortError' })
  for (const { occurrences } of fields) {
    for (const { rect } of occurrences) {
      assert.ok(rect.x >= 0 && rect.y >= 0)
      assert.ok(rect.x + rect.width <= demo.width && rect.y + rect.height <= demo.height)
    }
  }
})

test('用途影响建议，不采纳时不增加遮挡，拒绝的建议不再出现', () => {
  const ids = data => basicRules.suggest(data).map(item => item.fieldId)
  assert.deepEqual(ids(context), ['recipient', 'phone', 'address', 'order_id', 'price', 'date'])
  assert.deepEqual(ids({ ...context, purpose: 'customer_support' }), ['recipient', 'phone', 'address'])
  assert.deepEqual(ids({ ...context, purpose: 'custom' }), [])
  assert.deepEqual(basicRules.resolve(context).extraMasks, [])
  assert.ok(!ids({ ...context, edits: { ...edits, rejectedSuggestionIds: ['phone'] } }).includes('phone'))
})

test('被隐藏的字段覆盖所有已知位置，缺少坐标时阻止输出', () => {
  const field = fields[0]
  const second = { id: 'second', rect: { x: 20, y: 10, width: 90, height: 40 } }
  const resolve = extra => basicRules.resolve({
    ...context, fields: [{ ...field, occurrences: [...field.occurrences, extra] }],
    edits: { ...edits, choices: [{ fieldId: field.id, visibility: 'hidden' }] },
  })
  assert.deepEqual(resolve(second).extraMasks, [field.occurrences[0].rect, second.rect])
  assert.throws(() => resolve({ id: 'unknown', rect: null }), /REVIEW_FIELD/)
})

test('空卡片和原图中无法实现的粒度均禁止降级导出', () => {
  assert.throws(() => basicRules.resolve({ ...context, edits: { ...edits, mode: 'card' } }), /EMPTY_CARD/)
  const choices = [{ fieldId: 'phone', visibility: 'last_four' }]
  assert.throws(() => basicRules.resolve({ ...context, edits: { ...edits, choices } }), /UNSUPPORTED_VISIBILITY/)
})

test('文件名和 MIME 声明不能代替图片内容检查', async () => {
  await assert.rejects(readImage(new File(['invalid'], 'image.jpg', { type: 'image/jpeg' })), /JPEG/)
})
