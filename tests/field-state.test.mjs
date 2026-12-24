import { photoAllowed } from '../src/rules/photo.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../src/app/index.ts'
import { applySuggestions, canvasAreas, chooseFields, editArea, fieldRows, keepVisible } from '../src/editor/fieldState.ts'
import { applyCardPurpose, basicRules, changeMode, setFieldVisibility } from '../src/rules/index.ts'
import { address, mask, services, source } from './fixtures.ts'

const phone = {
  id: 'phone', kind: 'phone', value: '示例号码',
  occurrences: [
    { id: 'header', rect: { x: 60, y: 210, width: 140, height: 24 } },
    { id: 'footer', rect: { x: 60, y: 720, width: 140, height: 24 } },
  ],
}
const order = {
  id: 'order', kind: 'order_id', value: '示例编号',
  occurrences: [{ id: 'header', rect: { x: 60, y: 280, width: 180, height: 24 } }],
}
const manual = { ...mask, y: 480 }
const rects = list => list.map(({ x, y, width, height }) => ({ x, y, width, height }))

// 走真实会话和用途规则，只替换识别输入与浏览器编码，核对交给输出模块的坐标。
async function start(...recognitionResults) {
  let output
  const session = createSession(source, 'public_post', {
    rules: basicRules,
    recognizer: { async recognize() { return recognitionResults.shift() } },
    renderAndVerify(input) {
      output = input
      return services.renderAndVerify(input)
    },
  })
  await session.recognize()
  const rows = () => fieldRows(session.editorProps())
  const edits = () => session.editorProps().edits
  return { session, rows, edits, rendered: () => rects(output.masks) }
}

function enterCard(session) {
  const ctx = session.editorProps()
  session.update(applyCardPurpose({ ...ctx, edits: changeMode(ctx, 'card') }, new Set()))
}

test('批量采纳跳过明确保留项，撤销和重做快照同时恢复建议、遮挡与保留状态', async () => {
  const { session, rows, edits, rendered } = await start([address, phone, order])
  const initial = edits()
  const kept = chooseFields(initial, [rows()[0]], false)
  session.update(kept)
  assert.deepEqual(kept.rejectedSuggestionIds, [address.id])
  assert.deepEqual(rows().map(row => row.pending.length), [0, 2, 1])
  const batch = applySuggestions(kept, rows())
  session.update(batch)
  assert.equal(rows()[0].kept, true)
  assert.deepEqual(rows().map(row => row.count), [0, 2, 1])
  assert.equal(applySuggestions(batch, rows()), batch)
  const preview = await session.preview()
  assert.deepEqual(rendered(), [...phone.occurrences, ...order.occurrences].map(o => o.rect))

  // 编辑器将整个批次作为一次修改，撤销和重做通过 update 交回对应的不可变快照。
  session.update(kept)
  assert.throws(() => session.confirm(preview), /STALE_PREVIEW/)
  assert.deepEqual(rows().map(row => row.pending.length), [0, 2, 1])
  session.update(initial)
  assert.equal(rows()[0].kept, false)
  assert.deepEqual(rows().map(row => row.pending.length), [1, 2, 1])
  session.update(kept)
  assert.equal(rows()[0].kept, true)
  session.update(batch)
  assert.deepEqual(rows().map(row => row.count), [0, 2, 1])
  session.update(chooseFields(edits(), [rows()[0]], true))
  assert.equal(rows()[0].hidden, true)
  assert.deepEqual(edits().rejectedSuggestionIds, [])
})

test('客服勾选再取消的订单号不能随公开晒单放行，批量操作后订单号与手动框均被遮挡', async () => {
  const { session, rows, edits, rendered } = await start([address, order])
  session.changePurpose('customer_support')
  session.update(chooseFields({ ...edits(), masks: [manual] }, [rows()[1]], true))
  session.update(chooseFields(edits(), [rows()[1]], false))
  const previous = await session.preview()
  assert.deepEqual(rendered(), rects([manual]))

  session.changePurpose('public_post')
  assert.throws(() => session.confirm(previous), /STALE_PREVIEW/)
  session.update(applySuggestions(edits(), rows()))
  await session.preview()
  assert.deepEqual(rendered(), rects([manual, order.occurrences[0].rect, address.occurrences[0].rect]))
  assert.equal(rows()[1].kept, false)
  assert.equal(rows()[1].hidden, true)
  assert.deepEqual(edits().rejectedSuggestionIds, [])
})

