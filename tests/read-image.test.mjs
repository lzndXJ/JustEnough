import test from 'node:test'
import assert from 'node:assert/strict'
import { readImage } from '../src/app/index.ts'

// 只构造图片头，浏览器解码由可记录调用和释放次数的替身模拟。
function png(width, height) {
  const bytes = new Uint8Array(33)
  const header = new DataView(bytes.buffer)
  header.setUint32(0, 0x89504e47)
  header.setUint32(4, 0x0d0a1a0a)
  header.setUint32(8, 13)
  header.setUint32(12, 0x49484452)
  header.setUint32(16, width)
  header.setUint32(20, height)
  return bytes
}

function frame(width, height, marker = 0xc0) {
  return Uint8Array.of(0xff, marker, 0, 11, 8, height >> 8, height, width >> 8, width, 1, 1, 0x11, 0)
}

const jpeg = (...chunks) => new File([Uint8Array.of(0xff, 0xd8), ...chunks], 'order.jpg')
const file = bytes => new File([bytes], 'order.png', { type: 'image/png' })

function decoder(t, width, height) {
  const close = t.mock.fn()
  const decode = t.mock.fn(async () => ({ width, height, close }))
  const original = globalThis.createImageBitmap
  globalThis.createImageBitmap = decode
  t.after(() => {
    if (original) globalThis.createImageBitmap = original
    else delete globalThis.createImageBitmap
  })
  return { decode, close }
}

test('压缩体积、PNG 和 JPEG 像素预算均先于解码检查', async t => {
  const { decode } = decoder(t, 1, 1)
  await assert.rejects(readImage(file(new Uint8Array(15 * 1024 ** 2 + 1))), /15 MB/)
  for (const [width, height] of [[12001, 1], [1, 12001], [4000, 3001], [65535, 65535]]) {
    await assert.rejects(readImage(file(png(width, height))), /尺寸过大/)
    await assert.rejects(readImage(jpeg(frame(width, height))), /尺寸过大/)
  }
  assert.equal(decode.mock.callCount(), 0)
})

test('拒绝伪造、截断、零尺寸和无帧头的图片，不在 JPEG 扫描数据中查找尺寸', async t => {
  const { decode } = decoder(t, 1, 1)
  const badChunk = png(1, 1)
  badChunk[12] = 0
  const badLength = png(1, 1)
  badLength[11] = 0
  for (const input of [
    file(new Uint8Array()), file(png(1, 1).slice(0, 24)), file(badChunk), file(badLength), file(png(0, 8)),
    jpeg(frame(0, 1)), jpeg(frame(1, 1).slice(0, 11)), jpeg(Uint8Array.of(255, 225, 0, 0), frame(1, 1)),
    jpeg(Uint8Array.of(255, 225, 255, 255), frame(1, 1)), jpeg(Uint8Array.of(255, 218, 0, 2), frame(1, 1)),
  ]) await assert.rejects(readImage(input), /JPEG/)
  assert.equal(decode.mock.callCount(), 0)
})

test('跨窗口跳过含缩略图的 EXIF，支持渐进式 JPEG 和方向纠正', async t => {
  const { decode, close } = decoder(t, 1000, 12000)
  const exif = new Uint8Array(65533)
  exif.set([0xff, 0xe1, 0xff, 0xfb])
  exif.set(frame(1, 1), 12)
  const image = jpeg(exif, Uint8Array.of(0xff), frame(12000, 1000, 0xc2))
  assert.deepEqual(await readImage(image), { file: image, width: 1000, height: 12000 })
  assert.equal(decode.mock.callCount(), 1)
  assert.equal(close.mock.callCount(), 1)
  await assert.rejects(readImage(jpeg(exif, frame(12001, 1000))), /尺寸过大/)
  assert.equal(decode.mock.callCount(), 1)
})

test('像素预算允许等于上限，按图片内容判断格式', async t => {
  const { close } = decoder(t, 4000, 3000)
  const input = new File([png(4000, 3000)], 'other.txt', { type: 'text/plain' })
  assert.deepEqual(await readImage(input), { file: input, width: 4000, height: 3000 })
  assert.equal(close.mock.callCount(), 1)
})

test('复核解码结果，在尺寸异常时也释放位图，读取失败不外泄底层异常', async t => {
  const { decode, close } = decoder(t, 12001, 2)
  const input = file(png(2, 3))
  await assert.rejects(readImage(input), /尺寸过大/)
  decode.mock.mockImplementation(async () => ({ width: 4, height: 2, close }))
  await assert.rejects(readImage(input), /无法读取/)
  assert.equal(close.mock.callCount(), 2)
  decode.mock.mockImplementation(async () => { throw new Error('private') })
  await assert.rejects(readImage(input), error => /无法读取/.test(error.message) && !error.message.includes('private'))
})
