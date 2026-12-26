import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { decodeFrame } from '../src/app/android.ts'
import { androidOcrPort, createAndroidRecognizer, prepareAndroidOcr } from '../src/app/androidOcr.ts'
import { createSession } from '../src/app/index.ts'
import { tesseractRecognizer } from '../src/ocr/index.ts'
import { mask, services, source } from './fixtures.ts'

const words = ['手机号 13900003742', '实付 ¥19.92', '实付 ¥19.92', '订单号 8374701250001'].map((text, i) => ({
  text, confidence: i === 3 ? 72 : 96, bbox: { x0: 70, x1: 370, y0: 90 + i * 110, y1: 120 + i * 110 },
}))
const result = { type: 'result', width: source.width, height: source.height, words }
const ack = { type: 'ack', offset: 0, binary: true }

function harness() {
  const commands = []
  const chunks = []
  const stages = []
  const port = {
    onmessage: null,
    postMessage(data) {
      if (typeof data === 'string' && !data.startsWith('B:')) commands.push(JSON.parse(data))
      else chunks.push(data)
    },
  }
  const recognizer = createAndroidRecognizer(port, stage => stages.push(stage))
  function send(message) {
    port.onmessage?.({ data: JSON.stringify({ id: commands.findLast(c => c.type === 'start').id, ...message }) })
  }
  const run = (image = source, signal = new AbortController().signal) => recognizer.recognize(image, signal)
  return { port, commands, chunks, stages, send, run, recognizer }
}

test('独立端口仅供 Android 同源主框架。预热和释放不携带图片，缺少端口时保留旧流程', t => {
  assert.equal(androidOcrPort(), undefined)
  const { port, commands } = harness()
  const win = { JustEnoughOcr: port }
  t.after(() => {
    delete globalThis.window
    delete globalThis.location
  })
  globalThis.window = win
  globalThis.location = { origin: 'https://appassets.androidplatform.net' }
  assert.equal(androidOcrPort(), undefined)
  win.top = win
  assert.equal(androidOcrPort(), port)
  prepareAndroidOcr('warmup')
  prepareAndroidOcr('release')
  assert.deepEqual(commands, [{ type: 'warmup', id: 0 }, { type: 'release', id: 0 }])
  location.origin = 'https://example.invalid'
  assert.equal(androidOcrPort(), undefined)
  location.origin = 'https://appassets.androidplatform.net'
  delete win.JustEnoughOcr
  assert.equal(androidOcrPort(), undefined)
})

for (const binary of [true, false]) {
  test((binary ? '二进制' : '兼容字符串') + '逐片确认，复用布局和字段规则并保留低置信度及重复位置', async t => {
    const fallback = t.mock.method(tesseractRecognizer, 'recognize', async () => [])
    const log = t.mock.method(console, 'debug', () => {})
    const { commands, chunks, stages, send, run, port } = harness()
    const bytes = Uint8Array.from({ length: 512 * 1024 + 9 }, (_, index) => index % 251)
    const file = new File([bytes], 'private.png')
    const pending = run({ ...source, file })
    const id = commands[0].id
    assert.deepEqual(commands, [{ type: 'start', id, size: file.size, width: source.width, height: source.height }])
    assert.equal(chunks.length, 0)
    for (let offset = 0; offset < file.size; offset += 256 * 1024) {
      send({ type: 'ack', binary, offset })
      await setImmediate()
      assert.equal(chunks.length, 1)
      const data = chunks.shift()
      if (!binary) assert.match(data, /^B:/)
      const frame = binary ? data : decodeFrame(data)
      assert.equal(new DataView(frame).getInt32(0), id)
      assert.equal(new DataView(frame).getInt32(4), offset)
      assert.deepEqual(new Uint8Array(frame, 8), bytes.subarray(offset, offset + 256 * 1024))
    }
    send({ type: 'progress', stage: 'detect', part: 1, total: 2 })
    send({ type: 'progress', stage: 'recognize', part: 2, total: 2 })
    send({ ...result, metrics: { nativeMs: 9, boxes: 4 } })
    const fields = await pending
    assert.equal(port.onmessage, null)
    assert.equal(fallback.mock.callCount(), 0)
    assert.equal(log.mock.callCount(), 0)
    assert.deepEqual(stages, [
      '正在准备识别引擎', '正在检测订单文字 · 第 1 / 2 部分', '正在识别文字内容 · 第 2 / 2 部分', '正在分析隐私信息',
    ])
    assert.deepEqual(fields.map(f => f.kind), ['phone', 'price', 'order_id'])
    assert.deepEqual(fields[1].occurrences.map(o => o.rect.y), [195, 305])
    assert.equal(fields[2].needsTextReview, true)
  })
}

