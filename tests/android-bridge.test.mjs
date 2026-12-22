import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { hash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { connectAndroid, decodeFrame, encodeFrame } from '../src/app/android.ts'
import { extractFields } from '../src/ocr/index.ts'
import { preferTesseract } from '../src/ocr/local.ts'

const runExec = promisify(execFile)

function setup(t) {
  const events = [], files = [], errors = []
  const port = {
    onmessage: null,
    postMessage(packet) {
      events.push(typeof packet === 'string' && !packet.startsWith('B:') ? JSON.parse(packet) : packet)
    },
  }
  const bridge = connectAndroid(port, {
    canImport: () => true,
    importing() {},
    load: file => files.push(file),
    error: message => errors.push(message),
    back: () => false,
  })
  t.after(() => bridge.close())
  const send = data => port.onmessage({
    data: data instanceof ArrayBuffer || typeof data === 'string' ? data : JSON.stringify(data),
  })
  assert.deepEqual(events.shift(), { type: 'ready', id: 0 })
  return { bridge, events, files, errors, send }
}

function frame(id, offset, bytes) {
  const data = new Uint8Array(8 + bytes.length)
  const header = new DataView(data.buffer)
  header.setInt32(0, id)
  header.setInt32(4, offset)
  data.set(bytes, 8)
  return data.buffer
}

test('Android 相册分块传入只接收最新任务，取消或错序不触发选图', async t => {
  const { send, files, events, errors } = setup(t)
  send({ type: 'import', id: -1 })
  send(frame(-1, 0, [0xff, 0xd8]))
  send({ type: 'import', id: -2 })
  send({ type: 'end', id: -1, size: 2 })
  send(frame(-1, 2, [4, 5]))
  send(frame(-2, 0, [0x89, 80]))
  assert.deepEqual(events.at(-1), { type: 'next', id: -2, offset: 2 })
  send(frame(-2, 2, [78, 71]))
  send({ type: 'end', id: -2, size: 4 })
  assert.equal(files[0].type, 'image/png')
  assert.deepEqual([...new Uint8Array(await files[0].arrayBuffer())], [0x89, 80, 78, 71])
  send({ type: 'import', id: -3 })
  send(frame(-3, 1, [2, 3]))
  assert.equal(errors.length, 1)
  send({ type: 'import', id: -4 })
  send({ type: 'back' })
  assert.deepEqual(events.at(-1), { type: 'cancel', id: -4 })
  send({ type: 'end', id: -4, size: 0 })
  assert.equal(files.length, 1)
})

test('Android 原始二进制分块按回执推进，核对文件长度、摘要和重复交付', async t => {
  const { bridge, send, events } = setup(t)
  const bytes = new Uint8Array(550_101).map((_, i) => i % 251)
  const file = new File([bytes], 'copy.png', { type: 'image/png' })
  const sha256 = hash('sha256', bytes)
  const done = bridge.deliver('share', file, sha256)
  assert.deepEqual(events.shift(), { type: 'begin', id: 1, action: 'share', size: bytes.length, sha256 })
  await assert.rejects(bridge.deliver('save', file, sha256))
  let offset = 0
  while (offset < bytes.length) {
    send({ type: 'ack', id: 1, offset })
    await new Promise(resolve => setImmediate(resolve))
    const part = events.shift()
    const count = Math.min(256 * 1024, bytes.length - offset)
    assert.deepEqual(part, frame(1, offset, bytes.subarray(offset, offset + count)))
    offset += count
  }
  send({ type: 'ack', id: 1, offset })
  assert.deepEqual(events.shift(), { type: 'commit', id: 1 })
  send({ type: 'done', id: 1 })
  await done
  const retry = bridge.deliver('save', file, sha256)
  send({ type: 'done', id: 1 })
  send({ type: 'ack', id: 2, offset: 12 })
  await assert.rejects(retry)
  assert.deepEqual(events.at(-1), { type: 'cancel', id: 2 })
})

test('Android 失败、断开和未完成传输不触发交付', async t => {
  const { bridge, send, events } = setup(t)
  const file = new File(['fake'], 'copy.png', { type: 'image/png' })
  const failed = bridge.deliver('save', file, 'a'.repeat(64))
  send({ type: 'error', id: 1 })
  await assert.rejects(failed)
  const interrupted = bridge.deliver('share', file, 'b'.repeat(64))
  send({ type: 'ack', id: 2, offset: 0 })
  bridge.close()
  await assert.rejects(interrupted)
  assert.ok(events.every(item => item.type !== 'commit' && !(item instanceof ArrayBuffer)))
})

test('旧版系统 WebView 不支持 ArrayBuffer 时自动切换 256 KiB 分块帧收发且字节完全一致', async t => {
  const { bridge, send, files, events } = setup(t)
  // 1. 传入分块（B: 前缀单块帧）
  const inbound = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  send({ type: 'import', id: -1 })
  assert.deepEqual(events.shift(), { type: 'next', id: -1, offset: 0 })
  send(encodeFrame(frame(-1, 0, inbound)))
  assert.deepEqual(events.shift(), { type: 'next', id: -1, offset: inbound.length })
  send({ type: 'end', id: -1, size: inbound.length })
  assert.equal(files.length, 1)
  assert.deepEqual([...new Uint8Array(await files[0].arrayBuffer())], inbound)

  // 2. 传出分块（ack 返回 binary: false 时改发 B: 前缀单块帧，跨两块校验）
  const bytes = new Uint8Array(300_019).map((_, i) => (i * 7) & 255)
  const file = new File([bytes], 'copy.png', { type: 'image/png' })
  const sha256 = hash('sha256', bytes)
  const done = bridge.deliver('save', file, sha256)
  assert.deepEqual(events.shift(), { type: 'begin', id: 1, action: 'save', size: bytes.length, sha256 })

  let offset = 0
  while (offset < bytes.length) {
    send({ type: 'ack', id: 1, offset, binary: false })
    await new Promise(resolve => setImmediate(resolve))
    const part = events.shift()
    assert.equal(typeof part, 'string')
    assert.ok(part.startsWith('B:'))
    const count = Math.min(256 * 1024, bytes.length - offset)
    assert.deepEqual(decodeFrame(part), frame(1, offset, bytes.subarray(offset, offset + count)))
    offset += count
  }
  send({ type: 'ack', id: 1, offset, binary: false })
  assert.deepEqual(events.shift(), { type: 'commit', id: 1 })
  send({ type: 'done', id: 1 })
  await done
})

test('旧版 WebView 缺少 randomUUID 时仍能提取字段，重识别不会沿用旧批次 ID', t => {
  const descriptor = Object.getOwnPropertyDescriptor(crypto, 'randomUUID')
  Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true })
  t.after(() => {
    if (descriptor) Object.defineProperty(crypto, 'randomUUID', descriptor)
    else delete crypto.randomUUID
  })
  const lines = [[{ text: '手机号码13900003742', confidence: 95, bbox: { x0: 0, y0: 0, x1: 90, y1: 20 } }]]
  const extract = () => extractFields(lines, { width: 100, height: 30 })[0]
  const phone = extract()
  assert.equal(phone.kind, 'phone')
  assert.notEqual(extract().id, phone.id)
})

