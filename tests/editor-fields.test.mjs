import test from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptSuggestions,
  correctFieldValue,
  describeRecognition,
  displayFieldText,
  getFieldChoice,
  hasUnlocatedOccurrence,
  knownFieldRects,
  pendingSuggestions,
  rejectSuggestion,
  setFieldVisibility,
  visibilityOptionsFor,
} from '../src/editor/fields.ts'

const baseEdits = {
  mode: 'original',
  masks: [],
  choices: [],
  cardOrder: [],
  rejectedSuggestionIds: [],
}

const phoneField = {
  id: 'phone',
  kind: 'phone',
  value: '138 0000 0268',
  occurrences: [{ id: 'phone-1', rect: { x: 316, y: 586, width: 250, height: 60 } }],
}

const unlocatedAddress = {
  id: 'address',
  kind: 'address',
  value: '上海市 · 示例路 28 号',
  occurrences: [
    { id: 'addr-1', rect: { x: 316, y: 680, width: 422, height: 60 } },
    { id: 'addr-2', rect: null },
  ],
}

test('建议筛选、批量采纳单次快照更新与忽略建议记录', () => {
  const suggestions = [
    { id: 'phone', fieldId: 'phone', action: 'hide', reason: '隐藏手机号' },
    { id: 'recipient', fieldId: 'recipient', action: 'hide', reason: '隐藏收件人' },
    { id: 'address', fieldId: 'address', action: 'review', reason: '需人工核对位置' },
  ]

  assert.equal(pendingSuggestions(baseEdits, suggestions).length, 3)

  // 忽略一条建议后不再出现在待处理建议中
  const afterReject = rejectSuggestion(baseEdits, suggestions[0])
  assert.deepEqual(afterReject.rejectedSuggestionIds, ['phone'])
  assert.deepEqual(
    pendingSuggestions(afterReject, suggestions).map(s => s.id),
    ['recipient', 'address'],
  )

  // 批量采纳只对 hide 建议一次性写入 hidden，review 建议仍保留提醒用户核对
  const afterBatchAccept = acceptSuggestions(baseEdits, suggestions)
  assert.deepEqual(afterBatchAccept.choices, [
    { fieldId: 'phone', visibility: 'hidden' },
    { fieldId: 'recipient', visibility: 'hidden' },
  ])
  assert.deepEqual(
    pendingSuggestions(afterBatchAccept, suggestions).map(s => s.id),
    ['address'],
  )
})

test('字段可见范围选项符合字段类型，且切换可见性保留已有修正值', () => {
  assert.deepEqual(
    visibilityOptionsFor('phone').map(o => o.value),
    ['hidden', 'last_four', 'full'],
  )
  assert.deepEqual(
    visibilityOptionsFor('order_id').map(o => o.value),
    ['hidden', 'full'],
  )

  const corrected = correctFieldValue(baseEdits, phoneField, '139 1234 5678')
  const partial = setFieldVisibility(corrected, 'phone', 'last_four')
  const choice = getFieldChoice(partial.choices, 'phone')
  assert.deepEqual(choice, {
    fieldId: 'phone',
    visibility: 'last_four',
    correctedValue: '139 1234 5678',
  })
  assert.deepEqual(displayFieldText(phoneField, choice), {
    text: '139 1234 5678',
    corrected: true,
  })
})

test('修正字段文本后必须撤回旧公开许可并重置为 hidden，恢复原值时移除可选键', () => {
  // 用户先明确允许完整显示手机号
  const allowed = setFieldVisibility(baseEdits, 'phone', 'full')
  assert.equal(getFieldChoice(allowed.choices, 'phone').visibility, 'full')

  // 随后修改文本：旧 full 许可不得沿用，必须自动回退为 hidden
  const edited = correctFieldValue(allowed, phoneField, '  136 8888 9999  ')
  const editedChoice = getFieldChoice(edited.choices, 'phone')
  assert.deepEqual(editedChoice, {
    fieldId: 'phone',
    visibility: 'hidden',
    correctedValue: '136 8888 9999',
  })

  // 用户再次允许显示，然后改回原始识别文本：仍重置为 hidden，且不保留 undefined 的 correctedValue 键
  const allowedAgain = setFieldVisibility(edited, 'phone', 'last_four')
  const restored = correctFieldValue(allowedAgain, phoneField, '138 0000 0268')
  const restoredChoice = getFieldChoice(restored.choices, 'phone')
  assert.deepEqual(restoredChoice, { fieldId: 'phone', visibility: 'hidden' })
  assert.equal('correctedValue' in restoredChoice, false)
})

test('坐标缺失检测与识别状态文案覆盖全部状态分支', () => {
  assert.equal(hasUnlocatedOccurrence(phoneField), false)
  assert.equal(hasUnlocatedOccurrence(unlocatedAddress), true)
  assert.equal(knownFieldRects(unlocatedAddress).length, 1)

  assert.equal(describeRecognition('loading', 0).tone, 'loading')
  assert.equal(describeRecognition('ready', 4, true).tone, 'ready')
  assert.equal(describeRecognition('ready', 0, false).tone, 'muted')
  assert.equal(describeRecognition('unavailable', 0).tone, 'muted')
  assert.equal(describeRecognition('idle', 0).tone, 'muted')
})
