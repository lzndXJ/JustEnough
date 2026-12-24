import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../src/app/index.ts'
import { basicRules, setFieldVisibility } from '../src/rules/index.ts'
import {
  buildCardLayoutItems,
  formatCardDisplayText,
  moveCardField,
  normalizeCardOrder,
  orderedFieldsForCard,
  reorderCardField,
  resetCardOrder,
  setEditorMode,
} from '../src/editor/card.ts'
import { services, source } from './fixtures.ts'

const sampleFields = [
  { id: 'recipient', kind: 'recipient', value: '林晓然', occurrences: [{ id: 'r1', rect: { x: 10, y: 10, width: 50, height: 20 } }] },
  { id: 'phone', kind: 'phone', value: '138 0000 0268', occurrences: [{ id: 'p1', rect: { x: 10, y: 40, width: 90, height: 20 } }] },
  { id: 'address', kind: 'address', value: '上海市 · 示例路 28 号 306 室', occurrences: [{ id: 'a1', rect: { x: 10, y: 70, width: 120, height: 20 } }] },
  { id: 'order_id', kind: 'order_id', value: 'JE202612081036', occurrences: [{ id: 'o1', rect: { x: 10, y: 100, width: 100, height: 20 } }] },
]

const baseEdits = {
  mode: 'original',
  masks: [{ id: 'manual-1', x: 200, y: 200, width: 80, height: 40 }],
  choices: [
    { fieldId: 'phone', visibility: 'hidden', correctedValue: '139 0000 1234' },
    { fieldId: 'order_id', visibility: 'full' },
  ],
  cardOrder: [],
  rejectedSuggestionIds: ['recipient'],
}

test('原图保留与卡片全文许可各自生效，往返保留手动框、修正值和当前用途决定', () => {
  const cardMode = setEditorMode({ fields: sampleFields, edits: baseEdits }, 'card')
  assert.equal(cardMode.mode, 'card')
  assert.deepEqual(cardMode.masks, baseEdits.masks)
  assert.deepEqual(cardMode.rejectedSuggestionIds, [])
  // 原图的 full 许可不得带入信息卡，修正值仍保留
  assert.deepEqual(cardMode.choices, [baseEdits.choices[0]])
  assert.throws(() => resolve(sampleFields, cardMode), /EMPTY_CARD/)
  assert.equal(setEditorMode({ fields: sampleFields, edits: cardMode }, 'card'), cardMode)

  const cardAuthorized = setFieldVisibility({ fields: sampleFields, edits: cardMode }, 'phone', 'full')
  const expected = [{ label: '手机号', text: '139 0000 1234', corrected: true }]
  assert.deepEqual(resolve(sampleFields, cardAuthorized), expected)
  const backToOriginal = setEditorMode({ fields: sampleFields, edits: cardAuthorized }, 'original')
  assert.equal(backToOriginal.mode, 'original')
  assert.deepEqual(backToOriginal.masks, baseEdits.masks)
  assert.deepEqual(backToOriginal.choices, baseEdits.choices)
  assert.deepEqual(backToOriginal.rejectedSuggestionIds, baseEdits.rejectedSuggestionIds)
  const original = { fields: sampleFields, edits: backToOriginal }
  assert.deepEqual(basicRules.resolve(original).extraMasks, [sampleFields[1].occurrences[0].rect])
  assert.deepEqual(resolve(sampleFields, setEditorMode(original, 'card')), expected)
  // 原图像素虽然没有变化，再次主动选择遮挡仍应撤回较早的卡片授权。
  const hidden = setFieldVisibility(original, 'phone', 'hidden')
  const cardAfterHide = setEditorMode({ ...original, edits: hidden }, 'card')
  assert.throws(() => resolve(sampleFields, cardAfterHide), /EMPTY_CARD/)
  assert.equal(cardAfterHide.choices[0].correctedValue, '139 0000 1234')
})

test('卡片编辑中替换同 ID 号码，返回原图不能把旧许可和修正绑定到新号码', () => {
  const initial = { fields: sampleFields, edits: baseEdits, purpose: 'custom' }
  const card = setEditorMode(initial, 'card')
  const authorized = setFieldVisibility({ ...initial, edits: card }, 'phone', 'full')
  const fields = sampleFields.map(f => f.id === 'phone' ? { ...f, value: '138 0000 0731' } : f)
  const original = setEditorMode({ ...initial, fields, edits: authorized }, 'original')
  assert.ok(!original.cardDraft.entries.has('phone'))
  const back = setEditorMode({ ...initial, fields, edits: original }, 'card')
  assert.throws(() => resolve(fields, back), /EMPTY_CARD/)
  assert.equal(back.choices.find(c => c.fieldId === 'phone')?.correctedValue, undefined)
})

