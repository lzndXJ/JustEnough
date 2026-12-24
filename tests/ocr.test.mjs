import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractFields, localRecognizer } from '../src/ocr/index.ts'
import { preferTesseract } from '../src/ocr/local.ts'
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

test('网页整图识别只为低内存桌面浏览器跳过 PaddleOCR', () => {
  for (const [name, device, direct] of [
    ['普通桌面', { userAgent: 'Windows NT', deviceMemory: 8 }, false],
    ['未报告内存', { userAgent: 'Macintosh' }, false],
    ['低内存桌面', { userAgent: 'Macintosh', maxTouchPoints: 0, deviceMemory: 4 }, true],
    ['触屏电脑', { userAgent: 'Windows NT', maxTouchPoints: 10, deviceMemory: 2 }, true],
    ['仅移动标记', { userAgentData: { mobile: true }, deviceMemory: 2 }, false],
    ['Android', { userAgent: 'Linux; Android 14', userAgentData: { mobile: false }, deviceMemory: 4 }, false],
    ['iPhone', { userAgent: 'iPhone', deviceMemory: 2 }, false],
    ['iPad', { userAgent: 'iPad', deviceMemory: 4 }, false],
    ['桌面模式 iPad', { userAgent: 'Macintosh', maxTouchPoints: 5, deviceMemory: 4 }, false],
  ]) {
    assert.equal(preferTesseract('https://example.com', device), direct, name)
  }
})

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
  assert.deepEqual(basicRules.suggest(context(fields, 'public_post')).map(s => s.action), ['hide', 'hide', 'hide'])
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

test('收件人紧邻打码手机，重复号码合并且保留两个位置', () => {
  const fields = extractFields([
    [word('小林', 10, 10, 42), word('86-138****0268', 65, 10, 180)],
    [word('收货信息', 10, 60), word('林**，', 100, 60, 50), word('138', 170, 60, 40),
      word('＊＊＊＊', 210, 60, 60), word('0268', 270, 60, 60)],
  ], size)
  assert.deepEqual(fields.filter(f => f.kind === 'recipient').map(f => f.value), ['小林', '林**'])
  const phones = fields.filter(f => f.kind === 'phone')
  assert.equal(phones.length, 1)
  assert.equal(getFieldMasks(phones[0]).length, 2)
})

