import assert from 'node:assert/strict'
import test from 'node:test'
import { createSession } from '../src/app/index.ts'
import { applyCardPurpose, basicRules, changeMode, getPurposeAdvice } from '../src/rules/index.ts'
import { address, services, source } from './fixtures.ts'

const phone = {
  id: 'phone',
  kind: 'phone',
  value: '13800000268',
  occurrences: [{ id: 'p-1', rect: { x: 20, y: 80, width: 120, height: 24 } }],
}
const price = {
  id: 'price',
  kind: 'price',
  value: '¥649.00',
  occurrences: [{ id: 'pr-1', rect: { x: 20, y: 120, width: 80, height: 24 } }],
}
const product = {
  id: 'product',
  kind: 'product',
  value: 'H7 无线降噪耳机',
  occurrences: [{ id: 'pd-1', rect: { x: 20, y: 160, width: 140, height: 24 } }],
}

test('自定义遮挡模板按用户勾选的字段类型生成自动遮挡建议，未选类型不自动遮挡', () => {
  const tpl = { id: 'tpl-social', name: '发小红书晒图', hideKinds: ['phone', 'price'] }
  assert.equal(getPurposeAdvice('custom', 'phone', tpl), 'hide')
  assert.equal(getPurposeAdvice('custom', 'price', tpl), 'hide')
  assert.equal(getPurposeAdvice('custom', 'address', tpl), 'keep')
  assert.equal(getPurposeAdvice('custom', 'phone'), 'custom')

  const edits = { mode: 'original', masks: [], choices: [], cardOrder: [], rejectedSuggestionIds: [] }
  const suggestions = basicRules.suggest({
    purpose: 'custom',
    customTemplate: tpl,
    fields: [address, phone, price, product],
    edits,
  })
  assert.deepEqual(
    suggestions.map(item => [item.fieldId, item.action]),
    [['phone', 'hide'], ['price', 'hide']],
  )
})

test('自定义模板切到信息卡仅自动勾选未遮挡的安全字段，绝不自动勾选收件人/手机号/地址', () => {
  const tpl = { id: 'tpl-minimal', name: '仅隐藏价格', hideKinds: ['price'] }
  const cardEdits = { mode: 'card', masks: [], choices: [], cardOrder: [], rejectedSuggestionIds: [] }
  const next = applyCardPurpose(
    { purpose: 'custom', customTemplate: tpl, fields: [address, phone, price, product], edits: cardEdits },
    new Set(),
  )
  assert.deepEqual(next.choices, [{ fieldId: 'product', visibility: 'full', automatic: true }])
})

test('会话切换不同自定义模板会撤回旧公开许可、使旧预览失效并刷新遮挡建议', async () => {
  const tplA = { id: 'tpl-a', name: '模板A', hideKinds: ['phone'] }
  const tplB = { id: 'tpl-b', name: '模板B', hideKinds: ['price'] }
  const session = createSession(
    source,
    'custom',
    { ...services, rules: basicRules, recognizer: { async recognize() { return [phone, price, product] } } },
    tplA,
  )
  await session.recognize()
  assert.deepEqual(session.editorProps().suggestions.map(s => s.fieldId), ['phone'])

  session.update({ ...session.editorProps().edits, choices: [{ fieldId: 'product', visibility: 'full' }] })
  const shown = await session.preview()

  session.changePurpose('custom', tplB)
  assert.throws(() => session.confirm(shown), /STALE_PREVIEW/)
  assert.deepEqual(session.editorProps().edits.choices, [{ fieldId: 'product', visibility: 'hidden', automatic: true }])
  assert.deepEqual(session.editorProps().suggestions.map(s => s.fieldId), ['price'])

  // 切换到信息卡后仍按当前自定义模板过滤
  session.update(changeMode(session.editorProps(), 'card'))
  const cardNext = applyCardPurpose(session.editorProps(), new Set())
  assert.deepEqual(cardNext.choices, [{ fieldId: 'product', visibility: 'full', automatic: true }])
  session.update(cardNext)
  session.update(changeMode(session.editorProps(), 'original'))
  assert.deepEqual(basicRules.resolve(session.editorProps()).extraMasks, [product.occurrences[0].rect])
  session.close()
})
