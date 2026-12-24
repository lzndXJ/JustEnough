import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_HISTORY_STEPS,
  clearHistory,
  createHistory,
  editsEqual,
  isEditableTarget,
  matchHistoryShortcut,
  pushHistory,
  redoHistory,
  undoHistory,
} from '../src/editor/history.ts'
import {
  createRectFromDrag,
  isCompactMaskOnStage,
  resolveMinDragExtent,
} from '../src/editor/masks.ts'

const baseEdits = {
  mode: 'original',
  masks: [],
  choices: [],
  cardOrder: [],
  rejectedSuggestionIds: [],
}

test('等价快照去重：无实质变化的提交不压栈也不清空重做记录', () => {
  let history = createHistory()
  const next = {
    ...baseEdits,
    masks: [{ id: 'manual-1', x: 10, y: 20, width: 100, height: 60 }],
  }
  const pushed = pushHistory(history, baseEdits, next)
  assert.equal(pushed.changed, true)
  history = pushed.state
  assert.equal(history.past.length, 1)

  const undone = undoHistory(history, next)
  assert.deepEqual(undone.target, baseEdits)
  history = undone.state
  assert.equal(history.future.length, 1)

  // 提交一份与当前快照内容完全相同的克隆对象，不应污染历史栈
  const duplicate = pushHistory(history, baseEdits, { ...baseEdits, masks: [] })
  assert.equal(duplicate.changed, false)
  assert.equal(duplicate.state.past.length, 0)
  assert.equal(duplicate.state.future.length, 1)
  assert.ok(editsEqual(baseEdits, { ...baseEdits, masks: [] }))
})

test('自动与手动选择、另一模式的许可和来源影响历史，等价的草稿与照片不重复压栈', () => {
  const field = { id: 'phone', kind: 'phone', value: '13800000268', occurrences: [] }
  const choice = { fieldId: field.id, visibility: 'hidden' }
  const automatic = { ...choice, automatic: true }
  const draft = { fields: [field], choices: [automatic], rejectedSuggestionIds: [] }
  const card = { ...baseEdits, mode: 'card', originalDraft: draft }
  assert.ok(editsEqual(card, { ...card, originalDraft: { ...draft, choices: [{ ...automatic }] } }))
  assert.ok(!editsEqual(card, { ...card, originalDraft: { ...draft, choices: [choice] } }))
  assert.ok(!editsEqual(card, { ...card, originalDraft: { ...draft, fields: [{ ...field }] } }))
  const photo = { x: 10, y: 20, width: 90, height: 70 }
  const original = (visibility, rect = photo) => ({
    ...baseEdits, choices: [choice],
    cardDraft: { entries: new Map([[field.id, { source: field, choice: { ...choice, visibility } }]]), photo: rect },
  })
  assert.ok(editsEqual(original('full'), original('full', { ...photo })))
  assert.ok(!editsEqual(original('full'), original('full', { ...photo, x: 11 })))
  assert.ok(pushHistory(createHistory(), original('full'), original('hidden')).changed)
})

test('隐藏字段的全文请求被拒后，撤销和重做只切换提示，不恢复全文授权', () => {
  const choice = { fieldId: 'address', visibility: 'hidden' }
  const hidden = { ...baseEdits, mode: 'card', choices: [choice] }
  const blocked = { ...hidden, choices: [{ ...choice, blockedFull: 'PROTECTED_VALUE' }] }
  const pushed = pushHistory(createHistory(), hidden, blocked)
  assert.ok(pushed.changed)
  const undone = undoHistory(pushed.state, blocked)
  assert.deepEqual(undone.target, hidden)
  const redone = redoHistory(undone.state, undone.target)
  assert.deepEqual(redone.target, blocked)
})

