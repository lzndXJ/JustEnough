import assert from 'node:assert/strict'
import test from 'node:test'
import { cardGuidance, previewGuidance } from '../src/app/previewGuidance.ts'
import { chooseFields, editArea, fieldRows, keepVisible } from '../src/editor/fieldState.ts'
import { manualReviewNotice } from '../src/editor/fields.ts'
import { applyCardPurpose, basicRules, changeMode, setFieldVisibility } from '../src/rules/index.ts'

const rect = (x, width = 30) => ({ x, y: 10, width, height: 12 })
const field = (kind, ...rects) => ({
  id: kind, kind, value: '虚构字段',
  occurrences: rects.map((rect, i) => ({ id: String(i), rect })),
})
const address = field('address', rect(10, 120))
const phone = field('phone', rect(40))
const hide = { fieldId: 'address', visibility: 'hidden' }
const keep = { fieldId: 'phone', visibility: 'full' }

test('信息卡按当前全文授权提示商品金额和地址电话，不展示原文', () => {
  const fields = [address, field('product', rect(180))]
  const note = (product, address) => cardGuidance({ fields, edits: { choices: [
    { fieldId: 'product', visibility: product }, { fieldId: 'address', visibility: address },
  ] } })
  assert.doesNotMatch(note('hidden', 'city'), /商品名|地址/)
  assert.match(note('full', 'city'), /商品名中的金额/)
  assert.doesNotMatch(note('full', 'city'), /地址/)
  assert.match(note('full', 'full'), /商品名中的金额和地址中的电话/)
  assert.doesNotMatch(note('full', 'full'), /虚构字段/)
})

function check(fields, choices = [], masks = [], recognition = 'ready') {
  const edits = {
    mode: 'original', choices, masks, cardOrder: [],
    rejectedSuggestionIds: choices.filter(c => c.visibility === 'full').map(c => c.fieldId),
  }
  const ctx = { purpose: 'public_post', fields, edits }
  const state = { ...ctx, recognition, suggestions: basicRules.suggest(ctx) }
  return previewGuidance(state, fieldRows(state), false, manualReviewNotice(fields))
}

test('整项地址框覆盖手机时，预览不再说号码可见或已保留', () => {
  const fields = [address, phone]
  assert.deepEqual(check(fields, [hide]).pending, [])
  const overlap = check(fields, [hide, keep])
  assert.deepEqual(overlap.retained, [])
  assert.deepEqual(overlap.covered, [{ id: 'phone', label: '手机号码' }])
  assert.equal(check(fields, [keep]).retained[0].label, '手机号码')
})

test('多位置按真实可见数量提醒，移除其他字段框后不把所有位置都归为主动保留', () => {
  const fields = [address, field('phone', rect(40), rect(160), rect(220))]
  const manual = [{ ...rect(160), id: 'manual' }]
  const before = check(fields, [hide, keep], manual)
  assert.equal(before.pending[0].label, '手机号码（1 处）')
  const after = check(fields, [keep], manual)
  assert.equal(after.pending.find(f => f.id === 'phone').label, '手机号码（2 处）')
  assert.deepEqual(after.retained, [])
})

test('其他字段盖住首个建议时，仍列出另一处保留的号码，避免定位到被遮挡的位置', () => {
  const fields = [address, field('phone', rect(40), rect(160))]
  let edits = { mode: 'original', choices: [], masks: [], cardOrder: [], rejectedSuggestionIds: [] }
  const state = () => {
    const context = { purpose: 'public_post', fields, edits }
    return { ...context, recognition: 'ready', image: { width: 200, height: 80 }, suggestions: basicRules.suggest(context) }
  }
  const rows = () => fieldRows(state())
  edits = editArea(state(), rows(), rows()[1].areas[0])
  edits = keepVisible(edits, rows()[1])
  edits = editArea(state(), rows(), rows()[1].areas[0])
  edits = chooseFields(edits, [rows()[0]], true)
  assert.deepEqual(previewGuidance(state(), rows(), false, manualReviewNotice(fields)).pending, [
    { id: 'phone', label: '手机号码（1 处）', canLocate: false },
  ])
})

test('局部覆盖或缺少坐标须核对，向外取整后完全覆盖的字段不误报', () => {
  const partial = check([phone], [], [{ ...rect(50), id: 'partial' }])
  assert.equal(partial.review[0].id, 'phone')
  assert.deepEqual(partial.pending, [])
  const rounded = check([phone], [], [{ ...rect(40.1, 29.8), id: 'rounded' }])
  assert.deepEqual(rounded.pending, [])
  assert.deepEqual(rounded.review, [])
  const unknown = check([address, field('phone', rect(40), null)], [hide])
  assert.match(unknown.manualNotice, /手机号码未能完整定位.*逐处.*框选/)
  assert.deepEqual(unknown.review, [])
  assert.deepEqual(unknown.pending, [])
  const unlocated = check([field('phone', null)])
  assert.match(unlocated.manualNotice, /手机号码未能完整定位/)
  assert.equal(unlocated.hint, '')
})

test('识别到电话和地址却缺少收件人时，提醒核对姓名', () => {
  assert.match(check([phone, address]).hint, /收件人姓名/)
  assert.doesNotMatch(check([phone, address, field('recipient', rect(170))]).hint, /收件人姓名/)
})

