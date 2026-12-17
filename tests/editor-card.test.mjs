import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../src/app/index.ts'
import {
  buildCardLayoutItems,
  moveCardField,
  normalizeCardOrder,
  orderedFieldsForCard,
  reorderCardField,
  resetCardOrder,
  setEditorMode,
} from '../src/editor/card.ts'
import { services, source } from './fixtures.ts'

const sampleFields = [
  { id: 'recipient', kind: 'recipient', value: '林晓然', occurrences: [] },
  { id: 'phone', kind: 'phone', value: '138 0000 0268', occurrences: [] },
  { id: 'address', kind: 'address', value: '上海市 · 示例路 28 号', occurrences: [] },
  { id: 'order_id', kind: 'order_id', value: 'JE202612081036', occurrences: [] },
]

const baseEdits = {
  mode: 'original',
  masks: [{ id: 'manual-1', x: 20, y: 30, width: 100, height: 60 }],
  choices: [
    { fieldId: 'phone', visibility: 'hidden' },
    { fieldId: 'order_id', visibility: 'full' },
  ],
  cardOrder: [],
  rejectedSuggestionIds: [],
}

test('切换原图与信息卡模式时完整保留已画遮挡框和字段选择', () => {
  const cardMode = setEditorMode(baseEdits, 'card')
  assert.equal(cardMode.mode, 'card')
  assert.deepEqual(cardMode.masks, baseEdits.masks)
  assert.deepEqual(cardMode.choices, baseEdits.choices)
  assert.equal(setEditorMode(cardMode, 'card'), cardMode)

  const backToOriginal = setEditorMode(cardMode, 'original')
  assert.equal(backToOriginal.mode, 'original')
  assert.deepEqual(backToOriginal.masks, baseEdits.masks)
})

test('卡片字段顺序归一化自动过滤过期 ID、去重并追加新识别字段', () => {
  const normalized = normalizeCardOrder(sampleFields, ['order_id', 'expired_id', 'phone', 'order_id'])
  assert.deepEqual(normalized, ['order_id', 'phone', 'recipient', 'address'])

  const ordered = orderedFieldsForCard(sampleFields, ['address'])
  assert.deepEqual(ordered.map(f => f.id), ['address', 'recipient', 'phone', 'order_id'])
})

test('上下移动、拖拽重排与恢复默认排序保持不可变性且处理首尾边界', () => {
  // 首项继续上移或末项继续下移不产生多余快照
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

test('信息卡布局视图保守区分隐藏项、待确认建议与获准展示项，且接入会话可使旧预览失效', async () => {
  const suggestions = [
    { id: 'recipient', fieldId: 'recipient', action: 'hide', reason: '建议隐藏收件人' },
  ]
  const items = buildCardLayoutItems(sampleFields, baseEdits, suggestions)

  const byId = new Map(items.map(item => [item.field.id, item]))
  // 未做明确决定的建议项保守标为待确认，不默认当作已获准展示
  assert.equal(byId.get('recipient').included, false)
  assert.equal(byId.get('recipient').pendingReview, true)
  // 已设为 hidden 的手机号不纳入信息卡
  assert.equal(byId.get('phone').included, false)
  // 无未决建议的字段或明确允许 full 的订单号纳入展示
  assert.equal(byId.get('order_id').included, true)

  // 接入真实 createSession：切换模式与调整 cardOrder 都会使旧预览失效
  const session = createSession(source, 'public_post', services)
  const preview1 = await session.preview()
  session.update(setEditorMode(session.editorProps().edits, 'card'))
  assert.throws(() => session.confirm(preview1), /STALE_PREVIEW/)

  const preview2 = await session.preview()
  session.update(moveCardField(sampleFields, session.editorProps().edits, 'phone', 'up'))
  assert.throws(() => session.confirm(preview2), /STALE_PREVIEW/)
})
