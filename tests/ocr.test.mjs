import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractFields, localRecognizer } from '../src/ocr/index.ts'
import { basicRules, getFieldMasks } from '../src/rules/index.ts'
import { source } from './fixtures.ts'

const size = { width: 800, height: 900 }
function word(text, x = 10, y = 10, width = 80, confidence = 95) {
  return { text, confidence, bbox: { x0: x, y0: y, x1: x + width, y1: y + 20 } }
}
function context(fields, purpose = 'public_post', choices = []) {
  return {
    fields, purpose, edits: { mode: 'original', choices, rejectedSuggestionIds: [], masks: [], cardOrder: [] },
  }
}

test('真实识别入口在取消任务后不再启动 OCR', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(localRecognizer.recognize(source, controller.signal), { name: 'AbortError' })
})

test('拆开的中文标签、全角分隔符和分组号码可映射到原图像素', () => {
  const fields = extractFields([
    [word('收件人：'), word('小林', 160, 10, 40)],
    [word('手机', 10, 60, 40), word('号码', 50, 60, 40),
      word('１３８', 160, 60, 30), word('0000', 200, 60, 40), word('0268', 250, 60, 40)],
    [word('收货地址', 10, 110), word('示例市中山路28号', 160, 110, 190)],
    [word('订单编号:', 10, 160), word('JE202612081036', 160, 160, 180)],
  ], size, { width: 400, height: 450 })
  assert.deepEqual(fields.map(f => f.kind), ['recipient', 'phone', 'address', 'order_id'])
  assert.equal(fields[1].value, '13800000268')
  assert.deepEqual(fields[1].occurrences[0].rect, { x: 78, y: 28, width: 69, height: 14 })
  assert.ok(fields.every(f => !f.id.includes(f.value)))
})

test('同一号码多次出现，采纳前保留原状，采纳后覆盖所有已知位置', () => {
  const fields = extractFields([
    [word('联系人：小陈'), word('电话：', 110), word('+86 139-0000-3742', 220, 10, 210)],
    [word('备用电话', 10, 110), word('13900003742', 220, 110, 120)],
  ], size)
  const phones = fields.filter(f => f.kind === 'phone')
  assert.equal(phones.length, 1)
  assert.equal(phones[0].occurrences.length, 2)
  assert.deepEqual(basicRules.resolve(context(fields)).extraMasks, [])
  const chosen = context(fields, 'public_post', [{ fieldId: phones[0].id, visibility: 'hidden' }])
  assert.equal(basicRules.resolve(chosen).extraMasks.length, 2)
})

test('11 位纯数字订单号跟随标签分类，日期、金额、商品型号不触发号码建议', () => {
  const fields = extractFields([
    [word('订单号：13800000268')],
    [word('下单时间 2026-12-08 10:36:24')],
    [word('总金额 ¥649.00')],
    [word('型号 ZX13900003742C')],
  ], size)
  assert.deepEqual(fields.map(f => f.kind), ['order_id'])
  assert.equal(basicRules.suggest(context(fields, 'public_post'))[0].action, 'hide')
  assert.deepEqual(basicRules.suggest(context(fields, 'customer_support')), [])
})

test('缺损地址、低置信度或异常位置只能提示复核，不输出猜测的框', () => {
  const fields = extractFields([
    [word('收货地址:'), word('示例市中山路28号306=', 120, 10, 200)],
    [word('收件人:', 10, 80), word('小张', 120, 80, 40, 25)],
    [word('13800000268', 780, 140, 180)],
    [word('订单编号：JE202612081036', 130, 200, 0)],
  ], size)
  const suggestions = basicRules.suggest(context(fields))
  assert.equal(suggestions.length, 4)
  assert.ok(suggestions.every(s => s.action === 'review'))
  assert.ok(fields.every(f => f.occurrences[0].rect === null))
  for (const f of fields) {
    const chosen = context(fields, 'public_post', [{ fieldId: f.id, visibility: 'hidden' }])
    assert.throws(() => basicRules.resolve(chosen), /REVIEW_FIELD/)
  }
})

test('边缘外扩裁切到画布内，空白图没有候选', () => {
  assert.deepEqual(extractFields([], size), [])
  const [field] = extractFields([[word('13800000268', 0, 880, 800)]], size)
  assert.deepEqual(field.occurrences[0].rect, { x: 0, y: 877, width: 800, height: 23 })
})

test('同一号码有一处定位不可靠时，禁止只处理其中一处', () => {
  const fields = extractFields([
    [word('13800000268', 50, 80, 160)],
    [word('+86 138-0000-0268', 50, 180, 180, 12)],
  ], size)
  assert.equal(fields.length, 1)
  const [phone] = fields
  assert.ok(phone.occurrences[0].rect)
  assert.equal(phone.occurrences[1].rect, null)
  assert.equal(getFieldMasks(phone), null)
  const [tip] = basicRules.suggest(context(fields))
  assert.equal(tip.action, 'review')
  assert.match(tip.reason, /手动/)
  const chosen = context(fields, 'custom', [{ fieldId: phone.id, visibility: 'hidden' }])
  assert.throws(() => basicRules.resolve(chosen), /REVIEW_FIELD/)
})

test('识别适配器返回空列表或非法矩形时，建议和输出均要求核对', () => {
  const rect = { x: 10, y: 20, width: 100, height: 25 }
  const invalid = [{ x: NaN }, { y: -1 }, { width: Infinity }, { height: 0 }]
  for (const occurrences of [[], ...invalid.map(change => [{ id: 'r', rect: { ...rect, ...change } }])]) {
    const field = { kind: 'phone', id: 'p', value: '13800000268', occurrences }
    const data = context([field], 'public_post', [{ fieldId: 'p', visibility: 'hidden' }])
    assert.equal(getFieldMasks(field), null)
    assert.equal(basicRules.suggest(data)[0].action, 'review')
    assert.throws(() => basicRules.resolve(data), /REVIEW_FIELD/)
  }
})
