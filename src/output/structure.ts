// 只接受本模块 Canvas 产生的单帧 PNG。浏览器可能容忍坏 CRC、动画或结尾后的附加数据。
const signature = [137, 80, 78, 71, 13, 10, 26, 10]
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  return value
})

function crc32(bytes: Uint8Array, start: number, end: number) {
  let crc = 0xffffffff
  for (let i = start; i < end; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]!) & 255]!
  return (crc ^ 0xffffffff) >>> 0
}

export function checkPng(buffer: ArrayBuffer, width: number, height: number) {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  if (signature.some((byte, i) => bytes[i] !== byte)) throw new Error('INVALID_PNG')

  let offset = signature.length
  let srgb = false
  let dataBytes = 0
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset)
    const start = offset + 8
    const end = start + length
    if (end + 4 > bytes.length || crc32(bytes, offset + 4, end) !== view.getUint32(end)) {
      throw new Error('INVALID_PNG')
    }
    const type = String.fromCharCode(...bytes.subarray(offset + 4, start))
    if (offset === signature.length) {
      if (type !== 'IHDR' || length !== 13 || view.getUint32(start) !== width
        || view.getUint32(start + 4) !== height || bytes[start + 8] !== 8
        || ![2, 6].includes(bytes[start + 9]!) || bytes[start + 10] || bytes[start + 11] || bytes[start + 12]) {
        throw new Error('INVALID_PNG')
      }
    } else if (type === 'sRGB' && !srgb && !dataBytes && length === 1 && bytes[start]! <= 3) {
      srgb = true
    } else if (type === 'IDAT' && length > 0) {
      dataBytes += length
    } else if (type === 'IEND' && !length && dataBytes && end + 4 === bytes.length) {
      return
    } else {
      throw new Error('INVALID_PNG')
    }
    offset = end + 4
  }
  throw new Error('INVALID_PNG')
}
