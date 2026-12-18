import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../src/app/index.ts'
import { createJustEnough } from '../src/host/index.ts'
import { address, mask, services, source } from './fixtures.ts'
import { simulateManualFlow } from './manual-flow.ts'

const start = (overrides = {}) => createSession(source, 'public_post', { ...services, ...overrides })
const draw = session => session.update({ ...session.editorProps().edits, masks: [mask] })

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