test('拒绝尺寸错误、错位框、坏帧、未经确认的数据和显式取消，不能交付部分结果或静默重跑', async t => {
  const fallback = t.mock.method(tesseractRecognizer, 'recognize', async () => [])
  for (const message of [
    { type: 'error', code: 'INVALID_SIZE' },
    { type: 'error', code: 'CANCELLED' },
    { type: 'error', code: 'UNKNOWN' },
    { ...result, width: source.height },
    { ...result, height: source.width },
    { ...result, words: [words[0], { ...words[1], confidence: 101 }] },
    { ...result, words: [{ ...words[0], confidence: null }] },
    { ...result, words: [{ ...words[0], text: 'bad\ntext' }] },
    { ...result, words: [{ ...words[0], uncertain: 'false' }] },
    ...[{ x0: -1 }, { x1: 1000 }, { y1: null }, { y1: 90 }].map(changes => ({
      ...result, words: [{ ...words[0], bbox: { ...words[0].bbox, ...changes } }],
    })),
    { type: 'progress', stage: 'detect', part: 4, total: 3 },
    { ...ack, offset: 1 },
  ]) {
    const { run, send, port } = harness()
    const pending = run()
    send(ack)
    await setImmediate()
    send(message)
    await assert.rejects(pending, /INVALID_SIZE|REVIEW_FIELD|OCR_CANCELLED/)
    assert.equal(port.onmessage, null)
  }
  const { run, send } = harness()
  const premature = run()
  send(result)
  await assert.rejects(premature, /REVIEW_FIELD/)
  assert.equal(fallback.mock.callCount(), 0)
})

test('原生不可用或无有效字段时仅回退一次 Tesseract，取消与 45 秒时限贯穿两种引擎', async t => {
  const deadline = new AbortController()
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal)
  const fallback = t.mock.method(tesseractRecognizer, 'recognize', async () => [])
  for (const message of [
    { type: 'error', code: 'UNAVAILABLE' },
    { ...result, words: [] },
    { ...result, words: [{ ...words[0], text: '无关' }] },
  ]) {
    const { run, send, stages } = harness()
    const pending = run()
    send(ack)
    await setImmediate()
    send(message)
    assert.deepEqual(await pending, [])
    assert.equal(stages.at(-1), '正在使用备用引擎识别')
  }
  const { run, port } = harness()
  port.postMessage = () => { throw Error('disconnected') }
  assert.deepEqual(await run(), [])
  assert.equal(fallback.mock.callCount(), 4)
  const controller = new AbortController()
  fallback.mock.mockImplementation(async (_, stop) => {
    await new Promise(resolve => stop.addEventListener('abort', resolve, { once: true }))
    return []
  })
  for (const end of [controller, deadline]) {
    const current = harness()
    const pending = current.run(source, end === controller ? controller.signal : undefined)
    current.send({ type: 'error', code: 'UNAVAILABLE' })
    await setImmediate()
    end.abort()
    await assert.rejects(pending, { name: 'AbortError' })
  }
  assert.equal(timeout.mock.callCount(), 6)
  for (const call of timeout.mock.calls) assert.deepEqual(call.arguments, [45_000])
})

test('取消、切图、并发和迟到消息隔离。取消正在读取的分片后不再发图片', async () => {
  const { run, send, commands, chunks, stages, port } = harness()
  const before = run()
  const old = commands[0].id
  send(ack)
  const next = createAndroidRecognizer(port, stage => stages.push(stage)).recognize(source, new AbortController().signal)
  await assert.rejects(before, { name: 'AbortError' })
  assert.deepEqual(commands[1], { type: 'cancel', id: old })
  assert.ok(commands[2].id > old)
  send({ ...result, id: old })
  send({ type: 'progress', id: old, stage: 'detect', part: 1, total: 1 })
  await setImmediate()
  assert.equal(chunks.length, 0)
  assert.equal(stages.length, 2)
  send(ack)
  await setImmediate()
  send(result)
  assert.equal((await next).length, 3)
  assert.equal(chunks.length, 1)
  const ctrl = new AbortController()
  const cancelled = run(source, ctrl.signal)
  ctrl.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
  assert.equal(commands.at(-1).type, 'cancel')
  assert.equal(port.onmessage, null)
})

test('端口无响应时到达时限就停止传输，撤销监听且不再启动备用引擎', async t => {
  const deadline = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal)
  const fallback = t.mock.method(tesseractRecognizer, 'recognize', async () => [])
  const { run, commands, send, port, chunks } = harness()
  const pending = run()
  deadline.abort(new DOMException('deadline', 'TimeoutError'))
  await assert.rejects(pending, { name: 'TimeoutError' })
  send(ack)
  assert.equal(port.onmessage, null)
  assert.deepEqual(commands.map(c => c.type), ['start', 'cancel'])
  assert.equal(chunks.length, 0)
  assert.equal(fallback.mock.callCount(), 0)
})

