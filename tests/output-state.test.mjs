import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import test from 'node:test'
import { createSession } from '../src/app/index.ts'
import { createOutput, download } from '../src/output/index.ts'
import { mask, services, source } from './fixtures.ts'

const png = () => new File(['copy'], 'copy.png', { type: 'image/png' })
const original = () => ({ mode: 'original', source, masks: [mask] })

test('即使卡片渲染器误返回原始文件，会话也不能预览或下载它', async () => {
  const session = createSession(source, 'custom', { ...services, renderAndVerify: async () => source.file })
  session.update({ ...session.editorProps().edits, mode: 'card' })
  await assert.rejects(session.preview(), /INVALID_OUTPUT/)
  assert.throws(() => download(source.file), /UNCONFIRMED_FILE/)
  session.close()
})

test('渲染计划冻结原图尺寸和矩形，卡片只传授权行，摘要对应最终文件', async () => {
  const inputs = []
  const output = createOutput(async input => {
    inputs.push(input)
    return png()
  })
  const region = { ...mask }
  const image = { ...source }
  const pending = output.preview(() => ({ mode: 'original', source: image, masks: [region] }))
  region.width = image.width = 1
  const first = await pending
  assert.deepEqual(inputs[0], original())
  assert.ok(Object.isFrozen(inputs[0].source) && Object.isFrozen(inputs[0].masks[0]))
  const row = { label: '手机号', text: '*******0268', corrected: true }
  const second = await output.preview(() => ({ mode: 'card', source, rows: [{ ...row, raw: '隐藏值' }] }))
  assert.deepEqual(inputs[1], { mode: 'card', rows: [row] })
  assert.ok(Object.isFrozen(inputs[1].rows) && Object.isFrozen(inputs[1].rows[0]))
  assert.ok(Object.isFrozen(second))
  assert.equal(second.sha256, hash('sha256', 'copy'))
  assert.equal(first.sha256, second.sha256)
  assert.ok(first.requestId < second.requestId)
  assert.throws(() => output.confirm(first), /STALE_PREVIEW/)
  assert.throws(() => output.confirm({ ...second }), /STALE_PREVIEW/)
  assert.equal(output.confirm(second), second.file)
})

test('摘要读取期间取消或重试，即使旧内容相同也不能交付旧结果', async () => {
  const reading = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const slow = png()
  slow.arrayBuffer = async () => {
    reading.resolve()
    await resume.promise
    return Blob.prototype.arrayBuffer.call(slow)
  }
  let first = true
  let signal
  const output = createOutput(async (_, active) => {
    if (first) signal = active
    return first ? slow : png()
  })
  const pending = output.preview(original)
  await reading.promise
  output.invalidate()
  assert.ok(signal.aborted)
  first = false
  const fresh = await output.preview(original)
  resume.resolve()
  await assert.rejects(pending, /STALE_PREVIEW/)
  assert.equal(output.confirm(fresh), fresh.file)
})

test('过期失败不覆盖新预览，不允许复用旧文件或交付非 PNG，可重新生成', async () => {
  const deferred = Promise.withResolvers()
  const reused = png()
  const queue = [deferred.promise, reused, reused, new File(['data'], 'image.png'), png()]
  const output = createOutput(async () => queue.shift())
  const first = output.preview(original)
  const second = await output.preview(original)
  deferred.reject(new Error('ENCODE_FAILED'))
  await assert.rejects(first, /STALE_PREVIEW/)
  assert.throws(() => download(second.file), /UNCONFIRMED_FILE/)
  const confirmed = output.confirm(second)
  await assert.rejects(output.preview(original), /INVALID_OUTPUT/)
  assert.throws(() => download(confirmed), /UNCONFIRMED_FILE/)
  await assert.rejects(output.preview(original), /INVALID_OUTPUT/)
  const retry = await output.preview(original)
  assert.notEqual(output.confirm(retry), confirmed)
})
