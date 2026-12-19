import assert from 'node:assert/strict'
import test from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { checkPng, normalizeCanvasPng } from '../src/output/structure.ts'

function chunk(type, data = []) {
  const bytes = Buffer.alloc(12 + data.length)
  bytes.writeUInt32BE(data.length)
  bytes.write(type, 4)
  bytes.set(data, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

const header = chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])
const pixels = deflateSync(Buffer.from([0, 0, 0, 0, 255]))
const data = chunk('IDAT', pixels)
const end = chunk('IEND')
const png = (...chunks) => Uint8Array.from(Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'), ...chunks,
])).buffer

const file = bytes => new File([bytes], 'card.png', { type: 'image/png' })
const bits = chunk('sBIT', [8, 8, 8, 8])
const profile = chunk('iCCP', Buffer.concat([Buffer.from('Skia\0\0'), deflateSync(Buffer.from('test'))]))
const debug = chunk('deBG', Buffer.from('0123456789ABCDEF'))

test('移除 Firefox 私有块和 WebKit 色彩块，保留连续 IDAT 原字节，最终白名单不放宽', async () => {
  const split = [chunk('IDAT', pixels.subarray(0, 3)), chunk('IDAT', pixels.subarray(3))]
  const expected = png(header, ...split, end)
  const plain = file(expected)
  assert.equal(await normalizeCanvasPng(plain, 1, 1), plain)
  for (const raw of [png(header, ...split, debug, end), png(header, bits, profile, ...split, end)]) {
    assert.throws(() => checkPng(raw, 1, 1), /INVALID_PNG/)
    const final = await normalizeCanvasPng(file(raw), 1, 1)
    assert.equal(final.name, 'card.png')
    assert.equal(final.type, 'image/png')
    assert.deepEqual(await final.arrayBuffer(), expected)
  }
})

test('macOS WebKit 画布的尺寸和 sRGB 元数据只在规范化时识别，交付前完全移除', async () => {
  // 1 × 1 虚构画布，主目录只指向 Exif 子目录，子目录只含色域、宽、高。
  const metadata = Buffer.from(
    '4d4d002a00000008000187690004000000010000001a00000000' +
    '0003a00100030000000100010000a00200040000000100000001a0030004000000010000000100000000', 'hex')
  const exif = chunk('eXIf', metadata)
  const rgb = chunk('sRGB', [0])
  const raw = png(header, rgb, exif, data, end)
  assert.throws(() => checkPng(raw, 1, 1), /INVALID_PNG/)
  const clean = await normalizeCanvasPng(file(raw), 1, 1)
  assert.deepEqual(await clean.arrayBuffer(), png(header, rgb, data, end))

  const broken = Buffer.from(exif)
  broken[9] ^= 1
  for (const invalid of [
    png(header, rgb, broken, data, end), png(header, rgb, exif, exif, data, end),
    png(header, rgb, data, exif, end), png(header, rgb, chunk('eXIf', metadata.subarray(0, 64)), data, end),
  ]) await assert.rejects(normalizeCanvasPng(file(invalid), 1, 1), /INVALID_PNG/)
  // 逐字节篡改后重算 CRC，目录、标签、长度、色域或尺寸有任何差异都不得放行。
  for (let i = 0; i < metadata.length; i++) {
    const altered = Buffer.from(metadata)
    altered[i] ^= 1
    const invalid = png(header, rgb, chunk('eXIf', altered), data, end)
    await assert.rejects(normalizeCanvasPng(file(invalid), 1, 1), /INVALID_PNG/)
  }
})

test('规范化仍检查被移除块的 CRC、位置、格式和重复，禁止拼接不连续 IDAT', async () => {
  const badCrc = Buffer.from(debug)
  badCrc[8] ^= 1
  for (const invalid of [
    png(header, data, badCrc, end), png(header, data, debug, data, end),
    png(header, data, debug, debug, end), png(header, data, bits, end),
    png(header, bits, bits, data, end), png(header, chunk('sBIT', [8, 8, 8, 7]), data, end),
    png(header, profile, chunk('sRGB', [0]), data, end), png(header, profile, profile, data, end),
    png(header, chunk('iCCP', [65, 0, 1, 2]), data, end), png(header, data, profile, end),
    png(header, bits, profile, data, end, Buffer.from('extra')),
  ]) await assert.rejects(normalizeCanvasPng(file(invalid), 1, 1), /INVALID_PNG/)
})

test('单帧 8 位 PNG 支持连续 IDAT 和可选 sRGB，实际尺寸必须匹配', () => {
  const file = png(header, chunk('sRGB', [0]), chunk('IDAT', pixels.subarray(0, 3)),
    chunk('IDAT', pixels.subarray(3)), end)
  checkPng(file, 1, 1)
  assert.throws(() => checkPng(file, 2, 1), /INVALID_PNG/)
})

test('拒绝错误签名、CRC、长度、块顺序、截断及尾随内容', () => {
  const file = png(header, data, end)
  for (const offset of [0, 33, 42, file.byteLength - 1]) {
    const damaged = file.slice(0)
    new Uint8Array(damaged)[offset] ^= 1
    assert.throws(() => checkPng(damaged, 1, 1), /INVALID_PNG/)
  }
  for (const invalid of [
    file.slice(0, -1), png(header, end), png(header, data), png(data, header, end),
    png(header, header, data, end), png(header, data, chunk('sRGB', [0]), end),
    png(header, data, end, Buffer.from('extra')),
  ]) assert.throws(() => checkPng(invalid, 1, 1), /INVALID_PNG/)
})

test('即便 CRC 正确也拒绝附加文本、EXIF、多帧控制及未知块', async () => {
  for (const type of ['tEXt', 'zTXt', 'iTXt', 'eXIf', 'acTL', 'fcTL', 'fdAT', 'zzZZ']) {
    const extra = chunk(type, Buffer.from('test'))
    assert.throws(() => checkPng(png(header, extra, data, end), 1, 1), /INVALID_PNG/, type)
    await assert.rejects(normalizeCanvasPng(file(png(header, bits, extra, data, end)), 1, 1), /INVALID_PNG/, type)
  }
})