test('恢复照片时重新核对识别状态、最新字段和手动框，不能沿用失效的选区', () => {
  const context = { fields: sampleFields, image: source, recognition: 'ready', edits: baseEdits }
  const cardPhoto = { x: 300, y: 300, width: 100, height: 100 }
  const edited = { ...setEditorMode(context, 'card'), cardPhoto }
  const original = setEditorMode({ ...context, edits: edited }, 'original')
  const resume = overrides => setEditorMode({ ...context, edits: original, ...overrides }, 'card')
  assert.equal(original.cardPhoto, undefined)
  assert.deepEqual(resume({}).cardPhoto, cardPhoto)
  for (const recognition of ['loading', 'unavailable']) assert.equal(resume({ recognition }).cardPhoto, undefined)
  const field = { ...sampleFields[0], occurrences: [{ id: 'new', rect: cardPhoto }] }
  assert.equal(resume({ fields: [field, ...sampleFields.slice(1)] }).cardPhoto, undefined)
  const overlap = { id: 'manual-2', ...cardPhoto }
  assert.equal(resume({ edits: { ...original, masks: [...original.masks, overlap] } }).cardPhoto, undefined)
})

test('卡片字段顺序归一化自动过滤过期 ID、去重并追加新识别字段', () => {
  const normalized = normalizeCardOrder(sampleFields, ['order_id', 'expired_id', 'phone', 'order_id'])
  assert.deepEqual(normalized, ['order_id', 'phone', 'recipient', 'address'])

  const ordered = orderedFieldsForCard(sampleFields, ['address'])
  assert.deepEqual(ordered.map(f => f.id), ['address', 'recipient', 'phone', 'order_id'])
})

test('上下移动、拖拽重排与恢复默认排序保持不可变性且处理首尾边界', () => {
  assert.equal(moveCardField(sampleFields, baseEdits, 'recipient', 'up'), baseEdits)
  assert.equal(moveCardField(sampleFields, baseEdits, 'order_id', 'down'), baseEdits)

  const movedDown = moveCardField(sampleFields, baseEdits, 'recipient', 'down')
  assert.deepEqual(movedDown.cardOrder, ['phone', 'recipient', 'address', 'order_id'])
  assert.deepEqual(baseEdits.cardOrder, [])

  const dragged = reorderCardField(sampleFields, movedDown, 'order_id', 'phone')
  assert.deepEqual(dragged.cardOrder, ['order_id', 'phone', 'recipient', 'address'])

  const reset = resetCardOrder(dragged)
  assert.deepEqual(reset.cardOrder, [])
  assert.equal(resetCardOrder(reset), reset)
})

test('未明确选择或忽略建议都不算授权（空卡片为 0 项），部分脱敏按脱敏后文本展示，接入会话使旧预览失效', async () => {
  // 1. 未明确授权任何字段（即使忽略了所有建议或处于自定义用途），展示项数必须为 0
  const emptyEdits = {
    mode: 'card',
    masks: [],
    choices: [],
    cardOrder: [],
    rejectedSuggestionIds: ['recipient', 'phone', 'address', 'order_id'],
  }
  const emptyItems = buildCardLayoutItems(sampleFields, emptyEdits)
  assert.equal(emptyItems.filter(i => i.included).length, 0)

  // 2. 选择部分脱敏时展示脱敏文本（手机号仅留后四位、姓名脱敏、仅留城市、价格区间、仅留日期）
  assert.equal(formatCardDisplayText('phone', '138 0000 0268', 'last_four'), '*******0268')
  assert.equal(formatCardDisplayText('recipient', '林晓然', 'masked_name'), '林**')
  assert.equal(formatCardDisplayText('address', '上海市 · 示例路 28 号 306 室', 'city'), '上海市')
  assert.equal(formatCardDisplayText('price', '¥649.00', 'price_range'), '约 500–1000 元')
  assert.equal(formatCardDisplayText('date', '2026-12-08 10:36:24', 'date_only'), '2026-12-08')
  assert.equal(formatCardDisplayText('phone', '非手机号', 'last_four'), undefined)

  const partialEdits = {
    ...emptyEdits,
    choices: [
      { fieldId: 'phone', visibility: 'last_four' },
      { fieldId: 'recipient', visibility: 'masked_name' },
    ],
  }
  const partialItems = buildCardLayoutItems(sampleFields, partialEdits)
  const byId = new Map(partialItems.map(item => [item.field.id, item]))
  assert.equal(partialItems.filter(i => i.included).length, 2)
  assert.equal(byId.get('phone').text, '*******0268')
  assert.equal(byId.get('recipient').text, '林**')
  assert.equal(byId.get('order_id').included, false)

  // 3. 接入真实 createSession：切换模式与调整 cardOrder 都会使旧预览失效
  const session = createSession(source, 'public_post', services)
  const preview1 = await session.preview()
  session.update(setEditorMode({ fields: sampleFields, edits: session.editorProps().edits }, 'card'))
  assert.throws(() => session.confirm(preview1), /STALE_PREVIEW/)

  const preview2 = await session.preview()
  session.update(moveCardField(sampleFields, session.editorProps().edits, 'phone', 'up'))
  assert.throws(() => session.confirm(preview2), /STALE_PREVIEW/)
})

