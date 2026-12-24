import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../src/app/index.ts'
import {
  applyCardPurpose, basicRules, changeMode, correctField, getPurposeAdvice, resetForPurpose, reviewCardFields,
  setFieldVisibility, visibilityOptions,
} from '../src/rules/index.ts'
import { services, source } from './fixtures.ts'

const order = {
  recipient: '张晓明', phone: '+86 138-0000-0268', address: '浙江省杭州市西湖区虚构路2号',
  order_id: 'JE202612081036', product: '蓝牙耳机', price: '￥649.00', date: '2026-12-08 14:30:25',
}
const fields = Object.entries(order).map(([kind, value], i) => ({
  id: kind, kind, value,
  occurrences: [{ id: kind + '-1', rect: { x: 100, y: 40 * i, width: 200, height: 30 } }],
}))
const select = (fieldId, visibility) => ({ fieldId, visibility })
function context(choices = [], overrides = {}) {
  return {
    fields, purpose: 'public_post',
    edits: { mode: 'card', choices, masks: [], cardOrder: [], rejectedSuggestionIds: [], ...overrides },
  }
}
function rows(data) {
  const result = basicRules.resolve(data)
  assert.equal(result.mode, 'card')
  return result.rows
}
function render(kind, value, visibility) {
  const data = context([select(kind, visibility)])
  data.fields = fields.map(f => f.kind === kind ? { ...f, value } : f)
  return rows(data)[0].text
}

test('原图重算对手选上限补回遮挡，不完整定位仍保护已有坐标，显式保留只影响当前用途', () => {
  const ctx = context()
  const price = fields.find(f => f.id === 'price')
  ctx.edits = setFieldVisibility(ctx, 'price', 'price_band')
  ctx.edits = { ...changeMode(ctx, 'original'), choices: [] }
  for (const purpose of ['recommend', 'customer_support', 'custom']) {
    ctx.purpose = purpose
    assert.equal(basicRules.suggest(ctx).find(s => s.fieldId === 'price')?.action, 'hide')
  }
  ctx.fields = [{ ...price, occurrences: [...price.occurrences, { id: 'missing', rect: null }] }]
  assert.equal(basicRules.suggest(ctx)[0].action, 'review')
  assert.deepEqual(basicRules.resolve(ctx).extraMasks, [price.occurrences[0].rect])
  ctx.fields = [price]
  ctx.edits = setFieldVisibility(ctx, 'price', 'full')
  assert.deepEqual(basicRules.resolve(ctx).extraMasks, [])
  assert.equal(ctx.edits.cardLimits.get('price').visibility, 'price_band')
})

test('手选上限只限制同一来源的推荐，修正、来源替换和新任务不沿用旧选择', () => {
  const data = context()
  data.edits = setFieldVisibility(data, 'price', 'price_band')
  const friend = { ...data, purpose: 'recommend' }
  const amount = ctx => applyCardPurpose(ctx, new Set()).choices.find(c => c.fieldId === 'price')?.visibility
  assert.equal(amount(friend), 'price_band')
  assert.equal(amount({ ...friend, edits: correctField(friend, 'price', '¥128') }), 'hidden')
  assert.equal(amount({ ...friend, fields: fields.map(f => f.kind === 'price' ? { ...f, value: '¥128' } : f) }), undefined)
  assert.equal(amount({ ...context(), purpose: 'recommend' }), 'full')
})

test('用途推荐跳过手动隐藏、手动框、局部识别、未核对、手动修正和缺少位置的字段', () => {
  const data = context([{ ...select('date', 'hidden'), correctedValue: '2026-12-09' }], {
    masks: [{ id: 'manual', x: 100, y: 160, width: 200, height: 30 }],
  })
  data.purpose = 'customer_support'
  const price = fields.find(f => f.kind === 'price')
  data.fields = [...fields,
    { ...price, id: 'region', value: '¥88', sourceMaskId: 'manual' },
    { ...price, id: 'unverified', value: '¥128', needsTextReview: true },
    { ...price, id: 'missing', value: '¥100', occurrences: [{ id: 'none', rect: null }] },
  ]
  const edits = applyCardPurpose(data, new Set(['order_id']))
  assert.deepEqual(edits.choices, [...data.edits.choices, { ...select('price', 'full'), automatic: true }])
  assert.deepEqual(rows({ ...data, edits }).map(row => row.text), [order.price])
})

test('公开晒单不自动勾选夹带手机号或原价的商品名，仍可展示金额区间', () => {
  for (const value of ['虚构商品 13800000268', '虚构商品 ¥649.00']) {
    const data = context([select('phone', 'full')])
    data.fields = fields.map(f => f.kind === 'product' ? { ...f, value } : f)
    const edits = applyCardPurpose(data, new Set())
    assert.deepEqual(edits.choices, [{ ...select('price', 'price_range'), automatic: true }])
    assert.deepEqual(rows({ ...data, edits }).map(row => row.text), ['约 500–1000 元'])
  }
})

