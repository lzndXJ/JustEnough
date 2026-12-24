import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../src/app/index.ts'
import { basicRules } from '../src/rules/index.ts'
import {
  acceptSuggestions,
  clearFieldChoice,
  clearInvalidOriginalChoices,
  correctFieldValue,
  describeRecognition,
  displayFieldText,
  getFieldChoice,
  getFieldMasks,
  hasInvalidOriginalChoice,
  hasUnlocatedOccurrence,
  isFieldEffectivelyMasked,
  knownFieldRects,
  pendingSuggestions,
  rejectSuggestion,
  setFieldVisibility,
  visibilityOptionsFor,
} from '../src/editor/fields.ts'
import { services, source } from './fixtures.ts'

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
  occurrences: [{ id: 'phone-1', rect: { x: 40, y: 50, width: 120, height: 30 } }],
}

const recipientField = {
  id: 'recipient',
  kind: 'recipient',
  value: '林晓然',
  occurrences: [{ id: 'rec-1', rect: { x: 40, y: 15, width: 80, height: 25 } }],
}

const unlocatedAddress = {
  id: 'address',
  kind: 'address',
  value: '上海市 · 示例路 28 号',
  occurrences: [
    { id: 'addr-1', rect: { x: 30, y: 90, width: 140, height: 30 } },
    { id: 'addr-2', rect: null },
  ],
}

test('建议筛选、批量采纳单次快照更新与忽略建议记录（原图排除缺坐标字段）', () => {
  const fields = [phoneField, recipientField, unlocatedAddress]
  const suggestions = [
    { id: 'phone', fieldId: 'phone', action: 'hide', reason: '隐藏手机号' },
    { id: 'recipient', fieldId: 'recipient', action: 'hide', reason: '隐藏收件人' },
    { id: 'address', fieldId: 'address', action: 'hide', reason: '隐藏地址但有一处缺坐标' },
  ]

  assert.equal(pendingSuggestions(baseEdits, suggestions, fields).length, 3)

  const afterReject = rejectSuggestion(baseEdits, suggestions[0])
  assert.deepEqual(afterReject.rejectedSuggestionIds, ['phone'])

  // 批量采纳在原图模式下只为定位完整的字段写入 hidden，缺坐标字段保留待手动核对
  const afterBatchAccept = acceptSuggestions(baseEdits, suggestions, fields)
  assert.deepEqual(afterBatchAccept.choices, [
    { fieldId: 'phone', visibility: 'hidden' },
    { fieldId: 'recipient', visibility: 'hidden' },
  ])
  assert.deepEqual(
    pendingSuggestions(afterBatchAccept, suggestions, fields).map(s => s.id),
    ['address'],
  )
})

