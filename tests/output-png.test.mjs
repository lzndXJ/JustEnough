import assert from 'node:assert/strict'
import test from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { checkPng } from '../src/output/structure.ts'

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

test('即便 CRC 正确也拒绝附加文本、EXIF、多帧控制及未知块', () => {
  for (const type of ['tEXt', 'zTXt', 'iTXt', 'eXIf', 'acTL', 'fcTL', 'fdAT', 'zzZZ']) {
    const file = png(header, chunk(type, Buffer.from('test')), data, end)
    assert.throws(() => checkPng(file, 1, 1), /INVALID_PNG/, type)
  }
})
