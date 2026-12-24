import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../src/app/index.ts'
import { chooseFields, fieldRows } from '../src/editor/fieldState.ts'
import { createJustEnough } from '../src/host/index.ts'
import { download } from '../src/output/index.ts'
import { applyCardPurpose, basicRules, changeMode, setFieldVisibility } from '../src/rules/index.ts'
import { address, mask, services, source } from './fixtures.ts'
import { simulateManualFlow } from './manual-flow.ts'

const start = (overrides = {}) => createSession(source, 'public_post', { ...services, ...overrides })
const draw = session => session.update({ ...session.editorProps().edits, masks: [mask] })
const enterCard = session => {
  const props = session.editorProps()
  session.update(applyCardPurpose({ ...props, edits: changeMode(props, 'card') }, new Set()))
}

test('从选图、编辑、生成到下载，交付的对象就是用户预览的副本', async () => {
  const downloads = []
  const shown = await simulateManualFlow(
    source.file, async file => ({ ...source, file }), services, file => downloads.push(file),
  )
  assert.equal(downloads.length, 1)
  assert.equal(downloads[0], shown)
  assert.notEqual(downloads[0], source.file)
})

test('手动编辑独立运行，确认和预览使用同一文件，不能重复确认', async () => {
  const session = start({
    recognizer: undefined,
    async renderAndVerify(input) {
      assert.equal(input.mode, 'original')
      assert.deepEqual(input.masks, [mask])
      return services.renderAndVerify(input)
    },
  })
  draw(session)
  const shown = await session.preview()
  assert.notEqual(shown.file, source.file)
  assert.equal(session.confirm(shown), shown.file)
  assert.throws(() => session.confirm(shown), /STALE_PREVIEW/)
})

test('补画遮挡、返回编辑、换用途都使旧预览失效', async () => {
  const session = start()
  const edits = session.editorProps().edits
  for (const change of [() => draw(session), session.backToEdit, () => session.changePurpose('custom')]) {
    const shown = await session.preview()
    change()
    assert.throws(() => session.confirm(shown), /STALE_PREVIEW/)
  }
  assert.deepEqual(session.editorProps().edits.masks, [mask])
  session.update({ ...edits, choices: [{ fieldId: address.id, visibility: 'full' }] })
  session.changePurpose('customer_support')
  assert.equal(session.editorProps().edits.choices[0].visibility, 'hidden')
})

test('相同编辑连续生成两次，先发起的迟到结果不能替代当前预览', async () => {
  const slow = Promise.withResolvers()
  let first = true
  const session = start({
    renderAndVerify(input) {
      if (!first) return services.renderAndVerify(input)
      first = false
      return slow.promise
    },
  })
  const older = session.preview()
  const current = await session.preview()
  slow.resolve(await services.renderAndVerify({ mode: 'original', source, masks: [] }))
  await assert.rejects(older, /STALE_PREVIEW/)
  assert.equal(session.confirm(current), current.file)
})

test('OCR 失败仍可手动预览，重试成功不会覆盖手动画框', async () => {
  const retry = Promise.withResolvers()
  let first = true
  const session = start({ recognizer: { async recognize() {
    if (!first) return retry.promise
    first = false
    throw new Error('unavailable')
  } } })
  await session.recognize()
  assert.equal(session.editorProps().recognition, 'unavailable')
  const pending = session.recognize()
  draw(session)
  const shown = await session.preview()
  retry.resolve([address])
  await pending
  assert.equal(session.editorProps().suggestions.length, 1)
  assert.deepEqual(session.editorProps().edits.masks, [mask])
  assert.throws(() => session.confirm(shown), /STALE_PREVIEW/)
})