test('切换用途后撤回保留和完整展示许可，保留修正值与已有遮挡', async () => {
  const { session, rows, edits } = await start([address, order, phone])
  const kept = chooseFields(edits(), [rows()[0]], false)
  session.update({ ...kept, choices: [
    ...kept.choices, { fieldId: order.id, visibility: 'full', correctedValue: '修正编号' },
    { fieldId: phone.id, visibility: 'hidden' },
  ] })
  session.changePurpose('recommend')
  assert.ok(rows().every(row => row.hidden && !row.kept))
  assert.equal(edits().choices[1].correctedValue, '修正编号')
  session.update({ ...edits(), mode: 'card', choices: [{ fieldId: order.id, visibility: 'full' }] })
  session.changePurpose('customer_support')
  assert.equal(rows()[1].hidden, true)
})

test('同一字段单处遮挡可撤回，整项隐藏后不能通过局部删除或移动绕开', async () => {
  const { session, rows, edits, rendered } = await start([phone])
  const partial = editArea(session.editorProps(), rows(), rows()[0].pending[0])
  session.update(partial)
  const [row] = rows()
  assert.equal(row.partial, true)
  assert.equal(row.count, 1)
  assert.equal(row.total, 2)
  assert.deepEqual(row.pending.map(area => area.rect), [phone.occurrences[1].rect])
  assert.equal(canvasAreas(rows(), edits()).filter(area => area.kind === 'mask').length, 1)
  await session.preview()
  assert.deepEqual(rendered(), [phone.occurrences[0].rect])
  session.update(editArea(session.editorProps(), rows(), row.areas[0]))
  assert.equal(rows()[0].pending.length, 2)
  session.update(partial)
  session.update(applySuggestions(edits(), rows()))
  const [hidden] = rows()
  assert.equal(hidden.hidden, true)
  assert.equal(hidden.partial, false)
  assert.equal(hidden.count, 2)
  assert.ok(hidden.areas.every(area => area.locked))
  // 即使拿到整项隐藏之前的旧选区，也不能局部恢复。
  for (const area of [...hidden.areas, row.areas[0]]) {
    assert.equal(editArea(session.editorProps(), rows(), area), edits())
    assert.equal(editArea(session.editorProps(), rows(), area, manual), edits())
  }
  await session.preview()
  assert.deepEqual(rendered(), phone.occurrences.map(o => o.rect))
})

test('完整手动覆盖不重复推荐，字段操作不删除重叠或独立手动框', async () => {
  const { session, rows, edits, rendered } = await start([address])
  const masks = [mask, { ...manual, id: 'manual-2' }]
  session.update({ ...edits(), masks })
  assert.equal(rows()[0].handCovered, 1)
  assert.equal(applySuggestions(edits(), rows()), edits())
  session.update(chooseFields(edits(), rows(), true))
  session.update(chooseFields(edits(), rows(), false))
  assert.deepEqual(edits().masks, masks)
  await session.preview()
  assert.deepEqual(rendered(), rects(masks))
  session.update({ ...edits(), choices: [], rejectedSuggestionIds: [], masks: [{ ...mask, width: mask.width - 1 }] })
  assert.equal(rows()[0].pending.length, 1, '少遮一像素也要提示复核')
})

test('调整单处字段遮挡框会转为独立手动框，原位置重新提示，批量采纳保留移动后的框', async () => {
  const { session, rows, edits, rendered } = await start([order])
  session.update(editArea(session.editorProps(), rows(), rows()[0].pending[0]))
  assert.equal(rows()[0].hidden, true)
  session.update(editArea(session.editorProps(), rows(), rows()[0].areas[0], manual))
  assert.equal(rows()[0].pending.length, 1)
  assert.deepEqual(rects(edits().masks), rects([manual]))
  session.update(applySuggestions(edits(), rows()))
  await session.preview()
  assert.deepEqual(rendered(), rects([manual, order.occurrences[0].rect]))
})

test('缺失任意位置坐标时不猜测遮挡范围，已隐藏但无法定位的字段阻止输出', async () => {
  for (const occurrences of [[], [phone.occurrences[0], { id: 'unknown', rect: null }]]) {
    const { session, rows, edits } = await start([{ ...phone, occurrences }])
    assert.equal(rows()[0].available, false)
    assert.equal(rows()[0].review, true)
    assert.equal(rows()[0].pending.length, 0)
    assert.equal(chooseFields(edits(), rows(), true), edits())
    assert.equal(applySuggestions(edits(), rows()), edits())
    session.update({ ...edits(), choices: [{ fieldId: phone.id, visibility: 'hidden' }] })
    await assert.rejects(session.preview(), /REVIEW_FIELD/)
  }
})