test('五种粒度均只返回允许的文本；未授权的商品、订单号及原始证据不进入输出', () => {
  const choices = [
    select('phone', 'last_four'), select('recipient', 'masked_name'), select('price', 'price_range'),
    select('date', 'date_only'), select('address', 'city'), select('order_id', 'hidden'),
  ]
  const data = context(choices, { cardOrder: ['date', 'product', 'price', 'date', 'unknown', 'order_id'] })
  assert.deepEqual(rows(data), [
    { label: '购买日期', text: '2026-12-08', corrected: false },
    { label: '价格', text: '约 500–1000 元', corrected: false },
    { label: '收件人', text: '张**', corrected: false },
    { label: '手机号', text: '*******0268', corrected: false },
    { label: '收货地址', text: '杭州市', corrected: false },
  ])
  assert.throws(() => rows(context([], { cardOrder: ['product'] })), /EMPTY_CARD/)
})

test('人民币区间按量级左闭右开；日期验证闰年，城市排除省和自治区', () => {
  for (const [amount, expected] of [
    ['¥0', '约 0–10 元'], ['499.99元', '约 100–500 元'], ['500', '约 500–1000 元'], ['￥１,０００.００', '约 1000–5000 元'],
  ]) assert.equal(render('price', amount, 'price_range'), expected)
  assert.equal(render('date', '2024年2月29日 10:05', 'date_only'), '2024-02-29')
  assert.equal(render('date', '2026/3/7', 'date_only'), '2026-03-07')
  assert.equal(render('address', '上海市嘉定区虚构路2号', 'city'), '上海市')
  assert.equal(render('address', '广西壮族自治区南宁市青秀区示例路6号', 'city'), '南宁市')
  assert.equal(render('phone', '138****0268', 'last_four'), '*******0268')
  assert.throws(() => render('product', '耳机 138****0268', 'full'), /REVIEW_FIELD/)
  assert.equal(render('phone', '（+86）１３８ ００００ １２３４', 'last_four'), '*******1234')
})

test('无法验证的值、非法粒度、未知或冲突的选择都不能回退到全文', () => {
  for (const args of [
    ['price', 'USD100', 'price_range'], ['price', '1,23元', 'price_range'], ['price', '-1', 'price_range'],
    ['address', '某区示例路18号', 'city'], ['phone', '138****02**', 'last_four'], ['recipient', '张', 'masked_name'],
    ['date', '2025-02-29', 'date_only'], ['date', '2026-01-01 24:30', 'date_only'], ['product', ' ', 'full'],
  ]) assert.throws(() => render(...args), /INVALID_FIELD_VALUE/)
  assert.throws(() => render('price', '12345678901', 'last_four'), /UNSUPPORTED_VISIBILITY/)
  assert.throws(() => rows(context([select('missing', 'full')])), /REVIEW_FIELD/)
  assert.throws(() => rows(context([select('phone', 'hidden'), select('phone', 'full')])), /REVIEW_FIELD/)
  assert.throws(() => rows({ ...context(), fields: [...fields, fields[0]] }), /REVIEW_FIELD/)
})

test('用途区分隐藏、可选与建议保留，切换建议不会自动授权任何卡片行', () => {
  const data = context()
  for (const [purpose, expected] of [
    ['public_post', ['recipient', 'phone', 'address', 'order_id', 'price', 'date']],
    ['recommend', ['recipient', 'phone', 'address', 'order_id', 'date']],
    ['customer_support', ['recipient', 'phone', 'address']],
    ['custom', []],
  ]) {
    const ctx = { ...data, purpose }
    assert.deepEqual(basicRules.suggest(ctx).filter(s => s.action === 'hide').map(s => s.fieldId), expected)
    assert.throws(() => rows(ctx), /EMPTY_CARD/)
  }
  assert.equal(getPurposeAdvice('customer_support', 'order_id'), 'keep')
  assert.equal(getPurposeAdvice('recommend', 'price'), 'keep')
  assert.equal(getPurposeAdvice('public_post', 'price'), 'hide')
  assert.equal(getPurposeAdvice('custom', 'phone'), 'custom')
})

test('修正与恢复原值分别撤销旧授权，保留来源和无关选择，修正值需再次勾选', () => {
  const ctx = context([select('phone', 'full'), select('price', 'price_range')], {
    rejectedSuggestionIds: ['phone', 'address'],
  })
  const before = structuredClone(ctx)
  const next = correctField(ctx, 'phone', ' 13900003742 ')
  assert.deepEqual(ctx, before)
  assert.deepEqual(next.rejectedSuggestionIds, ['address'])
  ctx.edits = next
  assert.deepEqual(rows(ctx).map(r => r.text), ['约 500–1000 元'])
  ctx.edits = setFieldVisibility(ctx, 'phone', 'last_four')
  assert.deepEqual(rows(ctx)[0], { label: '手机号', text: '*******3742', corrected: true })
  ctx.edits = correctField(ctx, 'phone')
  assert.deepEqual(rows(ctx).map(r => r.text), ['约 500–1000 元'])
  ctx.edits = setFieldVisibility(ctx, 'phone', 'last_four')
  assert.deepEqual(rows(ctx)[0], { label: '手机号', text: '*******0268', corrected: false })
  assert.throws(() => correctField(ctx, 'phone', ''), /INVALID_FIELD_VALUE/)
  assert.throws(() => correctField(ctx, 'unknown', '测试'), /REVIEW_FIELD/)
})