test('整图识别中凭局部字段进入卡片，迟到结果只给原图补当前用途的保护', async () => {
  const full = Promise.withResolvers()
  const local = Promise.withResolvers()
  let fullCalls = 0
  let regionCalls = 0
  const session = createSession(source, 'recommend', {
    ...services, rules: basicRules,
    recognizer: {
      recognize() {
        fullCalls++
        return full.promise
      },
      async recognizeRegion(_image, rect, sourceMaskId) {
        regionCalls++
        return [{
          id: 'mask-ocr-phone', kind: 'phone', value: '13800000268', sourceMaskId,
          occurrences: [{ id: 'local', rect, sourceMaskId }],
        }]
      },
    },
    onAsyncUpdate: local.resolve,
  })
  const pending = session.recognize()
  draw(session)
  await local.promise
  assert.equal(session.editorProps().recognition, 'loading')
  enterCard(session)
  session.update(setFieldVisibility(session.editorProps(), 'mask-ocr-phone', 'last_four'))
  const shown = await session.preview()
  const shipping = { x: 40, y: 200, width: 300, height: 32 }
  full.resolve([
    { ...address, occurrences: [{ id: 'shipping', rect: shipping }] },
    { id: 'price', kind: 'price', value: '¥649', occurrences: [{ id: 'cost', rect: { ...shipping, y: 320 } }] },
  ])
  await pending
  assert.throws(() => session.confirm(shown), /STALE_PREVIEW/)
  assert.deepEqual(basicRules.resolve(session.editorProps()).rows.map(r => r.text), ['*******0268'])
  session.update(changeMode(session.editorProps(), 'original'))
  assert.deepEqual(session.editorProps().edits.masks, [mask])
  const protectedAreas = basicRules.resolve(session.editorProps()).extraMasks
  assert.ok(protectedAreas.some(rect => rect.y === shipping.y))
  assert.ok(!protectedAreas.some(rect => rect.y === 320))
  assert.equal(fullCalls, 1)
  assert.equal(regionCalls, 1)
  session.close()
})

for (const phase of ['原图', '信息卡']) {
  test('局部识别在' + phase + '完成后，重复金额撤回旧保留决定，其他字段不受影响', async () => {
    const rects = [106, 420].map(y => ({ x: 80, y, width: 100, height: 20 }))
    const price = {
      id: 'price', kind: 'price', value: '¥649.00',
      occurrences: rects.map((rect, i) => ({ id: 'cost-' + i, rect })),
    }
    const shipping = { ...address, occurrences: [{ id: 'shipping', rect: { ...rects[0], y: 600 } }] }
    const local = Promise.withResolvers()
    const updated = Promise.withResolvers()
    let output
    const session = createSession(source, 'recommend', {
      rules: basicRules,
      recognizer: { recognize: async () => [price, shipping], recognizeRegion: () => local.promise },
      onAsyncUpdate: updated.resolve,
      renderAndVerify(input) {
        output = input
        return services.renderAndVerify(input)
      },
    })
    await session.recognize()
    enterCard(session)
    session.update(setFieldVisibility(session.editorProps(), price.id, 'price_band'))
    session.update(changeMode(session.editorProps(), 'original'))
    const original = session.editorProps()
    session.update(chooseFields(original.edits, fieldRows(original), false))
    assert.deepEqual(session.editorProps().edits.rejectedSuggestionIds, [price.id, shipping.id])
    draw(session)
    if (phase === '信息卡') enterCard(session)
    local.resolve([{
      ...price, id: 'mask-ocr-manual-1-1', sourceMaskId: mask.id,
      occurrences: [{ id: 'local', rect: rects[0], sourceMaskId: mask.id }],
    }])
    await updated.promise
    if (phase === '原图') enterCard(session)
    await assert.rejects(session.preview(), /EMPTY_CARD/)
    session.update(changeMode(session.editorProps(), 'original'))
    const state = session.editorProps()
    assert.deepEqual(state.edits.rejectedSuggestionIds, [shipping.id])
    assert.ok(!state.edits.choices.some(c => c.fieldId === price.id && c.visibility === 'full'))
    assert.deepEqual(fieldRows(state).map(row => [row.hidden, row.kept]), [[true, false], [false, true]])
    await session.preview()
    assert.deepEqual(output.masks, [mask, ...rects])

    // 来源核对后仍可只对当前用途重新保留金额，独立手动框继续生效。
    session.update(chooseFields(state.edits, [fieldRows(state)[0]], false))
    await session.preview()
    assert.deepEqual(output.masks, [mask])
    enterCard(session)
    await assert.rejects(session.preview(), /EMPTY_CARD/)
    session.update(setFieldVisibility(session.editorProps(), price.id, 'price_band'))
    assert.deepEqual(basicRules.resolve(session.editorProps()).rows.map(row => row.text), ['约 600–700 元'])
    session.close()
  })
}