test('识别状态分别提示，已识别的外部图片仍需复核漏项', () => {
  assert.match(check([], [], [], 'loading').hint, /尚未完成/)
  assert.match(check([], [], [], 'unavailable').hint, /识别不可用/)
  assert.match(check([]).hint, /未识别到字段/)
  assert.match(check([address], [hide]).hint, /跨行门牌/)
  assert.match(check([phone]).hint, /仅识别到 1 处手机号.*备用电话/)
  assert.match(check([phone, address, field('product', rect(300))]).hint, /重复号码、跨行门牌、商品旁的单价/)
})

function original(fields, edits) {
  const context = { purpose: 'recommend', fields, edits }
  const state = {
    ...context, recognition: 'ready', image: { width: 1080, height: 1200 }, suggestions: basicRules.suggest(context),
  }
  const rows = fieldRows(state)
  return {
    state, rows, masks: basicRules.resolve(state).extraMasks,
    note: previewGuidance(state, rows, true, manualReviewNotice(fields)),
  }
}

const price = field('price', { x: 306, y: 312, width: 228, height: 76 })
const limited = {
  mode: 'original', choices: [], masks: [], cardOrder: [], rejectedSuggestionIds: [],
  cardLimits: new Map([['price', { source: price, visibility: 'price_band' }]]),
}

test('仅查看信息卡后，逐处保留的号码仍提示一处可见，不跳转到已遮住的位置', () => {
  const fields = [field('phone', rect(10), rect(160))]
  const initial = original(fields, { ...limited, cardLimits: undefined })
  const partial = original(fields, editArea(initial.state, initial.rows, initial.rows[0].areas[0]))
  const before = original(fields, keepVisible(partial.state.edits, partial.rows[0]))
  assert.deepEqual(before.note.pending, [{ id: 'phone', label: '手机号码（1 处）', canLocate: false }])
  const card = { ...before.state, edits: changeMode(before.state, 'card') }
  const edits = applyCardPurpose(card, new Set())
  const after = original(fields, changeMode({ ...card, edits }, 'original'))
  assert.deepEqual(after.state.edits.masks, before.state.edits.masks)
  assert.deepEqual(after.state.edits.rejectedSuggestionIds, before.state.edits.rejectedSuggestionIds)
  assert.deepEqual(after.note, before.note)
  assert.deepEqual(after.masks, [])
})

test('卡片精细区间覆盖旧的原图保留决定，两个金额位置不再提示可见', () => {
  const repeated = { ...field('price', rect(10), rect(160)), value: '¥649.00' }
  const fields = [repeated]
  const initial = original(fields, { ...limited, cardLimits: undefined })
  const before = original(fields, chooseFields(initial.state.edits, initial.rows, false))
  assert.equal(before.note.pending[0].label, '金额（2 处）')
  const card = { ...before.state, edits: changeMode(before.state, 'card') }
  const edits = setFieldVisibility({ ...card, edits: applyCardPurpose(card, new Set()) }, 'price', 'price_band')
  const after = original(fields, changeMode({ ...card, edits }, 'original'))
  assert.deepEqual(after.masks, [rect(10), rect(160)])
  assert.equal(after.rows[0].count, 2)
  assert.deepEqual(after.note.pending, [])
  assert.deepEqual(after.note.retained, [])
  assert.deepEqual(after.note.review, [])
})

test('移开或缩小单价框，信息卡补遮原位，删除独立框也不会授权展示', () => {
  const before = original([price], { ...limited, choices: [{ fieldId: 'price', visibility: 'hidden' }] })
  for (const change of [{ x: 700 }, { width: 60 }]) {
    const area = before.rows[0].areas[0]
    const moved = editArea(before.state, before.rows, area, { ...area.rect, ...change })
    assert.deepEqual(moved.choices, [])
    assert.equal(moved.masks.length, 1)
    const after = original([price], moved)
    const removed = editArea(after.state, after.rows, { id: moved.masks[0].id, kind: 'mask', rect: moved.masks[0] })
    assert.equal(removed.masks.length, 0)
    for (const view of [after, original([price], removed)]) {
      assert.equal(view.rows[0].protectedByCard, true)
      assert.equal(view.rows[0].count, 1)
      assert.deepEqual(view.masks, [area.rect])
      assert.deepEqual(view.note.pending, [])
      assert.deepEqual(view.note.review, [])
    }
  }
})

test('明确保留解除本次原图补遮，卡片上限不变，普通流程不会获得保护', () => {
  const before = original([price], limited)
  const kept = keepVisible(limited, before.rows[0])
  const after = original([price], kept)
  assert.equal(kept.cardLimits, limited.cardLimits)
  assert.deepEqual(after.masks, [])
  assert.equal(after.note.retained[0].id, 'price')
  const ordinary = original([price], { ...limited, cardLimits: undefined })
  assert.equal(ordinary.rows[0].count, 0)
  assert.deepEqual(ordinary.masks, [])
})

test('重复金额补遮也覆盖其他字段，缺少位置时仍要求人工检查', () => {
  for (const last of [rect(210), null]) {
    const repeated = field('price', rect(10, 120), rect(160), last)
    const edits = { ...limited, cardLimits: new Map([['price', { source: repeated, visibility: 'price_band' }]]) }
    const view = original([repeated, phone], edits)
    assert.deepEqual(view.masks, repeated.occurrences.map(o => o.rect).filter(Boolean))
    assert.deepEqual(view.note.pending, [])
    assert.deepEqual(view.note.review, [])
    if (!last) assert.match(view.note.manualNotice, /未能完整定位/)
  }
})