test('手动画框只要碰到一个重复位置就禁止卡片还原，边缘相邻不算覆盖', () => {
  const manual = { id: 'mask', x: 20, y: 500, width: 80, height: 30 }
  const ctx = context([select('phone', 'full')], { masks: [manual] })
  const rect = { x: 100, y: 500, width: 200, height: 30 }
  ctx.fields = fields.map(f => f.id === 'phone'
    ? { ...f, occurrences: [...f.occurrences, { id: 'copy', rect }] } : f)
  assert.equal(rows(ctx)[0].text, order.phone)
  ctx.edits.masks = [{ ...manual, width: 81 }]
  assert.throws(() => rows(ctx), /REVIEW_FIELD/)
  ctx.edits = correctField(ctx, 'phone', '13900003742')
  ctx.edits = setFieldVisibility(ctx, 'phone', 'last_four')
  assert.throws(() => rows(ctx), /REVIEW_FIELD/)
})

test('位置未知须复核。无手动框时可单独授权人工修正值，原图禁止猜测遮挡范围', () => {
  const ctx = context([], { mode: 'original' })
  ctx.fields = [{ ...fields[0], occurrences: [{ id: 'bad', rect: null }] }]
  ctx.edits = changeMode(ctx, 'card')
  ctx.edits = setFieldVisibility(ctx, 'recipient', 'full')
  assert.throws(() => rows(ctx), /REVIEW_FIELD/)
  ctx.edits = correctField(ctx, 'recipient', '小林')
  ctx.edits = setFieldVisibility(ctx, 'recipient', 'masked_name')
  assert.equal(rows(ctx)[0].text, '小*')
  ctx.edits = changeMode(ctx, 'original')
  assert.throws(() => basicRules.resolve(ctx), /REVIEW_FIELD/)
})

test('误归到商品名的号码、隐藏姓名或订单号不能通过另一个字段展示', () => {
  for (const value of ['耳机 张晓明', '耳机 138 0000 0268', '耳机 JE-202612081036', '耳机 13900003742']) {
    assert.throws(() => render('product', value, 'full'), /REVIEW_FIELD/)
  }
})

test('手动修正的号码使用不同横线时仍能按尾号展示，其他行不能夹带完整号码', () => {
  const data = context([select('product', 'full')])
  data.edits = correctField(data, 'phone', '+86–139‑0000−3742')
  data.edits = setFieldVisibility(data, 'phone', 'last_four')
  assert.equal(rows(data)[0].text, '*******3742')
  data.fields = fields.map(f => f.kind === 'product' ? { ...f, value: '耳机 139–0000–3742' } : f)
  assert.throws(() => rows(data), /REVIEW_FIELD/)
  assert.throws(() => render('product', '耳机 138‑0000‑0268', 'full'), /REVIEW_FIELD/)
})

test('没有独立价格或电话字段时，识别原文和手动修正都不能绕过卡片复核', () => {
  for (const [kind, value] of [
    ['product', '无线耳机 单 价 （ 元 ） ： 6 4 9 . 0 0'],
    ['product', '无线耳机 售价(元/件)649.00'],
    ['product', '耳机 RMB 649.00'],
    ['product', '耳机 649元'],
    ['address', '杭州市示例路88号138.0000.0268'],
    ['address', '杭州市示例路88号 １３８／＊＊＊＊／０２６８'],
    ['address', '杭州市示例路88号138••••0268'],
    ['address', '杭州市示例路88号 (+86)138·0000·0268'],
    ['address', '杭州市示例路88号 0571-88881234'],
  ]) {
    const data = context([select(kind, 'full')])
    const original = fields.find(f => f.kind === kind)
    data.fields = [{ ...original, value }]
    assert.deepEqual(reviewCardFields(data.fields, data.edits).get(kind), { issue: 'PROTECTED_VALUE' })
    assert.throws(() => rows(data), /REVIEW_FIELD/, value)
    data.fields = [original]
    data.edits = correctField(data, kind, value)
    data.edits = setFieldVisibility(data, kind, 'full')
    assert.throws(() => rows(data), /REVIEW_FIELD/, value)
    if (kind === 'address') {
      data.edits = setFieldVisibility(data, kind, 'city')
      assert.equal(rows(data)[0].text, '杭州市')
    }
  }
})