test('在卡片内重新识别，保留原图旧遮挡像素，同 ID 新号码不能继承卡片许可', async () => {
  const position = { x: 50, y: 300, width: 170, height: 30 }
  const phone = {
    id: 'phone', kind: 'phone', value: '13800000268', occurrences: [{ id: 'first', rect: position }],
  }
  let batch = [phone]
  const session = createSession(source, 'custom', {
    ...services, rules: basicRules, recognizer: { recognize: async () => batch },
  })
  await session.recognize()
  draw(session)
  session.update(setFieldVisibility(session.editorProps(), phone.id, 'hidden'))
  enterCard(session)
  session.update(setFieldVisibility(session.editorProps(), phone.id, 'full'))
  const shown = await session.preview()
  batch = [{ ...phone, value: '13900001234', occurrences: [{ id: 'first', rect: { ...position, y: 600 } }] }]
  await session.recognize()
  assert.throws(() => session.confirm(shown), /STALE_PREVIEW/)
  await assert.rejects(session.preview(), /EMPTY_CARD/)
  session.update(changeMode(session.editorProps(), 'original'))
  const { edits } = session.editorProps()
  assert.deepEqual(edits.masks[0], mask)
  assert.deepEqual(edits.masks.slice(1).map(({ id, ...rect }) => rect), [position])
  assert.deepEqual(edits.choices, [])
  enterCard(session)
  await assert.rejects(session.preview(), /EMPTY_CARD/)
  session.close()
})

test('往返模式即使恢复相同编辑也不能交付旧确认，换图不继承卡片授权', async () => {
  const first = start({ rules: basicRules })
  await first.recognize()
  first.update(setFieldVisibility(first.editorProps(), address.id, 'hidden'))
  const confirmed = first.confirm(await first.preview())
  enterCard(first)
  assert.throws(() => download(confirmed), /UNCONFIRMED_FILE/)
  first.update(setFieldVisibility(first.editorProps(), address.id, 'full'))
  const old = await first.preview()
  first.update(changeMode(first.editorProps(), 'original'))
  enterCard(first)
  const latest = await first.preview()
  assert.equal(latest.sha256, old.sha256)
  assert.throws(() => first.confirm(old), /STALE_PREVIEW/)
  first.close()
  const next = createSession({ ...source, file: new File(['new'], 'new.png') }, 'public_post', {
    ...services, rules: basicRules,
  })
  await next.recognize()
  enterCard(next)
  assert.throws(() => next.confirm(latest), /STALE_PREVIEW/)
  await assert.rejects(next.preview(), /EMPTY_CARD/)
  next.close()
})

test('信息卡只传获准的行给输出模块，不附原图和 OCR 数据', async () => {
  const session = start({ async renderAndVerify(input) {
    assert.deepEqual(Object.keys(input).sort(), ['mode', 'rows'])
    assert.equal(input.mode, 'card')
    assert.ok(!JSON.stringify(input).includes(address.value))
    return services.renderAndVerify(input)
  } })
  await session.recognize()
  session.update({ ...session.editorProps().edits, mode: 'card' })
  await session.preview()
})