test('重新识别后同一位置编号坐标改变，原框留在原处，新位置仍待检查', async () => {
  const next = structuredClone(phone)
  next.occurrences[0].rect.x += 200
  const { session, rows, edits, rendered } = await start([phone], [next])
  session.update(editArea(session.editorProps(), rows(), rows()[0].pending[0]))
  const previous = await session.preview()
  await session.recognize()
  assert.throws(() => session.confirm(previous), /STALE_PREVIEW/)
  assert.deepEqual(rows()[0].pending.map(area => area.rect), next.occurrences.map(o => o.rect))
  const masks = canvasAreas(rows(), edits()).filter(area => area.kind === 'mask')
  assert.deepEqual(rects(masks.map(area => area.rect)), [phone.occurrences[0].rect])
  session.update(chooseFields(edits(), rows(), false))
  await session.preview()
  assert.deepEqual(rendered(), [phone.occurrences[0].rect])
})

test('保留其余只对当时可见的位置生效，移动第一处后批量只补第一处', async () => {
  const { session, rows, edits, rendered } = await start([phone])
  const [first, second] = phone.occurrences.map(o => o.rect)
  session.update(editArea(session.editorProps(), rows(), rows()[0].pending[0]))
  session.update(keepVisible(edits(), rows()[0]))
  assert.ok(rows()[0].partial && rows()[0].kept)
  assert.equal(applySuggestions(edits(), rows()), edits())
  await session.preview()
  assert.deepEqual(rendered(), [first])

  session.update(editArea(session.editorProps(), rows(), rows()[0].areas[0], manual))
  const exposed = rows()[0]
  session.update(applySuggestions(edits(), rows()))
  await session.preview()
  assert.deepEqual(rendered(), [...rects([manual]), first])
  assert.deepEqual(exposed.pending.map(a => a.rect), [first])
  assert.equal(exposed.kept, false)
  assert.deepEqual(rows()[0].areas.filter(a => a.kind === 'clear').map(a => a.rect), [second])
  assert.equal(rows()[0].kept, true)
  assert.equal(applySuggestions(edits(), rows()), edits())
})

test('保留其余后删除手动框，仅对应位置恢复建议，整项改选会清除位置决定', async () => {
  const { session, rows, edits, rendered } = await start([phone])
  const hand = { ...phone.occurrences[0].rect, id: 'hand' }
  session.update({ ...edits(), masks: [hand] })
  const oldGuide = rows()[0].pending[0]
  session.update(keepVisible(edits(), rows()[0]))
  const area = canvasAreas(rows(), edits()).find(a => a.id === hand.id)
  session.update(editArea(session.editorProps(), rows(), area))
  assert.deepEqual(rows()[0].pending.map(a => a.rect), [phone.occurrences[0].rect])
  assert.equal(editArea(session.editorProps(), rows(), oldGuide), edits())
  session.update(editArea(session.editorProps(), rows(), rows()[0].pending[0]))
  await session.preview()
  assert.deepEqual(rendered(), [phone.occurrences[0].rect])
  session.update(chooseFields(edits(), rows(), true))
  assert.deepEqual(edits().rejectedSuggestionIds, [])
  await session.preview()
  assert.deepEqual(rendered(), phone.occurrences.map(o => o.rect))
})

test('保留其余后切换用途，保留单处遮挡，其他位置需重新核对', async () => {
  const { session, rows, edits, rendered } = await start([phone])
  session.update(editArea(session.editorProps(), rows(), rows()[0].pending[0]))
  session.update(keepVisible(edits(), rows()[0]))
  session.changePurpose('recommend')
  assert.equal(rows()[0].kept, false)
  assert.deepEqual(rows()[0].pending.map(a => a.rect), [phone.occurrences[1].rect])
  session.update(applySuggestions(edits(), rows()))
  await session.preview()
  assert.deepEqual(rendered(), phone.occurrences.map(o => o.rect))
})

