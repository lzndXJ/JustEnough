import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../src/app/index.ts'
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

test('切换原图与信息卡模式保留手动画框与修正值，但撤回跨模式展示许可并重置全体原图字段遮挡', () => {
  const cardMode = setEditorMode({ fields: sampleFields, edits: baseEdits }, 'card')
  assert.equal(cardMode.mode, 'card')
  assert.deepEqual(cardMode.masks, baseEdits.masks)
  assert.deepEqual(cardMode.rejectedSuggestionIds, [])
  // 原图的 full 许可不得带入信息卡，修正值仍保留
  assert.deepEqual(cardMode.choices, [
    { fieldId: 'phone', visibility: 'hidden', correctedValue: '139 0000 1234' },
    { fieldId: 'order_id', visibility: 'hidden' },
  ])
  assert.equal(setEditorMode({ fields: sampleFields, edits: cardMode }, 'card'), cardMode)

  // 在信息卡中授权手机号允许展示后，切回原图必须撤回该许可，并将全部已识别字段设为 hidden
  const cardAuthorized = {
    ...cardMode,
    choices: [{ fieldId: 'phone', visibility: 'full', correctedValue: '139 0000 1234' }],
  }
  const backToOriginal = setEditorMode({ fields: sampleFields, edits: cardAuthorized }, 'original')
  assert.equal(backToOriginal.mode, 'original')
  assert.deepEqual(backToOriginal.masks, baseEdits.masks)
  assert.deepEqual(backToOriginal.choices, [
    { fieldId: 'recipient', visibility: 'hidden' },
    { fieldId: 'phone', visibility: 'hidden', correctedValue: '139 0000 1234' },
    { fieldId: 'address', visibility: 'hidden' },
    { fieldId: 'order_id', visibility: 'hidden' },
  ])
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
  assert.equal(formatCardDisplayText('price', '¥649.00', 'price_range'), '¥500–1000')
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