const card = { mode: 'card', choices: [], masks: [], cardOrder: [], rejectedSuggestionIds: [] }
const full = fieldId => ({ fieldId, visibility: 'full' })
const resolve = (fields, edits) => basicRules.resolve({ fields, edits, purpose: 'custom' }).rows

test('编辑器与规则使用同一份城市、金额及号码脱敏结果，无法核实的城市不含原文', () => {
  for (const [kind, value, visibility, expected] of [
    ['address', '广西壮族自治区南宁市示例路', 'city', '南宁市'],
    ['price', '￥１，０００．００', 'price_range', '约 1000–5000 元'],
    ['phone', '+86–138‑0000−0268', 'last_four', '*******0268'],
    ['address', '小明上海市示例路', 'city', undefined],
    ['address', '浙江省南京市示例路', 'city', undefined],
  ]) {
    const fields = [{ ...sampleFields[0], id: kind, kind, value }]
    const edits = { ...card, choices: [{ fieldId: kind, visibility }] }
    const [item] = buildCardLayoutItems(fields, edits)
    assert.equal(formatCardDisplayText(kind, value, visibility), expected)
    if (expected) {
      assert.equal(item.text, expected)
      assert.equal(item.text, resolve(fields, edits)[0].text)
    } else {
      assert.equal(item.included, false)
      assert.equal(item.blockedReason, 'INVALID_FIELD_VALUE')
      assert.ok(!item.text.includes(value))
      assert.throws(() => resolve(fields, edits), /INVALID_FIELD_VALUE/)
    }
  }
})

test('手动遮挡、缺坐标或格式异常的全文许可不会放行其他行，独立的安全行仍可编辑', () => {
  const [recipient, phone, , order] = sampleFields
  for (const [field, masks] of [
    [phone, [{ id: 'manual', ...phone.occurrences[0].rect }]],
    [{ ...phone, occurrences: [] }, []],
    [{ ...phone, value: '138\u200b0000 0268' }, []],
  ]) {
    const fields = [order, field, recipient]
    const edits = { ...card, masks, choices: [
      { ...full(order.id), correctedValue: '编号 138.0000.0268' }, full(phone.id), full(recipient.id),
    ] }
    const [alias, blocked, safe] = buildCardLayoutItems(fields, edits)
    assert.equal(alias.included, false)
    assert.equal(alias.visibilityLabel, '含受保护内容')
    assert.equal(blocked.included, false)
    assert.equal(safe.included, true)
    assert.throws(() => resolve(fields, edits), /REVIEW_FIELD|INVALID_FIELD_VALUE/)
  }
})

test('点号、间隔号和全角符号不能让其他行夹带未授权号码、订单号或姓名', () => {
  for (const [kind, value] of [
    ['order_id', 'JE138.0000.0268'], ['address', '号码 １３８／００００／０２６８'],
    ['product', '耳机 139·0000·3742'], ['other', '备注 JE.2026_1208/1036'], ['address', '林·晓然'],
  ]) {
    const fields = [...sampleFields, { ...sampleFields[0], id: 'extra', kind, value }]
    const edits = { ...card, choices: [full('extra')] }
    assert.equal(buildCardLayoutItems(fields, edits).at(-1).included, false)
    assert.throws(() => resolve(fields, edits), /REVIEW_FIELD/)
  }
})

test('因夹带隐藏金额被拦截的商品行也不能给其他行授权，结果与顺序无关', () => {
  const product = { ...sampleFields[0], id: 'product', kind: 'product', value: '耳机 实付649' }
  const price = { ...sampleFields[1], id: 'price', kind: 'price', value: '￥649.00' }
  const alias = { ...sampleFields[2], value: '耳机 实·付649' }
  const edits = { ...card, choices: [full(product.id), full(alias.id)] }
  for (const fields of [[product, price, alias], [alias, product, price]]) {
    const items = buildCardLayoutItems(fields, edits)
    assert.deepEqual(items.filter(item => item.included), [])
    assert.throws(() => resolve(fields, edits), /REVIEW_FIELD/)
    const allowed = { ...edits, choices: [...edits.choices, full(price.id)] }
    assert.deepEqual(buildCardLayoutItems(fields, allowed).map(item => item.text), resolve(fields, allowed).map(row => row.text))
  }
})

test('原图已有许可及冲突的卡片选择都不能计入卡片展示', () => {
  for (const edits of [
    baseEdits, { ...card, choices: [full('phone'), full('phone')] },
    { ...card, choices: [full('phone'), full('missing')] },
  ]) {
    assert.equal(buildCardLayoutItems(sampleFields, edits).some(item => item.included), false)
  }
})