test('拒绝原图和空副本，关闭后不再接收生成结果', async () => {
  for (const file of [source.file, new File([], 'empty.png')]) {
    await assert.rejects(start({ renderAndVerify: async () => file }).preview(), /INVALID_OUTPUT/)
  }
  const session = start()
  const pending = session.preview()
  session.close()
  await assert.rejects(pending, /STALE_PREVIEW/)
  await assert.rejects(session.preview(), /SESSION_CLOSED/)
})

test('同一宿主实例拒绝并发打开，确认只返回处理文件', async () => {
  const session = start()
  const shown = await session.preview()
  const host = createJustEnough(async () => ({
    status: 'confirmed', file: session.confirm(shown), debug: source,
  }))
  const options = { image: source.file, suggestedPurpose: 'customer_support' }
  const first = host.open(options)
  assert.equal((await host.open(options)).code, 'BUSY')
  assert.deepEqual(await first, { status: 'confirmed', file: shown.file })
})

test('宿主拒绝缺少明确确认的副本，仍允许下一次正常确认', async () => {
  const session = start()
  const shown = await session.preview()
  const options = { image: source.file }
  let result
  const host = createJustEnough(async () => result)
  for (result of [
    { status: 'pending', file: shown.file },
    { file: shown.file },
    { status: 'confirmed', file: new File([], 'empty.png') },
    { status: 'confirmed', file: new Blob(['copy']) },
  ]) {
    const rejected = await host.open(options)
    assert.equal(rejected.status, 'error')
    assert.equal(rejected.code, 'PROCESSING_FAILED')
    assert.ok(!('file' in rejected))
  }
  result = { status: 'confirmed', file: session.confirm(shown) }
  const confirmed = await host.open(options)
  assert.equal(confirmed.status, 'confirmed')
  assert.equal(confirmed.file, shown.file)
})

test('宿主只返回约定的错误码和安全提示', async () => {
  for (const code of ['INVALID_IMAGE', 'BUSY', 'PROCESSING_FAILED', address.value]) {
    const host = createJustEnough(async () => ({ status: 'error', code, message: address.value, file: source.file }))
    const result = await host.open({ image: source.file })
    assert.equal(result.status, 'error')
    assert.equal(result.code, code === address.value ? 'PROCESSING_FAILED' : code)
    assert.ok(result.message && !result.message.includes(address.value))
    assert.ok(!('file' in result))
  }
})

test('取消和错误都不带文件或异常原文，结束后可再次打开', async () => {
  let attempt = 0
  const host = createJustEnough(async () => {
    if (attempt++ === 0) return { status: 'cancelled', file: source.file }
    throw new Error(address.value)
  })
  const options = { image: source.file }
  assert.deepEqual(await host.open(options), { status: 'cancelled' })
  const result = await host.open(options)
  assert.equal(result.code, 'PROCESSING_FAILED')
  assert.ok(!('file' in result))
  assert.ok(!result.message.includes(address.value))
})

test('撤销到相同内容也不能复用旧确认，规则执行失败保留编辑', async () => {
  let fail = false
  const session = start({
    rules: {
      ...services.rules,
      resolve(context) {
        if (fail) throw new Error('CHECK_FAILED')
        return services.rules.resolve(context)
      },
    },
  })
  const before = session.editorProps().edits
  const first = await session.preview()
  draw(session)
  session.update(before)
  assert.throws(() => session.confirm(first), /STALE_PREVIEW/)
  const second = await session.preview()
  fail = true
  await assert.rejects(session.preview(), /CHECK_FAILED/)
  assert.equal(session.editorProps().edits, before)
  assert.throws(() => session.confirm(second), /STALE_PREVIEW/)
})

test('宿主无法把原始输入作为确认结果退回', async () => {
  const host = createJustEnough(async ({ image }) => ({ status: 'confirmed', file: image }))
  const result = await host.open({ image: source.file })
  assert.equal(result.code, 'PROCESSING_FAILED')
  assert.ok(!('file' in result))
})