test('撤销与重做往返一致，新提交清空重做分支，且遵守 50 步容量上限', () => {
  let history = createHistory()
  let current = baseEdits

  for (let i = 1; i <= 55; i++) {
    const next = {
      ...current,
      masks: [{ id: 'manual-1', x: i * 5, y: 10, width: 80, height: 40 }],
    }
    const res = pushHistory(history, current, next)
    history = res.state
    current = next
  }

  assert.equal(history.past.length, MAX_HISTORY_STEPS)
  // 最早的 5 步已被滚动淘汰，栈底应为第 5 次变更后的快照（x = 25）
  assert.equal(history.past[0].masks[0].x, 25)

  const step1 = undoHistory(history, current)
  assert.equal(step1.target.masks[0].x, 270)
  current = step1.target
  history = step1.state

  const step2 = redoHistory(history, current)
  assert.equal(step2.target.masks[0].x, 275)
  current = step2.target
  history = step2.state

  // 撤销一次后提交新分支，future 必须清空
  const branchedUndo = undoHistory(history, current)
  history = branchedUndo.state
  current = branchedUndo.target
  assert.equal(history.future.length, 1)

  const branchedNext = { ...current, mode: 'card' }
  const branchedPush = pushHistory(history, current, branchedNext)
  assert.equal(branchedPush.changed, true)
  assert.equal(branchedPush.state.future.length, 0)

  // 用途切换时清空历史记录
  const cleared = clearHistory()
  assert.deepEqual(cleared, { past: [], future: [] })
})

test('键盘快捷键解析支持 Ctrl/Cmd+Z、Shift+Z 与 Ctrl+Y，并避开输入元素', () => {
  const key = (overrides) => ({
    key: 'z', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...overrides,
  })

  assert.equal(matchHistoryShortcut(key({ ctrlKey: true })), 'undo')
  assert.equal(matchHistoryShortcut(key({ metaKey: true, key: 'Z' })), 'undo')
  assert.equal(matchHistoryShortcut(key({ ctrlKey: true, shiftKey: true })), 'redo')
  assert.equal(matchHistoryShortcut(key({ metaKey: true, shiftKey: true })), 'redo')
  assert.equal(matchHistoryShortcut(key({ ctrlKey: true, key: 'y' })), 'redo')
  assert.equal(matchHistoryShortcut(key({ metaKey: true, key: 'y' })), undefined)
  assert.equal(matchHistoryShortcut(key({ ctrlKey: true, altKey: true })), undefined)
  assert.equal(matchHistoryShortcut(key({})), undefined)

  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true)
  assert.equal(isEditableTarget({ tagName: 'textarea' }), true)
  assert.equal(isEditableTarget({ tagName: 'SELECT' }), true)
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true)
  assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false)
  assert.equal(isEditableTarget(null), false)
})

test('触控指针最小拖动画框阈值与紧凑遮挡框外置布局判定', () => {
  const image = { width: 1000, height: 1000 }
  const stage = { left: 0, top: 0, width: 250, height: 250 } // 1 CSS px = 4 原图 px

  const mouseMin = resolveMinDragExtent('mouse', stage, image)
  const touchMin = resolveMinDragExtent('touch', stage, image)
  assert.equal(mouseMin, 1)
  assert.equal(touchMin, 24) // 6 CSS px * 4 = 24 原图 px

  // 触屏轻点抖动（仅偏移 8 原图 px，约 2 CSS px）不应误生成碎框
  assert.equal(createRectFromDrag({ x: 100, y: 100 }, { x: 108, y: 108 }, image, touchMin), undefined)
  // 有效触屏拖动可正常生成遮挡框
  assert.deepEqual(
    createRectFromDrag({ x: 100, y: 100 }, { x: 140, y: 140 }, image, touchMin),
    { x: 100, y: 100, width: 40, height: 40 },
  )

  // 显示尺寸不足 48 CSS px 的小框应切换为紧凑外置按钮样式
  assert.equal(isCompactMaskOnStage({ x: 50, y: 50, width: 120, height: 240 }, stage, image), true) // 宽 30 CSS px
  assert.equal(isCompactMaskOnStage({ x: 50, y: 50, width: 240, height: 240 }, stage, image), false) // 60×60 CSS px
})

test('照片按坐标去重，任一边变化一像素或移除照片都可撤销', () => {
  const cardPhoto = { x: 12, y: 13, width: 32, height: 48 }
  const before = { ...baseEdits, mode: 'card', cardPhoto }
  const history = createHistory()
  const same = { ...before, cardPhoto: { ...cardPhoto } }
  assert.ok(editsEqual(before, same))
  assert.equal(pushHistory(history, before, same).changed, false)
  assert.ok(editsEqual(baseEdits, { ...baseEdits, cardPhoto: undefined }))
  for (const rect of [undefined, ...Object.keys(cardPhoto).map(k => ({ ...cardPhoto, [k]: cardPhoto[k] + 1 }))]) {
    const next = { ...before, cardPhoto: rect }
    const change = pushHistory(history, before, next)
    assert.ok(change.changed)
    assert.equal(undoHistory(change.state, next).target, before)
  }
})