test('原图模式仅提供 hidden 与 full，禁止写入部分脱敏；信息卡模式开放对应细粒度', () => {
  assert.deepEqual(
    visibilityOptionsFor('phone', 'original').map(o => o.value),
    ['hidden', 'full'],
  )
  assert.deepEqual(
    visibilityOptionsFor('phone', 'card').map(o => o.value),
    ['hidden', 'last_two', 'last_four', 'full'],
  )

  // 原图模式尝试写入 last_four 时直接拦截
  assert.equal(setFieldVisibility(baseEdits, phoneField, 'last_four'), baseEdits)

  // 信息卡模式允许写入细粒度并保留修正文本
  const cardEdits = { ...baseEdits, mode: 'card' }
  const corrected = correctFieldValue(cardEdits, phoneField, '139 1234 5678')
  const partial = setFieldVisibility(corrected, phoneField, 'last_four')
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

test('商品全文夹带未授权姓名时保留原有隐藏限制，联合核对通过后才解除', () => {
  const product = { ...phoneField, id: 'product', kind: 'product', value: '林晓然 同款耳机' }
  const fields = [product, recipientField]
  const hidden = setFieldVisibility({ ...baseEdits, mode: 'card' }, product, 'hidden', fields)
  const blocked = setFieldVisibility(hidden, product, 'full', fields)
  assert.throws(() => basicRules.resolve({ fields, edits: blocked }), /REVIEW_FIELD/)
  assert.equal(blocked.cardLimits.get(product.id)?.visibility, 'hidden')
  for (const before of [hidden, blocked]) {
    const allowed = setFieldVisibility(before, recipientField, 'full', fields)
    assert.deepEqual(basicRules.resolve({ fields, edits: allowed }).rows.map(row => row.text), [recipientField.value])
    assert.equal(allowed.cardLimits.get(product.id)?.visibility, 'hidden')
    const shown = setFieldVisibility(allowed, product, 'full', fields)
    assert.ok(!shown.cardLimits.has(product.id))
    assert.deepEqual(basicRules.resolve({ fields, edits: shown }).rows.map(row => row.text), [product.value, recipientField.value])
  }
})

test('没有手选上限时，勾选收件人也不能激活先前被拦截的商品全文', () => {
  const product = { ...phoneField, id: 'product', kind: 'product', value: '林晓然 同款耳机' }
  const fields = [product, recipientField]
  const blocked = setFieldVisibility({ ...baseEdits, mode: 'card' }, product, 'full', fields)
  assert.throws(() => basicRules.resolve({ fields, edits: blocked }), /REVIEW_FIELD/)
  const allowed = setFieldVisibility(blocked, recipientField, 'full', fields)
  assert.deepEqual(basicRules.resolve({ fields, edits: allowed }).rows.map(row => row.text), [recipientField.value])
})

test('修正字段文本后必须撤回旧公开许可并重置为 hidden，恢复原值时移除可选键', () => {
  const allowed = setFieldVisibility(baseEdits, phoneField, 'full')
  assert.equal(getFieldChoice(allowed.choices, 'phone').visibility, 'full')

  const edited = correctFieldValue(allowed, phoneField, '  136 8888 9999  ')
  assert.deepEqual(getFieldChoice(edited.choices, 'phone'), {
    fieldId: 'phone',
    visibility: 'hidden',
    correctedValue: '136 8888 9999',
  })

  const cardAllowed = setFieldVisibility({ ...edited, mode: 'card' }, phoneField, 'last_four')
  const restored = correctFieldValue(cardAllowed, phoneField, '138 0000 0268')
  const restoredChoice = getFieldChoice(restored.choices, 'phone')
  assert.deepEqual(restoredChoice, { fieldId: 'phone', visibility: 'hidden' })
  assert.equal('correctedValue' in restoredChoice, false)
})

test('原图模式拦截缺坐标字段的隐藏与修正写入，清除无效选择后保留手动框并可正常预览', async () => {
  assert.equal(getFieldMasks(phoneField)?.length, 1)
  assert.equal(getFieldMasks(unlocatedAddress), null)
  assert.equal(hasUnlocatedOccurrence(unlocatedAddress), true)
  assert.equal(knownFieldRects(unlocatedAddress).length, 1)

  // 原图模式对缺坐标字段执行隐藏或修正均被拒绝，不得写入会导致 REVIEW_FIELD 的 hidden
  assert.equal(setFieldVisibility(baseEdits, unlocatedAddress, 'hidden'), baseEdits)
  assert.equal(correctFieldValue(baseEdits, unlocatedAddress, '上海市新地址'), baseEdits)

  // 若历史状态残留了缺坐标字段的 hidden 选择，不得标为有效遮挡，且清除后保留手动框并能正常预览
  const manualMask = { id: 'manual-1', x: 10, y: 10, width: 60, height: 30 }
  const session = createSession(source, 'public_post', {
    ...services,
    rules: basicRules,
    recognizer: { async recognize() { return [unlocatedAddress] } },
  })
  await session.recognize()

  const dirtyEdits = {
    ...session.editorProps().edits,
    masks: [manualMask],
    choices: [{ fieldId: 'address', visibility: 'hidden' }],
  }
  assert.equal(isFieldEffectivelyMasked(unlocatedAddress, dirtyEdits), false)
  assert.equal(hasInvalidOriginalChoice(unlocatedAddress, dirtyEdits), true)
  session.update(dirtyEdits)
  await assert.rejects(session.preview(), /REVIEW_FIELD/)

  // 清除无效选择（单个或批量）后手动框完好保留，预览恢复成功
  const cleanedSingle = clearFieldChoice(dirtyEdits, 'address')
  assert.deepEqual(cleanedSingle.masks, [manualMask])
  const cleanedAll = clearInvalidOriginalChoices(dirtyEdits, [unlocatedAddress])
  assert.deepEqual(cleanedAll.masks, [manualMask])
  assert.deepEqual(cleanedAll.choices, [])

  session.update(cleanedAll)
  const shown = await session.preview()
  assert.ok(shown.file.size > 0)
  assert.deepEqual(session.editorProps().edits.masks, [manualMask])
  session.close()

  assert.equal(describeRecognition('loading', 0).tone, 'loading')
  assert.equal(describeRecognition('ready', 4, true).tone, 'ready')
  assert.equal(describeRecognition('ready', 0, false).tone, 'muted')
  assert.equal(describeRecognition('unavailable', 0).tone, 'muted')
  assert.equal(describeRecognition('idle', 0).tone, 'muted')
})

test('重识别没有字段时可清理上批选择，并保留手动框', () => {
  const masks = [{ id: 'manual-1', ...phoneField.occurrences[0].rect }]
  const stale = { ...baseEdits, masks, choices: [{ fieldId: phoneField.id, visibility: 'hidden' }] }
  assert.deepEqual(clearInvalidOriginalChoices(stale, []), { ...baseEdits, masks })
})