test('金额须由匹配且有效的价格全文单独授权，型号、尺寸和门牌保持原样', () => {
  const product = '无线耳机 单价（元）：649.00'
  const data = context()
  data.fields = fields.map(f => f.kind === 'product' ? { ...f, value: product } : f)
  for (const visibility of ['hidden', 'price_range', 'price_band', 'full']) {
    data.edits = setFieldVisibility(data, 'price', visibility)
    data.edits = setFieldVisibility(data, 'product', 'full')
    if (visibility === 'full') assert.ok(rows(data).some(row => row.text === product))
    else assert.throws(() => rows(data), /REVIEW_FIELD/)
  }
  data.edits = correctField(data, 'price', '799元')
  data.edits = setFieldVisibility(data, 'price', 'full')
  assert.deepEqual(rows(data).map(row => row.text), ['799元'])
  data.edits = setFieldVisibility(data, 'product', 'full')
  assert.throws(() => rows(data), /REVIEW_FIELD/)
  for (const value of ['无线耳机 Pro6490 特价版', '3.5mm 耳机', 'iPhone 16']) {
    assert.equal(render('product', value, 'full'), value)
  }
  const address = '杭州市示例路88号138栋2楼0268室'
  assert.equal(render('address', address, 'full'), address)
  assert.equal(render('phone', '+86 138.0000.0268', 'last_four'), '*******0268')
  assert.equal(render('phone', '+86 138.0000.0268', 'last_two'), '*********68')
})

test('地址不能夹带隐藏商品的原名或修正名，即使商品字段没有加入卡片', () => {
  const data = context([select('address', 'full')])
  const corrected = correctField(data, 'product', '无线耳机')
  for (const name of ['蓝牙耳机', '无线耳机']) {
    data.fields = fields.map(f => f.kind === 'address' ? { ...f, value: '北京市海淀区虚构路2号商品：' + name } : f)
    if (name === '蓝牙耳机') assert.throws(() => rows(data), /REVIEW_FIELD/)
    assert.throws(() => rows({ ...data, edits: corrected }), /REVIEW_FIELD/)
  }
})

test('金额中夹有空格也要保护原价和修正价，并保留不同的型号数字', () => {
  for (const visibility of ['hidden', 'price_range']) {
    const data = context([select('product', 'full'), { ...select('price', visibility), correctedValue: '1,649.99元' }])
    const withName = value => ({ ...data, fields: fields.map(f => f.kind === 'product' ? { ...f, value } : f) })
    for (const value of [
      '耳机 实付6 49元', '耳机 1,649 . 99 元', '耳机 ￥１，６４９．９ ９', '耳机 1 6 49.99元',
      '耳机 Pro2 1 6 49.99 元', '耳机 Pro2 1,649 . 9 9 元', '耳机 支付金额：649', '耳机 CNY 649',
    ]) {
      assert.throws(() => rows(withName(value)), /REVIEW_FIELD/, value)
    }
    assert.equal(rows(withName('耳机 Pro6490 版'))[0].text, '耳机 Pro6490 版')
  }
})

test('绕过 OCR 直接传入混合文本时，卡片也不能带出未授权的价格和时间', () => {
  for (const [kind, visibility, value] of [
    ['price', 'hidden', '耳机 合计：649元'],
    ['price', 'hidden', '耳机Pro2 649元'],
    ['price', 'price_range', '耳机 ¥649.00'],
    ['date', 'date_only', '耳机 2026-12-08 14:30:25'],
    ['date', 'date_only', '耳机 成交时间：14:30:25'],
    ['date', 'date_only', '耳机 14:30'],
    ['date', 'hidden', '耳机 2026年12月8日'],
  ]) {
    const data = context([select('product', 'full'), select(kind, visibility)])
    data.fields = fields.map(field => field.id === 'product' ? { ...field, value } : field)
    assert.throws(() => rows(data), /REVIEW_FIELD/)
  }
})

test('相似型号和已授权的日期不会被当作受保护的金额或时刻', () => {
  const data = context([select('product', 'full'), select('date', 'date_only'), select('price', 'price_range')])
  const value = '耳机 Pro6490 2026年12月8日'
  data.fields = fields.map(field => field.id === 'product' ? { ...field, value } : field)
  assert.deepEqual(rows(data).map(row => row.text), [value, '约 500–1000 元', '2026-12-08'])
})

test('商品修正文本夹带促销价时，卡片层独立拦截隐藏或区间授权的金额', () => {
  for (const visibility of ['hidden', 'price_range']) {
    const data = context([select('price', visibility)])
    for (const value of ['耳机 到手价：649.00', '耳机 券后价 649', '耳机 折后价: ６４９', '耳机 优 惠 价 649']) {
      data.edits = correctField(data, 'product', value)
      data.edits = setFieldVisibility(data, 'product', 'full')
      assert.throws(() => rows(data), /REVIEW_FIELD/, value)
    }
  }
})