test('Android 离线包来源保持优先使用 PaddleOCR，普通移动端网页分流至 Tesseract.js', () => {
  const androidUa = { userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36', maxTouchPoints: 5, deviceMemory: 4 }
  assert.equal(preferTesseract('https://appassets.androidplatform.net', androidUa), false)
  assert.equal(preferTesseract('https://example.com', androidUa), true)
  assert.equal(preferTesseract('https://example.com', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 0, deviceMemory: 8 }), false)
})

function findJdkTool(name) {
  const exe = process.platform === 'win32' ? name + '.exe' : name
  const dirs = [
    process.env.JAVA_HOME && join(process.env.JAVA_HOME, 'bin'),
    ...(process.env.PATH || '').split(delimiter),
    'C:/Program Files/JetBrains/PyCharm Community Edition 2024.2.3/jbr/bin',
  ].filter(Boolean)
  return dirs.map(dir => join(dir, exe)).find(existsSync)
}

const javac = findJdkTool('javac')
const java = findJdkTool('java')

test('Android 原生 PngTransfer 分块拼装、SHA-256 核对、回读校验与随机偏移读取', {
  skip: (!javac || !java) && '未检测到本地 JDK（javac/java）',
}, async t => {
  const out = await mkdtemp(join(tmpdir(), 'justenough-java-'))
  t.after(() => rm(out, { recursive: true, force: true }))
  const srcMain = fileURLToPath(new URL('../android/app/src/main/java/com/justenough/gallery/PngTransfer.java', import.meta.url))
  const srcTest = fileURLToPath(new URL('./android/PngTransferTest.java', import.meta.url))
  await runExec(javac, ['-encoding', 'UTF-8', '-d', out, srcMain, srcTest])
  const { stdout } = await runExec(java, ['-cp', out, 'com.justenough.gallery.PngTransferTest'])
  assert.match(stdout, /passed/)
})