test('调试统计仅记录耗时、尺寸和引擎统计量，不打印文件名、正文或任意附加字段', async t => {
  const log = t.mock.method(console, 'debug', () => {})
  const { run, send } = harness()
  const pending = run()
  send(ack)
  await setImmediate()
  send({ ...result, debug: true, metrics: {
    nativeMs: 4, threads: 3, reused: true, filename: source.file.name, boxes: 4, readMs: words[0].text, note: words[0].text,
  } })
  await pending
  assert.equal(log.mock.callCount(), 1)
  const [name, json] = log.mock.calls[0].arguments
  assert.equal(name, 'JustEnough OCR')
  assert.ok(!json.includes(source.file.name) && !json.includes('13900003742'))
  const stats = JSON.parse(json)
  assert.equal(stats.threads, 3)
  assert.equal(stats.reused, true)
  assert.equal(stats.engine, 'native')
  assert.equal(stats.fallback, false)
  for (const key of ['fileReadMs', 'bridgeMs', 'extractMs', 'totalMs']) assert.ok(stats[key] >= 0)
})

test('重试中改动信息卡、字段或用途会撤销重试，迟到结果不能清空编辑；单独画框不打断重试', async t => {
  const { recognizer, send, commands } = harness()
  const session = createSession(source, 'public_post', { ...services, recognizer })
  t.after(() => session.close())
  async function finish() {
    send(ack)
    await setImmediate()
    send(result)
  }
  const first = session.recognize()
  await finish()
  await first
  const { fields, edits } = session.editorProps()
  const [a, b] = fields
  session.update({ ...edits, mode: 'card', cardOrder: [a.id, b.id] })
  for (const update of [
    () => session.update({ ...session.editorProps().edits, cardOrder: [b.id, a.id] }),
    () => session.update({ ...session.editorProps().edits, choices: [{ fieldId: b.id, visibility: 'hidden' }] }),
    () => session.changePurpose('recommend'),
  ]) {
    const retry = session.recognize()
    const id = commands.at(-1).id
    update()
    const snapshot = session.editorProps().edits
    assert.deepEqual(commands.at(-1), { type: 'cancel', id })
    send({ ...result, id })
    await retry
    assert.deepEqual(session.editorProps().edits, snapshot)
    assert.deepEqual(session.editorProps().fields, fields)
  }
  const retry = session.recognize()
  session.update({ ...session.editorProps().edits, masks: [mask] })
  assert.equal(session.editorProps().recognition, 'loading')
  await finish()
  await retry
  assert.equal(session.editorProps().recognition, 'ready')
  assert.ok(session.editorProps().edits.masks.includes(mask))
})

test('取消整图保留手动编辑，成功更新使旧预览失效；保护旧位置不重复触发局部识别', async t => {
  const { recognizer, send, commands } = harness()
  const region = t.mock.fn(async () => [])
  const session = createSession(source, 'public_post', { ...services, recognizer, regionRecognizer: { recognizeRegion: region } })
  const pending = session.recognize()
  session.update({ ...session.editorProps().edits, masks: [mask] })
  const during = await session.preview()
  session.cancelRecognition()
  await pending
  assert.throws(() => session.confirm(during), /STALE_PREVIEW/)
  assert.equal(session.editorProps().recognition, 'unavailable')
  assert.deepEqual(session.editorProps().edits.masks, [mask])
  assert.equal(commands.at(-1).type, 'cancel')
  const retry = async () => {
    const current = session.recognize()
    send(ack)
    await setImmediate()
    send(result)
    await current
  }
  const shown = await session.preview()
  await retry()
  assert.throws(() => session.confirm(shown), /STALE_PREVIEW/)
  const { fields, edits } = session.editorProps()
  assert.deepEqual(edits.masks, [mask])
  session.update({ ...edits, choices: [{ fieldId: fields[1].id, visibility: 'hidden' }] })
  await retry()
  session.update(session.editorProps().edits)
  const updated = session.editorProps().edits
  assert.deepEqual(updated.masks.slice(1).map(m => [m.x, m.y, m.width, m.height]), [[65, 195, 310, 40], [65, 305, 310, 40]])
  assert.equal(region.mock.callCount(), 1)
  session.update({ ...updated, masks: updated.masks.map((m, i) => i === 1 ? { ...m, y: 197 } : m) })
  assert.equal(region.mock.callCount(), 2)
  const last = session.recognize()
  session.close()
  await last
  assert.equal(commands.at(-1).type, 'cancel')
})