test('隐藏非补零的日期时不能在商品行改用另一种日期格式', () => {
  const data = context([select('product', 'full'), select('date', 'hidden')])
  const values = { product: '耳机 2026年3月7日', date: '2026/3/7 10:05:30' }
  data.fields = fields.map(field => ({ ...field, value: values[field.id] ?? field.value }))
  assert.throws(() => rows(data), /REVIEW_FIELD/)
})

test('原金额和修正金额都不能通过其他行绕过仅显示区间的选择', () => {
  const data = context([{ ...select('price', 'price_range'), correctedValue: '799元' }])
  for (const value of ['耳机 实付649元', '耳机 ¥799.00']) {
    const edited = correctField(data, 'product', value)
    const choices = setFieldVisibility({ ...data, edits: edited }, 'product', 'full')
    assert.throws(() => rows({ ...data, edits: choices }), /REVIEW_FIELD/)
  }
})

test('卡片手选尾号收紧原图全文例外，保留无关决定和手动画框，换用途撤回授权', () => {
  const mask = { id: 'a', x: 5, y: 0, width: 10, height: 10 }
  const ctx = context([select('phone', 'full'), select('price', 'full')], {
    mode: 'original', masks: [mask], rejectedSuggestionIds: ['phone', 'price'],
  })
  assert.deepEqual(visibilityOptions('phone', 'original'), ['hidden', 'full'])
  assert.deepEqual(visibilityOptions('phone', 'card'), ['hidden', 'last_two', 'last_four', 'full'])
  assert.throws(() => setFieldVisibility(ctx, 'phone', 'last_four'), /UNSUPPORTED_VISIBILITY/)
  ctx.edits = changeMode(ctx, 'card')
  assert.deepEqual(ctx.edits.masks, [mask])
  assert.deepEqual(ctx.edits.rejectedSuggestionIds, [])
  assert.throws(() => rows(ctx), /EMPTY_CARD/)
  ctx.edits = setFieldVisibility(ctx, 'phone', 'last_four')
  assert.equal(changeMode(ctx, 'card'), ctx.edits)
  assert.throws(() => rows({ ...ctx, edits: resetForPurpose(ctx.edits) }), /EMPTY_CARD/)
  ctx.edits = changeMode(ctx, 'original')
  assert.deepEqual(ctx.edits.masks, [mask])
  assert.deepEqual(ctx.edits.rejectedSuggestionIds, ['price'])
  assert.deepEqual(basicRules.resolve(ctx).extraMasks, [fields.find(f => f.id === 'phone').occurrences[0].rect])
})

function enterCard(ctx) {
  return applyCardPurpose({ ...ctx, edits: changeMode(ctx, 'card') }, new Set())
}

test('地址全文被拦截后，仅授权收件人不能让门牌号进入渲染器，往返后仍须重新授权地址', async t => {
  const recipient = '林晓然'
  const address = '上海市嘉定区示例路28号306室（林晓然收）'
  const inputs = []
  const session = createSession(source, 'public_post', {
    rules: basicRules,
    recognizer: { recognize: async () => fields.map(f => f.id === 'recipient' ? { ...f, value: recipient } : f) },
    renderAndVerify(input) {
      inputs.push(input)
      return services.renderAndVerify(input)
    },
  })
  t.after(session.close)
  const state = session.editorProps
  async function checkCard(expected) {
    await session.preview()
    assert.deepEqual(inputs.at(-1).rows.map(row => row.text), [...expected, order.product, '约 500–1000 元'])
  }
  await session.recognize()
  session.update(enterCard(state()))
  session.update(correctField(state(), 'address', address))
  session.update(setFieldVisibility(state(), 'address', 'district'))
  await checkCard(['上海市嘉定区'])
  session.update(setFieldVisibility(state(), 'address', 'full'))
  assert.equal(state().edits.choices.find(c => c.fieldId === 'address')?.visibility, 'hidden')
  assert.equal(state().edits.cardLimits.get('address')?.visibility, 'district')
  await assert.rejects(session.preview(), /REVIEW_FIELD/)
  assert.equal(inputs.length, 1)
  session.update(setFieldVisibility(state(), 'recipient', 'full'))
  await checkCard([recipient])
  assert.equal(state().edits.cardLimits.get('address')?.visibility, 'district')
  session.update(changeMode(state(), 'original'))
  session.update(enterCard(state()))
  await checkCard([recipient])
  assert.equal(state().edits.cardLimits.get('address')?.visibility, 'district')
  session.update(setFieldVisibility(state(), 'address', 'full'))
  await checkCard([recipient, address])
  assert.ok(!state().edits.cardLimits.has('address'))

  // 已经授权的地址也会因撤回姓名而失效。两条路径都必须重新授权。
  for (const roundTrip of [false, true]) {
    session.update(setFieldVisibility(state(), 'recipient', 'hidden'))
    const blocked = state().edits.choices.find(c => c.fieldId === 'address')
    assert.equal(blocked.visibility, 'hidden')
    assert.equal(blocked.blockedFull, 'PROTECTED_VALUE')
    await assert.rejects(session.preview(), /REVIEW_FIELD/)
    if (roundTrip) {
      session.update(changeMode(state(), 'original'))
      session.update(enterCard(state()))
    }
    session.update(setFieldVisibility(state(), 'recipient', 'full'))
    await checkCard([recipient])
    session.update(setFieldVisibility(state(), 'address', 'full'))
    await checkCard([recipient, address])
  }
})

