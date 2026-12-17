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
  assert.deepEqual(fields.map(f => f.kind), ['order_id', 'date', 'price'])
  assert.equal(fields[1].value, '2026-12-08 10:36:24')
  assert.equal(fields[2].value, '¥649.00')
  assert.deepEqual(basicRules.suggest(context(fields, 'public_post')).map(s => s.action), ['hide', 'review', 'review'])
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

test('商品、金额、日期拆成多个词时分别定位，同一行的商品不会吞掉金额', () => {
  const fields = extractFields([
    [word('商品名称：'), word('蓝牙耳机', 110), word('单价', 230, 10, 50), word('￥', 290, 10, 15), word('1,299.00', 305)],
    [word('下单时间：', 10, 55), word('2026年3月2日', 110, 55, 150), word('08:45', 280, 55)],
    [word('型号：A2026-12-08X', 10, 105)],
    [word('订单编号：2026-12-08', 10, 155)],
  ], size)
  assert.deepEqual(fields.map(f => [f.kind, f.value]), [
    ['product', '蓝牙耳机'], ['price', '¥1,299.00'], ['date', '2026年3月2日 08:45'], ['order_id', '2026-12-08'],
  ])
  const [product, price] = fields.map(f => getFieldMasks(f)[0])
  assert.ok(product.x + product.width < price.x)
  assert.ok(price.x < 290 && price.x + price.width > 385)
})

test('地址可跨三行，保留各行矩形，后续订单和相距很远的行均不拼入', () => {
  const fields = extractFields([
    [word('收货地址：'), word('上海市嘉定区', 130, 10, 140)],
    [word('虚构路28号', 130, 45, 120)],
    [word('4栋306室', 130, 80, 90)],
    [word('8号楼', 130, 510, 70)],
    [word('订单号：AB123456', 130, 550)],
  ], size)
  assert.deepEqual(fields.map(f => f.value), ['上海市嘉定区虚构路28号4栋306室', 'AB123456'])
  const rects = getFieldMasks(fields[0])
  assert.deepEqual(rects.map(r => r.y), [7, 42, 77])
  const chosen = context(fields, 'public_post', [{ fieldId: fields[0].id, visibility: 'hidden' }])
  assert.deepEqual(basicRules.resolve(chosen).extraMasks, rects)
})

test('地址标签单独成行，任一续行模糊使整组需要核对，下一商品不拼入地址', () => {
  const fields = extractFields([
    [word('配送地址：')],
    [word('浙江省杭州市', 10, 45)],
    [word('虚构街32号', 10, 80, 100, 20)],
    [word('商品名称：路由器', 10, 115)],
  ], size)
  assert.deepEqual(fields.map(f => f.value), ['浙江省杭州市虚构街32号', '路由器'])
  assert.ok(fields[0].occurrences[0].rect)
  assert.equal(fields[0].occurrences[1].rect, null)
  assert.equal(getFieldMasks(fields[0]), null)
  assert.equal(basicRules.suggest(context(fields))[0].action, 'review')
})

test('不同国家码写法的同一号码合并，模糊字符保留待修正，不猜成相同号码', () => {
  const fields = extractFields([
    [word('（+86）138-0000-0268')],
    [word('手机号码：１３８０００００２６８', 10, 60)],
    [word('联系电话：138O0000268', 10, 110)],
    [word('手机号：138****0268', 10, 160)],
  ], size)
  assert.deepEqual(fields.map(f => f.value), ['13800000268', '138O0000268', '138****0268'])
  assert.equal(getFieldMasks(fields[0]).length, 2)
  assert.deepEqual(basicRules.suggest(context(fields)).map(s => s.action), ['hide', 'review', 'review'])
})

test('模糊商品即使用途建议保留也要核对，空地址标签不产生伪字段', () => {
  const fields = extractFields([
    [word('收货地址：')],
    [word('商品名称：'), word('蓝牙音箱', 130, 40, 100, 22)],
  ], size)
  assert.deepEqual(fields.map(f => f.kind), ['product'])
  assert.equal(basicRules.suggest(context(fields, 'customer_support'))[0].action, 'review')
})

test('同一行并排的两个完整号码有独立坐标，英文商品名保留词间空格', () => {
  const fields = extractFields([
    [word('13800000268', 10, 10, 140), word('13800000268', 210, 10, 140)],
    [word('商品名称：', 10, 60), word('Sound Pro', 105, 60), word('Max', 220, 60), word('商品价格：599元', 300, 60)],
  ], size)
  assert.deepEqual(fields.map(f => f.value), ['13800000268', 'Sound Pro Max', '599元'])
  assert.deepEqual(getFieldMasks(fields[0]).map(r => r.x), [7, 207])
})

test('重新识别后同一行换了号码，不能沿用上一次的完整展示许可', () => {
  const first = extractFields([[word('13800000268')]], size)
  const data = context(first, 'public_post', [{ fieldId: first[0].id, visibility: 'full' }])
  data.edits.mode = 'card'
  assert.equal(basicRules.resolve(data).rows[0].text, first[0].value)
  data.fields = extractFields([[word('13900003742')]], size)
  assert.notEqual(data.fields[0].id, first[0].id)
  assert.throws(() => basicRules.resolve(data), /REVIEW_FIELD/)
})