test('打码号码前的低置信度姓名只定位，不把误读文字写入信息卡', () => {
  const fields = extractFields([
    [word('收货信息'), word('AB**', 100, 10, 55, 10), word('86-138****0268', 165, 10, 180)],
    [word('客服', 10, 60, 50), word('138****0268', 70, 60, 180)],
  ], size)
  const names = fields.filter(f => f.kind === 'recipient')
  assert.equal(names.length, 1)
  assert.equal(names[0].positionOnly, 'maskedName')
  assert.equal(names[0].value, '')
  assert.equal(getFieldMasks(names[0]).length, 1)
  assert.throws(() => outputFor(fields, { recipient: 'full' }), /INVALID_FIELD_VALUE/)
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
  assert.deepEqual(basicRules.suggest(context(fields)).map(s => s.action), ['hide', 'review', 'hide'])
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

function outputFor(fields, selections, mode = 'card') {
  const choices = Object.entries(selections).map(([kind, visibility]) => {
    const field = fields.find(item => item.kind === kind)
    assert.ok(field, '缺少字段 ' + kind)
    return { fieldId: field.id, visibility }
  })
  const data = context(fields, 'public_post', choices)
  data.edits.mode = mode
  return basicRules.resolve(data)
}

for (const [suffix, selection, extra] of [
  ['支付金额：649元', { price: 'price_range' }, [{ label: '支付金额', text: '约 500–1000 元', corrected: false }]],
  ['合计：649元', { price: 'hidden' }, []],
  ['购买日期：2026-12-08 14:30:25', { date: 'date_only' }, [{ label: '购买日期', text: '2026-12-08', corrected: false }]],
  ['购买时间：2026年12月8日 14:30:25', { date: 'hidden' }, []],
  ['2026/12/08 14:30:25', { date: 'date_only' }, [{ label: '购买日期', text: '2026-12-08', corrected: false }]],
]) {
  test('同一行的商品名称不带出' + suffix, () => {
    const fields = extractFields([[word('商品名称：蓝牙耳机', 10, 10, 180), word(suffix, 210, 10, 300)]], size)
    assert.deepEqual(outputFor(fields, { product: 'full', ...selection }).rows, [
      { label: '商品名称', text: '蓝牙耳机', corrected: false }, ...extra,
    ])
    assert.deepEqual(outputFor(fields, { product: 'hidden' }, 'original').extraMasks, [
      { x: 7, y: 7, width: 186, height: 26 },
    ])
  })
}

test('商品名与无标签金额或时刻粘连时必须先核对', () => {
  for (const suffix of ['649元', '14:30:25']) {
    const fields = extractFields([[word('商品名称：耳机Pro2' + suffix)]], size)
    assert.throws(() => outputFor(fields, { product: 'full' }), /REVIEW_FIELD/)
  }
})

test('促销价与商品同排时单独定位，完整商品行不能带出隐藏或仅按区间展示的金额', () => {
  for (const label of ['到手价', '券后价', '优惠价', '折后价', '活动价']) {
    const fields = extractFields([
      [word('商品名称：蓝牙耳机', 10, 10, 180), word(label + '：649.00', 240, 10, 140)],
      [word('实付金额：649.00', 40, 60, 180)],
    ], size)
    const product = { label: '商品名称', text: '蓝牙耳机', corrected: false }
    assert.deepEqual(outputFor(fields, { product: 'full', price: 'hidden' }).rows, [product], label)
    assert.deepEqual(outputFor(fields, { product: 'full', price: 'price_range' }).rows, [
      product, { label: label + '、实付金额', text: '约 500–1000 元', corrected: false },
    ], label)
    assert.deepEqual(outputFor(fields, { price: 'hidden' }, 'original').extraMasks, [
      { x: 237, y: 7, width: 146, height: 26 }, { x: 37, y: 57, width: 186, height: 26 },
    ], label)
  }
})

test('金额标题含单位时拆出价格，标签、原图位置与卡片展示范围独立', () => {
  for (const [title, label] of [
    ['单价（元）：', '单价'], ['售价(元/件)', '售价'], ['实付（人民币）：', '实付'],
    ['价格（￥）', '价格'], ['付款金额：', '付款金额'], ['金额：', '金额'], ['总价：', '总价'],
    ['现价：', '现价'], ['单价/元：', '单价'], ['单价[元]：', '单价'], ['单价（含税）：', '单价'],
  ]) {
    const fields = extractFields([[
      word('商品名称：无线耳机', 10, 10, 160), word(title, 220), word('６４９．００', 320),
    ]], size)
    assert.deepEqual(fields.map(f => [f.kind, f.value]), [['product', '无线耳机'], ['price', '649.00']])
    assert.deepEqual(fields[1].labels, [label])
    assert.deepEqual(outputFor(fields, { price: 'hidden' }, 'original').extraMasks, [
      { x: 317, y: 7, width: 86, height: 26 },
    ])
    assert.deepEqual(outputFor(fields, { product: 'full', price: 'price_range' }).rows.map(r => r.text),
      ['无线耳机', '约 500–1000 元'])
  }
})

test('金额后接标点和下一列时不漏遮，也不截取格式异常的部分小数', () => {
  const fields = extractFields([[
    word('商品名称：无线耳机'), word('单价（元）：649.00，数量：1', 240, 10, 260),
  ]], size)
  assert.deepEqual(fields.map(f => f.value), ['无线耳机', '649.00'])
  assert.equal(getFieldMasks(fields[1])[0].x, 237)
  assert.deepEqual(extractFields([[word('单价（元）：649.001')]], size), [])
})

test('商品与单价或地址与电话共用词框，卡片拆分文字，原图保守遮挡整个词框', () => {
  const fields = extractFields([
    [word('商品名称：无线耳机单价（元）：649.00', 10, 10, 400)],
    [word('收货地址：测试市示例路88号138.0000.0268', 10, 60, 480)],
  ], size)
  assert.deepEqual(outputFor(fields, { product: 'full', address: 'full' }).rows.map(r => r.text),
    ['无线耳机', '测试市示例路88号'])
  assert.deepEqual(outputFor(fields, { price: 'hidden', phone: 'hidden' }, 'original').extraMasks, [
    { x: 7, y: 7, width: 406, height: 26 }, { x: 7, y: 57, width: 486, height: 26 },
  ])
})

test('促销用词没有后接金额时仍属于商品名', () => {
  const fields = extractFields([[word('商品名称：蓝牙耳机特价版'), word('到手价￥649', 190)]], size)
  assert.deepEqual(outputFor(fields, { product: 'full', price: 'hidden' }).rows, [
    { label: '商品名称', text: '蓝牙耳机特价版', corrected: false },
  ])
})

test('无标签的地址按所在栏遮挡，不包含右侧付款明细或上一行的签收提示', () => {
  const fields = extractFields([
    [word('已签收，感谢您使用示例驿站', 10, 10, 260)],
    [word('⌖', 10, 48, 18), word('北京 北京市海淀区', 38, 48, 148), word('虚构路21号示例驿站', 190, 48, 185),
      word('商品总价', 510, 48, 96), word('￥78.90', 680, 48, 74)],
  ], size)
  assert.deepEqual(fields.map(f => f.kind), ['address', 'price'])
  assert.deepEqual(outputFor(fields, { address: 'hidden' }, 'original').extraMasks, [
    { x: 35, y: 45, width: 343, height: 26 },
  ])
  assert.deepEqual(outputFor(fields, { address: 'city', price: 'full' }).rows, [
    { label: '收货地址', text: '北京市', corrected: false },
    { label: '商品总价', text: '¥78.90', corrected: false },
  ])
})

test('门牌数字置信度低仍可整行遮挡，信息卡全文须先核对，重复命中保留复核标记', () => {
  const line = (y, score) => [...'测试市示例路88号'].map((s, i) => word(s, 10 + i * 20, y, 20, i === 6 ? score : 95))
  for (const lines of [[line(10, 5)], [line(10, 5), line(160, 95)], [line(10, 95), line(160, 5)]]) {
    const fields = extractFields(lines, size)
    assert.equal(fields[0].needsTextReview, true)
    assert.equal(outputFor(fields, { address: 'hidden' }, 'original').extraMasks.length, lines.length)
    assert.throws(() => outputFor(fields, { address: 'full' }), /REVIEW_FIELD/)
    const data = context(fields, 'public_post', [{
      fieldId: fields[0].id, visibility: 'full', correctedValue: '测试市示例路89号',
    }])
    data.edits.mode = 'card'
    assert.deepEqual(basicRules.resolve(data).rows, [{ label: '收货地址', text: '测试市示例路89号', corrected: true }])
  }
})

test('长地址内个别字置信度低可整行遮挡，两端不可靠或不在同一行时需手动定位', () => {
  const parts = ['北京', '市', '海淀', '区', '虚构', '路', '21', '号']
  const line = parts.map((s, i) => word(s, 10 + i * 36, 10, 32, i === 4 ? 10 : 95))
  assert.deepEqual(outputFor(extractFields([line], size), { address: 'hidden' }, 'original').extraMasks,
    [{ x: 7, y: 7, width: 290, height: 26 }])
  for (const changed of [line.with(0, word('北京', 10, 10, 32, 5)), line.with(4, word('虚构', 154, 80, 32, 10))]) {
    assert.throws(() => outputFor(extractFields([changed], size), { address: 'hidden' }, 'original'), /REVIEW_FIELD/)
  }
})

test('付款明细名称来自同一行，重复金额归并时保留名称，优惠保留负号', () => {
  const fields = extractFields([
    [word('¥78.90')], [word('商品总价', 10, 50), word('¥78.90', 330, 50)],
    [word('运费(快递)', 10, 90), word('¥0.00', 330, 90)],
    [word('店铺优惠', 10, 130), word('-', 315, 130, 10), word('¥3.00', 330, 130)],
    [word('合计', 10, 170), word('¥75.90', 330, 170)],
  ], size)
  assert.deepEqual(fields.map(f => f.labels), [['商品总价'], ['运费'], ['店铺优惠'], ['合计']])
  assert.equal(fields[0].occurrences.length, 2)
  const discount = [fields[2]]
  assert.deepEqual(outputFor(discount, { price: 'full' }).rows, [
    { label: '店铺优惠', text: '-¥3.00', corrected: false },
  ])
  assert.equal(outputFor(discount, { price: 'price_range' }).rows[0].text, '减免 约 0–10 元')
})

test('创建和付款同一时刻保留两个名称与位置，发货和成交分开标记', () => {
  const fields = extractFields(['创建时间', '付款时间', '发货时间', '成交时间'].map((name, i) => [
    word(name, 10, 10 + 40 * i), word('2026-03-0' + Math.max(i, 1) + ' 10:15:20', 280, 10 + 40 * i, 190),
  ]), size)
  assert.deepEqual(fields.map(f => f.labels), [['创建时间', '付款时间'], ['发货时间'], ['成交时间']])
  assert.equal(outputFor(fields, { date: 'hidden' }, 'original').extraMasks.length, 2)
  assert.deepEqual(outputFor(fields, { date: 'date_only' }).rows, [
    { label: '创建时间、付款时间', text: '2026-03-01', corrected: false },
  ])
  const forged = { ...fields[0], labels: ['付款时间', '从邻栏夹带的内容', '商品总价'] }
  assert.equal(outputFor([forged], { date: 'date_only' }).rows[0].label, '付款时间')
})

for (const second of [['138-0000-0268'], ['138', '0000', '0268'], ['+86', '138', '0000', '0268']]) {
  test('并排的不同格式及下一行的重复号码全部遮挡：' + second.join(' '), () => {
    const fields = extractFields([
      [word('电话：'), word('13800000268', 100, 10, 120), ...second.map((s, i) => word(s, 250 + i * 60, 10, 50))],
      [word('备用电话：', 10, 60), word('13800000268', 100, 60, 120)],
    ], size)
    assert.deepEqual(fields.map(f => f.value), ['13800000268'])
    assert.equal(fields[0].occurrences.length, 3)
    assert.deepEqual(outputFor(fields, { phone: 'hidden' }, 'original').extraMasks, [
      { x: 97, y: 7, width: 126, height: 26 },
      { x: 247, y: 7, width: 56 + (second.length - 1) * 60, height: 26 },
      { x: 97, y: 57, width: 126, height: 26 },
    ])
  })
}

test('同一词框内无法区分的相邻号码不能只遮挡另一行', () => {
  const fields = extractFields([
    [word('电话：13800000268138-0000-0268')],
    [word('备用电话：13800000268', 10, 60)],
  ], size)
  assert.equal(basicRules.suggest(context(fields))[0].action, 'review')
  assert.throws(() => outputFor(fields, { phone: 'hidden' }, 'original'), /REVIEW_FIELD/)
})

test('不同横线和分组方式混排时，三个号码位置都要遮挡，卡片只交付一次尾号', () => {
  const number = '13800000268'
  const variants = [
    [number], ['138-0000-0268'], ['138', '0000', '0268'], ['(+86)', '138', '0000', '0268'],
    ['86', number], ['138 0000 0268'], ['+86-138-0000-0268'], ['138‑0000‑0268'], ['138–0000–0268'],
  ]
  const tokens = (parts, start) => parts.map((text, i) => word(text, start + i * 50, 10, 45))
  for (const first of variants) {
    for (const second of variants) {
      const fields = extractFields([
        [word('电话：'), ...tokens(first, 100), ...tokens(second, 380)],
        [word('备用电话：', 10, 60), word(number, 100, 60, 120)],
      ], size)
      assert.deepEqual(outputFor(fields, { phone: 'hidden' }, 'original').extraMasks, [
        { x: 97, y: 7, width: 50 * first.length + 1, height: 26 },
        { x: 377, y: 7, width: 50 * second.length + 1, height: 26 },
        { x: 97, y: 57, width: 126, height: 26 },
      ], first.join(' ') + ' / ' + second.join(' '))
      assert.deepEqual(outputFor(fields, { phone: 'last_four' }).rows, [
        { label: '手机号', text: '*******0268', corrected: false },
      ])
    }
  }
})

test('订单号后独立的手机号与下一行同号一起遮挡，单行卡片也只展示订单号', () => {
  const first = [word('订单号：JE202612081036', 10, 10, 200), word('13800000268', 240, 10, 120)]
  const fields = extractFields([first, [word('电话：', 10, 55), word('13800000268', 110, 55, 120)]], size)
  assert.deepEqual(outputFor(fields, { phone: 'hidden' }, 'original').extraMasks, [
    { x: 237, y: 7, width: 126, height: 26 }, { x: 107, y: 52, width: 126, height: 26 },
  ])
  assert.deepEqual(outputFor(extractFields([first], size), { order_id: 'full' }).rows, [
    { label: '订单编号', text: 'JE202612081036', corrected: false },
  ])
})

test('11 位纯数字订单号可以单独授权，也可以与紧随其后的分组电话分开', () => {
  const first = [word('订单号：'), word('13800000268', 100, 10, 120)]
  const orderOnly = extractFields([first], size)
  assert.deepEqual(orderOnly.map(f => f.kind), ['order_id'])
  const both = extractFields([[...first, word('139', 280), word('0000', 370), word('3742', 460)]], size)
  for (const fields of [orderOnly, both]) {
    assert.deepEqual(outputFor(fields, { order_id: 'full' }).rows, [
      { label: '订单编号', text: '13800000268', corrected: false },
    ])
  }
  assert.deepEqual(outputFor(both, { phone: 'hidden' }, 'original').extraMasks, [
    { x: 277, y: 7, width: 266, height: 26 },
  ])
})

test('订单号末尾的 86 不并入下一词框的手机号码', () => {
  const fields = extractFields([[
    word('订单号：JE202612081086', 10, 10, 200), word('138-0000-0268', 240, 10, 140),
  ]], size)
  assert.deepEqual(outputFor(fields, { order_id: 'full', phone: 'last_four' }).rows, [
    { label: '订单编号', text: 'JE202612081086', corrected: false },
    { label: '手机号', text: '*******0268', corrected: false },
  ])
  assert.deepEqual(outputFor(fields, { phone: 'hidden' }, 'original').extraMasks, [
    { x: 237, y: 7, width: 146, height: 26 },
  ])
})

test('订单号与疑似电话号码挤在一个词框时需复核，不能放出整串或漏遮', () => {
  const fields = extractFields([
    [word('订单号：JE20261208103613800000268')],
    [word('电话：13800000268', 10, 55)],
  ], size)
  assert.throws(() => outputFor(fields, { order_id: 'full' }), /REVIEW_FIELD/)
  assert.throws(() => outputFor(fields, { phone: 'hidden' }, 'original'), /REVIEW_FIELD/)
})

test('手机号后的独立英文词框不影响订单号分界、重复遮挡与尾号授权', () => {
  for (const parts of [['13800000268'], ['138', '0000', '0268'], ['+86', '138–0000–0268']]) {
    const first = [
      word('订单号：JE202612081036', 10, 10, 200),
      ...parts.map((s, i) => word(s, 240 + i * 80, 10, 70)),
      word('VIP', 520),
    ]
    const single = extractFields([first], size)
    assert.deepEqual(outputFor(single, { order_id: 'full' }).rows, [
      { label: '订单编号', text: 'JE202612081036', corrected: false },
    ])
    const repeated = extractFields([first, [word('电话：13800000268', 50, 55, 150)]], size)
    assert.deepEqual(outputFor(repeated, { phone: 'hidden' }, 'original').extraMasks, [
      { x: 237, y: 7, width: 80 * parts.length - 4, height: 26 },
      { x: 47, y: 52, width: 156, height: 26 },
    ])
    assert.equal(outputFor(repeated, { phone: 'last_four' }).rows[0].text, '*******0268')
  }
})

test('混在同一词框的订单、手机号和英文后缀需复核，独立型号仍不识别成电话', () => {
  const fields = extractFields([
    [word('订单号：JE20261208103613800000268VIP')],
    [word('电话：13800000268', 10, 55)],
  ], size)
  assert.throws(() => outputFor(fields, { order_id: 'full' }), /REVIEW_FIELD/)
  assert.throws(() => outputFor(fields, { phone: 'hidden' }, 'original'), /REVIEW_FIELD/)
  assert.deepEqual(extractFields([[word('型号：ZX13800000268C')]], size), [])
})

test('地址在各类商品标签前结束，隐藏商品后不把商品文字和位置交给地址行', () => {
  for (const label of ['商品', '商品名称', '商品名', '商品标题', '产品名称', '宝贝名称', '品名']) {
    const fields = extractFields([[
      word('收货地址：北京市海淀区虚构路2号', 10, 10, 250), word(label + '：蓝牙耳机', 300, 10, 160),
    ]], size)
    assert.deepEqual(outputFor(fields, { address: 'full', product: 'hidden' }).rows, [
      { label: '收货地址', text: '北京市海淀区虚构路2号', corrected: false },
    ], label)
    assert.deepEqual(outputFor(fields, { address: 'hidden' }, 'original').extraMasks, [
      { x: 7, y: 7, width: 256, height: 26 },
    ])
  }
})

for (const [line, kind, label, text, price] of [
  ['购买日期：2026-12-08', 'date', '购买日期', '2026-12-08', '12元'],
  ['商品名称：iPhone 16', 'product', '商品名称', 'iPhone 16', '16元'],
]) {
  test('隐藏金额不会误拦同数字的' + text, () => {
    const fields = extractFields([[word(line)], [word('价格：' + price, 10, 55)]], size)
    assert.deepEqual(outputFor(fields, { [kind]: 'full', price: 'hidden' }).rows, [
      { label, text, corrected: false },
    ])
  })
}

test('有无地址标签时都能分离末尾手机号，保留每处遮挡位置和同号联动', () => {
  for (const prefix of ['', '收货地址：']) {
    const fields = extractFields([
      [word(prefix + '杭州市示例路88号，', 10, 10, 210), word('（+86）138·0000·0268', 240, 10, 200)],
      [word('联系电话：１３８．００００．０２６８', 20, 80, 300)],
    ], size)
    assert.deepEqual(fields.map(f => f.value), ['杭州市示例路88号', '13800000268'])
    assert.deepEqual(outputFor(fields, { address: 'full', phone: 'last_four' }).rows.map(r => r.text),
      ['杭州市示例路88号', '*******0268'])
    assert.deepEqual(outputFor(fields, { phone: 'hidden' }, 'original').extraMasks, [
      { x: 237, y: 7, width: 206, height: 26 }, { x: 17, y: 77, width: 306, height: 26 },
    ])
  }
})

test('地址首行末尾有电话时继续遮挡下一行楼栋与房间号', () => {
  for (const [raw, expected] of [
    ['138.0000.0268', '13800000268'], ['138••••0268', '138****0268'], ['电话：0571-88881234', '057188881234'],
  ]) {
    const fields = extractFields([
      [word('收货地址：杭州市示例路88号', 10, 10, 220), word(raw, 260, 10, 205)],
      [word('5栋603室', 10, 45, 110)],
    ], size)
    assert.deepEqual(fields.map(f => f.value), ['杭州市示例路88号5栋603室', expected])
    assert.deepEqual(getFieldMasks(fields[0]).map(r => r.y), [7, 42])
    assert.equal(getFieldMasks(fields[1])[0].x, 257)
    const rows = outputFor(fields, { address: 'full', phone: 'last_four' }).rows
    assert.equal(rows[0].text, '杭州市示例路88号5栋603室')
    assert.equal(rows[1].text, '*******' + expected.slice(-4))
    assert.equal(rows[1].label, expected.startsWith('0') ? '固定电话' : '手机号')
  }
})

test('地址续行与打码手机分别定位，号码夹在地址中间时不能漏遮后面的门牌', () => {
  const fields = extractFields([
    [word('地址：杭州市示例路88号', 10, 10, 200)],
    [word('5栋603室 |', 10, 45, 105), word('138.****.0268', 160, 45, 160)],
  ], size)
  assert.deepEqual(fields.map(f => f.value), ['杭州市示例路88号5栋603室', '138****0268'])
  assert.equal(getFieldMasks(fields[0]).length, 2)
  const mixed = extractFields([[
    word('地址：杭州市示例路88号', 10, 10, 200), word('138.0000.0268', 220, 10, 160), word('4栋306室', 400),
  ]], size)
  assert.ok(getFieldMasks(mixed[0])[0].width >= 470)
  assert.throws(() => outputFor(mixed, { address: 'full' }), /REVIEW_FIELD/)
  assert.equal(outputFor(mixed, { address: 'city' }).rows[0].text, '杭州市')
})

test('地址续行末尾的电话不截断下一行房号，电话后同排的房号不静默漏遮', () => {
  const first = [word('收货地址：杭州市示例路88号', 10, 10, 200)]
  for (const label of ['', '电话：']) {
    const phone = word(label + '138.0000.0268', 230, 45, 190)
    const second = [word('5栋，', 10, 45, 70), phone]
    const fields = extractFields([first, second, [word('603室', 10, 80)]], size)
    assert.deepEqual(fields.map(f => f.value), ['杭州市示例路88号5栋603室', '13800000268'])
    assert.deepEqual(getFieldMasks(fields[0]).map(r => r.y), [7, 42, 77])
    const mixed = extractFields([first, [...second, word('603室', 460, 45)]], size)
    assert.throws(() => outputFor(mixed, { address: 'hidden', phone: 'hidden' }, 'original'), /REVIEW_FIELD/)
  }
})

test('地址续行与电话同排时，分别遮挡首行、楼栋房间号、电话，卡片地址不带出电话', () => {
  const fields = extractFields([
    [word('收货地址：杭州市西湖区示例路28号', 10, 10, 270)],
    [word('4栋306室', 10, 45, 100), word('电话：', 140, 45, 60), word('13800000268', 220, 45, 120)],
  ], size)
  assert.deepEqual(outputFor(fields, { address: 'hidden', phone: 'hidden' }, 'original').extraMasks, [
    { x: 7, y: 7, width: 276, height: 26 }, { x: 7, y: 42, width: 106, height: 26 },
    { x: 217, y: 42, width: 126, height: 26 },
  ])
  assert.deepEqual(outputFor(fields, { address: 'full', phone: 'hidden' }).rows, [
    { label: '收货地址', text: '杭州市西湖区示例路28号4栋306室', corrected: false },
  ])
})

test('续行房间号归属或定位不可靠时不能仅遮挡地址首行', () => {
  for (const second of [
    [word('A-306', 10, 45)],
    [word('A–306', 10, 45)],
    [word('A-', 10, 45), word('306', 100, 45)],
    [word('306', 10, 45)],
    [word('4栋306室电话：13800000268', 10, 45, 300)],
    [word('4栋306室', 10, 45, 100, 25), word('电话：13800000268', 140, 45, 200)],
    [word('A-306', 10, 45), word('电话：13800000268', 140, 45, 200)],
  ]) {
    const fields = extractFields([[word('收货地址：杭州市西湖区示例路28号', 10, 10, 270)], second], size)
    assert.throws(() => outputFor(fields, { address: 'hidden' }, 'original'), /REVIEW_FIELD/)
    assert.throws(() => outputFor(fields, { address: 'full' }), /REVIEW_FIELD/)
  }
})

for (const address of ['小林 北京市海淀区虚构路2号', '星河超市东门1号楼', '浙江省南宁市虚构路2号']) {
  test('城市无法可靠确认时不交付卡片行：' + address, () => {
    const fields = extractFields([[word('收货地址：'), word(address, 120, 10, 280)]], size)
    assert.throws(() => outputFor(fields, { address: 'city' }), /INVALID_FIELD_VALUE|REVIEW_FIELD/)
  })
}