test('往返保留逐处决定和移动后的独立框，卡片新增隐藏只撤销对应字段的保留', async () => {
  const { session, rows, edits, rendered } = await start([phone, order, address])
  session.update(editArea(session.editorProps(), rows(), rows()[0].pending[0]))
  session.update(keepVisible(edits(), rows()[0]))
  session.update(chooseFields(edits(), [rows()[2]], false))
  session.update(chooseFields(edits(), [rows()[1]], true))
  session.update(editArea(session.editorProps(), rows(), rows()[1].areas[0], manual))
  const before = edits()
  assert.equal(rows()[0].keptCount, 1)
  assert.equal(rows()[1].pending.length, 1)
  const preview = await session.preview()
  const originalRects = rendered()
  enterCard(session)
  assert.throws(() => session.confirm(preview), /STALE_PREVIEW/)
  session.update(changeMode(session.editorProps(), 'original'))
  assert.deepEqual(edits().masks, before.masks)
  assert.deepEqual(edits().rejectedSuggestionIds, before.rejectedSuggestionIds)
  assert.equal(rows()[0].keptCount, 1)
  assert.equal(rows()[1].pending.length, 1)
  await session.preview()
  assert.deepEqual(rendered(), originalRects)
  enterCard(session)
  session.update(setFieldVisibility(session.editorProps(), phone.id, 'hidden'))
  session.update(changeMode(session.editorProps(), 'original'))
  assert.deepEqual(edits().rejectedSuggestionIds, [address.id])
  assert.equal(rows()[0].count, 2)
  assert.equal(rows()[2].kept, true)
  assert.deepEqual(rects(edits().masks.filter(m => !m.id.startsWith('spot:'))), rects([manual]))
})

test('移走价格框后，卡片改为全文也不能解除原位置的自动保护', async () => {
  const price = { id: 'price', kind: 'price', value: '¥649.00', occurrences: order.occurrences }
  const { session, rows, rendered } = await start([price])
  session.changePurpose('recommend')
  enterCard(session)
  session.update(setFieldVisibility(session.editorProps(), price.id, 'price_band'))
  session.update(changeMode(session.editorProps(), 'original'))
  session.update(editArea(session.editorProps(), rows(), rows()[0].areas[0], manual))
  assert.equal(rows()[0].protectedByCard, true)
  const expected = rects([manual, price.occurrences[0].rect])
  await session.preview()
  assert.deepEqual(rendered(), expected)

  enterCard(session)
  assert.equal(basicRules.resolve(session.editorProps()).rows[0].text, '约 600–700 元')
  session.update(setFieldVisibility(session.editorProps(), price.id, 'full'))
  assert.equal(basicRules.resolve(session.editorProps()).rows[0].text, price.value)
  session.update(changeMode(session.editorProps(), 'original'))
  assert.equal(rows()[0].hidden, true)
  await session.preview()
  assert.deepEqual(rendered(), expected)
})

test('卡片内改用自定义模板后，按新模板补遮挡，自己选择仍保留手动保护', async () => {
  const { session, rows, edits, rendered } = await start([phone, order, address])
  session.update(chooseFields(edits(), [rows()[0]], true))
  session.update(chooseFields(edits(), [rows()[1]], false))
  enterCard(session)
  session.update(setFieldVisibility(session.editorProps(), order.id, 'full'))
  session.changePurpose('custom', { id: 'order-only', name: '遮编号', hideKinds: ['order_id'] })
  session.update(applyCardPurpose(session.editorProps(), new Set()))
  await assert.rejects(session.preview(), /EMPTY_CARD/)
  session.update(changeMode(session.editorProps(), 'original'))
  assert.deepEqual(rows().map(row => row.count), [2, 1, 0])
  assert.deepEqual(edits().rejectedSuggestionIds, [])
  enterCard(session)
  session.changePurpose('custom')
  session.update(applyCardPurpose(session.editorProps(), new Set()))
  session.update(changeMode(session.editorProps(), 'original'))
  assert.deepEqual(rows().map(row => row.count), [2, 0, 0])
  await session.preview()
  assert.deepEqual(rendered(), phone.occurrences.map(o => o.rect))
})

test('手动遮住一处显示部分遮挡，批量操作只补其余位置', async () => {
  const { session, rows, edits, rendered } = await start([phone])
  const hand = { ...phone.occurrences[0].rect, id: 'hand' }
  session.update({ ...edits(), masks: [hand] })
  assert.equal(rows()[0].partial, true)
  assert.equal(rows()[0].handCovered, 1)
  assert.equal(rows()[0].pending.length, 1)
  session.update(applySuggestions(edits(), rows()))
  assert.equal(rows()[0].partial, false)
  assert.equal(edits().masks[0], hand)
  await session.preview()
  assert.deepEqual(rects(rendered()), phone.occurrences.map(o => o.rect))
})

test('有位置的核对建议仍需确认，无效坐标不能渲染或批量遮挡', async () => {
  const bad = { ...phone, occurrences: [phone.occurrences[0], { id: 'bad', rect: { ...mask, width: -1 } }] }
  const { session, edits, rows } = await start([bad, order])
  const partial = rows()[0]
  assert.equal(partial.available, false)
  assert.equal(partial.areas.length, 1)
  assert.equal(partial.review, true)
  assert.equal(chooseFields(edits(), [partial], true), edits())
  const review = fieldRows({
    ...session.editorProps(),
    suggestions: [{ id: order.id, fieldId: order.id, action: 'review', reason: '需核对' }],
  })
  assert.equal(review[1].available, true)
  assert.equal(review[1].review, true)
  assert.equal(applySuggestions(edits(), review), edits())
})