test('公开晒单移除重叠框后，被拦截的手机号全文须重新授权，其他有效手选正常恢复', async () => {
  const phone = fields.find(f => f.id === 'phone').occurrences[0].rect
  const mask = { id: 'manual-1', ...phone, width: 40 }
  for (const correction of [undefined, '13900003742']) {
    const updated = Promise.withResolvers()
    const session = createSession(source, 'public_post', {
      rules: basicRules, renderAndVerify: services.renderAndVerify,
      recognizer: { recognize: async () => fields, recognizeRegion: async () => [] },
      onAsyncUpdate: updated.resolve,
    })
    await session.recognize()
    session.update(setFieldVisibility(session.editorProps(), 'phone', 'hidden'))
    session.update({ ...session.editorProps().edits, masks: [mask] })
    await updated.promise
    session.update(enterCard(session.editorProps()))
    session.update(setFieldVisibility(session.editorProps(), 'recipient', 'masked_name'))
    if (correction) session.update(correctField(session.editorProps(), 'phone', correction))
    session.update(setFieldVisibility(session.editorProps(), 'phone', 'full'))
    await assert.rejects(session.preview(), /REVIEW_FIELD/)

    session.update(changeMode(session.editorProps(), 'original'))
    session.update({ ...session.editorProps().edits, masks: [] })
    assert.deepEqual(session.editorProps().edits.choices.find(c => c.fieldId === 'phone'), select('phone', 'hidden'))
    session.update(enterCard(session.editorProps()))
    const resumed = session.editorProps()
    assert.deepEqual(rows(resumed).map(row => row.text), ['张**', order.product, '约 500–1000 元'])
    assert.equal(resumed.edits.choices.find(c => c.fieldId === 'phone')?.correctedValue, correction)
    session.update(setFieldVisibility(resumed, 'phone', 'full'))
    assert.deepEqual(rows(session.editorProps()).find(row => row.label === '手机号'), {
      label: '手机号', text: correction ?? order.phone, corrected: !!correction,
    })
    await session.preview()
    session.close()
  }
})

test('手选价格区间被拦截后，同用途的自动推荐不能重新勾选，解除冲突后可再次手选', () => {
  const price = fields.find(f => f.id === 'price')
  const mask = { id: 'manual-1', ...price.occurrences[0].rect, width: 40 }
  const ctx = context([], { mode: 'original', masks: [mask] })
  ctx.edits = enterCard(ctx)
  ctx.edits = setFieldVisibility(ctx, 'price', 'price_band')
  assert.throws(() => rows(ctx), /REVIEW_FIELD/)
  ctx.edits = { ...changeMode(ctx, 'original'), masks: [] }
  assert.deepEqual(basicRules.resolve(ctx).extraMasks, [price.occurrences[0].rect])
  ctx.edits = enterCard(ctx)
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(rows(ctx).map(row => row.text), [order.product])
    ctx.edits = changeMode(ctx, 'original')
    ctx.edits = enterCard(ctx)
  }
  ctx.edits = setFieldVisibility(ctx, 'price', 'price_band')
  assert.deepEqual(rows(ctx).map(row => row.text), [order.product, '约 600–700 元'])
})

for (const path of ['原图', '信息卡', '冲突尚未解除的卡片']) {
  for (const limited of [false, true]) {
    test(`单价全文被拦截后在${path}换用途，${limited ? '保留手选精细区间且' : ''}不自动展示单价`, async t => {
      const price = fields.find(f => f.id === 'price')
      const mask = { id: 'manual-1', ...price.occurrences[0].rect, width: 40 }
      const session = createSession(source, 'public_post', {
        rules: basicRules, renderAndVerify: services.renderAndVerify, recognizer: { recognize: async () => fields },
      })
      t.after(session.close)
      const state = session.editorProps
      function recommend() {
        session.changePurpose('recommend')
        if (state().edits.mode === 'card') session.update(applyCardPurpose(state(), new Set()))
      }
      await session.recognize()
      if (limited) {
        session.update(enterCard(state()))
        session.update(setFieldVisibility(state(), 'price', 'price_band'))
        session.update(changeMode(state(), 'original'))
      }
      session.update({ ...state().edits, masks: [mask] })
      session.update(enterCard(state()))
      session.update(setFieldVisibility(state(), 'price', 'full'))
      assert.throws(() => rows(state()), /REVIEW_FIELD/)
      if (limited) assert.equal(state().edits.cardLimits?.get('price')?.visibility, 'price_band')

      if (path === '冲突尚未解除的卡片') recommend()
      session.update(changeMode(state(), 'original'))
      session.update({ ...state().edits, masks: [] })
      if (path === '原图') recommend()
      session.update(enterCard(state()))
      if (path === '信息卡') recommend()
      assert.deepEqual(rows(state()).map(row => row.text), [order.product])
      if (limited) assert.equal(state().edits.cardLimits?.get('price')?.visibility, 'price_band')

      session.update(setFieldVisibility(state(), 'price', 'full'))
      assert.deepEqual(rows(state()).map(row => row.text), [order.product, order.price])
      assert.ok(!state().edits.cardLimits?.has('price'))
    })
  }
}