test('单处采纳保留小数边界，与整项遮挡交给 PNG 的坐标一致', async () => {
  const field = structuredClone(phone)
  field.occurrences[0].rect = { x: 20.8, y: 10.8, width: 64, height: 20 }
  const { session, rows, rendered } = await start([field])
  for (let i = 0; i < 2; i++) {
    session.update(editArea(session.editorProps(), rows(), rows()[0].pending[0]))
  }
  assert.equal(rows()[0].count, 2)
  await session.preview()
  assert.deepEqual(rendered(), field.occurrences.map(o => o.rect))
})

test('移动已修正的单处框后保留修正值，原位置重新提醒，重复选择不改变历史顺序', async () => {
  const { session, rows, edits } = await start([order, address])
  const initial = chooseFields(edits(), rows(), true)
  session.update({ ...initial, choices: [{ ...initial.choices[0], correctedValue: '示例修正编号' }, initial.choices[1]] })
  assert.deepEqual(chooseFields(edits(), [rows()[0]], true), edits())
  session.update(editArea(session.editorProps(), rows(), rows()[0].areas[0], manual))
  assert.equal(edits().choices[0].correctedValue, '示例修正编号')
  assert.equal(rows()[0].pending.length, 1)
  session.update(applySuggestions(edits(), rows()))
  assert.equal(edits().choices[0].correctedValue, '示例修正编号')
  assert.equal(rows()[0].hidden, true)
})

test('重新识别未返回字段时，旧遮挡保留为独立框，仍能预览', async () => {
  const { session, edits, rows, rendered } = await start([phone], [])
  session.update(chooseFields({ ...edits(), masks: [manual] }, rows(), true))
  const old = await session.preview()
  await session.recognize()
  assert.throws(() => session.confirm(old), /STALE_PREVIEW/)
  assert.equal(rows().length, 0)
  assert.deepEqual(edits().choices, [])
  await session.preview()
  assert.deepEqual(rendered(), rects([manual, ...phone.occurrences.map(o => o.rect)]))
})

test('复用 ID 的新识别批次不能继承上一次的卡片授权或修正值', async () => {
  const { session, edits } = await start([order], [{ ...order, value: '新编号' }])
  session.update({
    ...edits(), mode: 'card', cardOrder: [order.id], rejectedSuggestionIds: [order.id],
    cardPhoto: { x: 0, y: 0, width: 10, height: 10 },
    choices: [{ fieldId: order.id, visibility: 'full', correctedValue: '旧编号' }],
  })
  await session.recognize()
  assert.deepEqual(edits(), { mode: 'card', masks: [], choices: [], cardOrder: [], rejectedSuggestionIds: [] })
  await assert.rejects(session.preview(), /EMPTY_CARD/)
})

test('照片只接受图内整像素，手动遮挡与已定位字段均不能进入选区', () => {
  const image = { width: 100, height: 100 }
  const crop = { x: 0, y: 0, width: 40, height: 40 }
  const edge = { ...crop, x: 40 }
  const overlap = { ...crop, x: 39 }
  assert.ok(photoAllowed(crop, image, [], { masks: [edge] }))
  assert.ok(!photoAllowed(crop, image, [], { masks: [overlap] }))
  assert.ok(!photoAllowed(crop, image, [{ occurrences: [{ rect: edge }, { rect: overlap }] }], { masks: [] }))
  for (const x of [-1, .4, 61]) assert.ok(!photoAllowed({ ...crop, x }, image, [], { masks: [] }))
})

test('会话在生成与确认时均检查整图识别状态和最新照片范围', async () => {
  let complete
  const session = createSession(source, 'custom', {
    ...services, recognizer: { recognize: () => new Promise(resolve => { complete = resolve }) },
  })
  const edits = { ...session.editorProps().edits, mode: 'card' }
  session.update(edits)
  const old = await session.preview()
  const pending = session.recognize()
  session.update({ ...edits, cardPhoto: mask })
  await assert.rejects(session.preview(), /PHOTO_PENDING/)
  assert.throws(() => session.confirm(old), /PHOTO_PENDING/)
  complete([address])
  await pending
  await assert.rejects(session.preview(), /INVALID_PHOTO/)
  assert.throws(() => session.confirm(old), /INVALID_PHOTO/)
  session.close()
})