test('整图重试清空原图草稿后，在冲突卡片切换用途也不能恢复被拦截的单价', async t => {
  const price = fields.find(f => f.id === 'price')
  const session = createSession(source, 'public_post', {
    rules: basicRules, renderAndVerify: services.renderAndVerify, recognizer: { recognize: async () => fields },
  })
  t.after(session.close)
  const state = session.editorProps
  await session.recognize()
  const mask = { id: 'manual-1', ...price.occurrences[0].rect, width: 40 }
  session.update({ ...state().edits, masks: [mask] })
  session.update(enterCard(state()))
  await session.recognize()
  session.update(setFieldVisibility(state(), 'price', 'full'))
  assert.throws(() => rows(state()), /REVIEW_FIELD/)
  session.changePurpose('recommend')
  session.update(applyCardPurpose(state(), new Set()))
  session.update(changeMode(state(), 'original'))
  session.update({ ...state().edits, masks: [] })
  session.update(enterCard(state()))
  assert.deepEqual(rows(state()).map(row => row.text), [order.product])
})

test('自动遮价允许推荐区间，原图新作出的手动隐藏优先于卡片旧许可', () => {
  const ctx = context([{ ...select('price', 'hidden'), automatic: true }], { mode: 'original' })
  ctx.edits = enterCard(ctx)
  assert.deepEqual(rows(ctx).map(r => r.text), [order.product, '约 500–1000 元'])
  ctx.edits = setFieldVisibility(ctx, 'price', 'full')
  ctx.edits = changeMode(ctx, 'original')
  assert.deepEqual(basicRules.resolve(ctx).extraMasks, [fields.find(f => f.id === 'price').occurrences[0].rect])
  assert.deepEqual(rows({ ...ctx, edits: enterCard(ctx) }).map(r => r.text), [order.product, order.price])
  ctx.edits = setFieldVisibility(ctx, 'price', 'full')
  ctx.edits = setFieldVisibility(ctx, 'price', 'hidden')
  ctx.edits = enterCard(ctx)
  assert.deepEqual(rows(ctx).map(r => r.text), [order.product])
})

test('卡片修正的商品行与自动推荐的价格联合复核，原图新增遮价后禁止夹带原价', () => {
  const ctx = { ...context([], { mode: 'original' }), purpose: 'recommend' }
  const corrected = '蓝牙耳机 单价 649元'
  ctx.edits = enterCard(ctx)
  ctx.edits = correctField(ctx, 'product', corrected)
  ctx.edits = setFieldVisibility(ctx, 'product', 'full')
  const before = rows(ctx)
  assert.deepEqual(before.map(r => r.text), [corrected, order.price])
  ctx.edits = changeMode(ctx, 'original')
  assert.deepEqual(rows({ ...ctx, edits: enterCard(ctx) }), before)
  ctx.edits = setFieldVisibility(ctx, 'price', 'hidden')
  ctx.edits = enterCard(ctx)
  assert.throws(() => rows(ctx), /EMPTY_CARD/)
  assert.equal(ctx.edits.choices.find(c => c.fieldId === 'product').correctedValue, corrected)
})

test('原图保留精确金额后仅查看卡片不重设遮挡，再次手选同一档位覆盖较早的保留决定', () => {
  const ctx = { ...context([], { mode: 'original' }), purpose: 'recommend' }
  ctx.edits = enterCard(ctx)
  ctx.edits = setFieldVisibility(ctx, 'price', 'price_band')
  ctx.edits = changeMode(ctx, 'original')
  const priceRect = fields.find(f => f.id === 'price').occurrences[0].rect
  assert.deepEqual(basicRules.resolve(ctx).extraMasks, [priceRect])
  ctx.edits = setFieldVisibility(ctx, 'price', 'full')
  ctx.edits = enterCard(ctx)
  assert.deepEqual(rows(ctx).map(r => r.text), [order.product, '约 600–700 元'])
  ctx.edits = changeMode(ctx, 'original')
  assert.deepEqual(basicRules.resolve(ctx).extraMasks, [])
  ctx.edits = enterCard(ctx)
  ctx.edits = setFieldVisibility(ctx, 'price', 'price_band')
  ctx.edits = changeMode(ctx, 'original')
  assert.deepEqual(basicRules.resolve(ctx).extraMasks, [priceRect])
})

test('修正与明确授权只恢复到同一来源的卡片，原图始终使用原位置，换用途不恢复旧许可', () => {
  const ctx = context([select('phone', 'hidden')], { mode: 'original' })
  ctx.edits = enterCard(ctx)
  ctx.edits = setFieldVisibility(ctx, 'phone', 'full')
  ctx.edits = correctField(ctx, 'phone', '13900003742')
  assert.ok(!rows(ctx).some(r => r.label === '手机号'))
  ctx.edits = setFieldVisibility(ctx, 'phone', 'last_four')
  ctx.edits = changeMode(ctx, 'original')
  const phone = fields.find(f => f.id === 'phone')
  assert.deepEqual(basicRules.resolve(ctx).extraMasks, [phone.occurrences[0].rect])
  assert.equal(phone.value, order.phone)
  const changed = { ...ctx, fields: fields.map(f => f === phone ? { ...f, value: '13800003579' } : f) }
  changed.edits = enterCard(changed)
  assert.ok(!rows(changed).some(r => r.label === '手机号'))
  assert.equal(changed.edits.choices.find(c => c.fieldId === 'phone')?.correctedValue, undefined)
  ctx.edits = enterCard(ctx)
  assert.deepEqual(rows(ctx)[0], { label: '手机号', text: '*******3742', corrected: true })
  ctx.purpose = 'customer_support'
  ctx.edits = applyCardPurpose({ ...ctx, edits: resetForPurpose(ctx.edits) }, new Set())
  assert.ok(!rows(ctx).some(r => r.label === '手机号'))
  ctx.edits = changeMode(ctx, 'original')
  ctx.edits = enterCard(ctx)
  assert.ok(!rows(ctx).some(r => r.label === '手机号'))
  assert.equal(ctx.edits.choices.find(c => c.fieldId === 'phone').correctedValue, '13900003742')
})

test('接入现有会话后仅向渲染器交付授权文本，修正或换用途立即作废预览', async () => {
  const received = []
  const session = createSession(source, 'public_post', {
    rules: basicRules, recognizer: { async recognize() { return fields } },
    async renderAndVerify(input) {
      received.push(input)
      return new File(['mock'], 'card.png', { type: 'image/png' })
    },
  })
  try {
    await session.recognize()
    session.update(changeMode(session.editorProps(), 'card'))
    session.update(setFieldVisibility(session.editorProps(), 'product', 'full'))
    session.update(setFieldVisibility(session.editorProps(), 'phone', 'last_four'))
    const first = await session.preview()
    assert.deepEqual(received[0], { mode: 'card', rows: [
      { label: '手机号', text: '*******0268', corrected: false },
      { label: '商品名称', text: '蓝牙耳机', corrected: false },
    ] })
    session.update(correctField(session.editorProps(), 'phone', '13900003742'))
    assert.throws(() => session.confirm(first), /STALE_PREVIEW/)
    const second = await session.preview()
    assert.equal(received[1].rows.length, 1)
    session.changePurpose('customer_support')
    assert.throws(() => session.confirm(second), /STALE_PREVIEW/)
    await assert.rejects(session.preview(), /EMPTY_CARD/)
    assert.equal(received.length, 2)
  } finally {
    session.close()
  }
})

test('分档只输出授权的区县、金额范围、尾号和年月', () => {
  assert.equal(render('address', '上海 上海市嘉定区 安亭镇示例路18号', 'district'), '上海市嘉定区')
  assert.equal(render('address', '浙江省杭州市西湖区示例路2号', 'district'), '杭州市西湖区')
  for (const raw of ['上海市西湖区示例路', '上海市安亭镇', '某市某区', '张三上海市嘉定区']) {
    assert.throws(() => render('address', raw, 'district'), /INVALID_FIELD_VALUE/)
  }
  for (const [raw, expected] of [
    ['3.20元', '约 3–5 元'], ['¥649.00', '约 600–700 元'], ['700', '约 700–800 元'],
    ['-¥3', '减免 约 3–5 元'], ['0', '约 0–1 元'], ['4.99', '约 3–5 元'], ['5', '约 5–10 元'],
  ]) assert.equal(render('price', raw, 'price_band'), expected)
  assert.equal(render('phone', '138****0268', 'last_two'), '*********68')
  assert.equal(render('order_id', 'JE202612081036', 'order_four'), '****1036')
  assert.equal(render('order_id', 'JE202612081036', 'order_two'), '****36')
  assert.throws(() => render('order_id', '1234', 'order_four'), /INVALID_FIELD_VALUE/)
  assert.equal(render('recipient', '张晓明', 'name_edges'), '张*明')
  assert.throws(() => render('recipient', '张明', 'name_edges'), /INVALID_FIELD_VALUE/)
  assert.equal(render('date', '2026/3/7 12:30', 'month_only'), '2026-03')
  const data = context([select('address', 'district')])
  data.fields = fields.map(f => f.kind === 'address' ? { ...f, needsTextReview: true } : f)
  assert.throws(() => rows(data), /REVIEW_FIELD/)
})
