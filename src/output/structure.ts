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

// 部分 WebKit 版本在新建的 sRGB 画布上写入固定的 TIFF 目录。
// 只匹配这 68 字节，不能包含其他标签、子目录或与 IHDR 不符的尺寸。
function isCanvasExif(bytes: Uint8Array, width: number, height: number) {
  if (bytes.length !== 68) return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const entry = (offset: number, tag: number, type: number, value: number) =>
    view.getUint16(offset) === tag && view.getUint16(offset + 2) === type
    && view.getUint32(offset + 4) === 1 && view.getUint32(offset + 8) === value
  return view.getUint32(0) === 0x4d4d002a && view.getUint32(4) === 8
    && view.getUint16(8) === 1 && entry(10, 0x8769, 4, 26) && view.getUint32(22) === 0
    && view.getUint16(26) === 3
    && entry(28, 0xa001, 3, 0x00010000) // sRGB 的 SHORT 值 1，大端序，尾部两字节为零。
    && entry(40, 0xa002, 4, width) && entry(52, 0xa003, 4, height)
    && view.getUint32(64) === 0
}

// 只允许对本模块的 sRGB 画布做规范化。未传入移除回调时，按最终文件的白名单检查。
function inspectPng(buffer: ArrayBuffer, width: number, height: number, remove?: (start: number, end: number) => void) {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  if (signature.some((byte, i) => bytes[i] !== byte)) throw new Error('INVALID_PNG')

  let offset = signature.length
  let channels = 0
  let hasProfile = false
  let hasSignificantBits = false
  let hasCanvasExif = false
  let afterData = false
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
      channels = bytes[start + 9] === 2 ? 3 : 4
    } else if (type === 'sRGB' && !hasProfile && !dataBytes && length === 1 && bytes[start]! <= 3) {
      hasProfile = true
    } else if (remove && type === 'sBIT' && !hasSignificantBits && !dataBytes
      && length === channels && bytes.subarray(start, end).every(bits => bits === 8)) {
      // WebKit 标注各通道均为 8 位，与 IHDR 一致。
      hasSignificantBits = true
      remove(offset, end + 4)
    } else if (remove && type === 'iCCP' && !hasProfile && !dataBytes) {
      // 仅去掉编码器附带的配置，不解压或转交 ICC 数据。输出颜色由 sRGB 画布及解码比对保证。
      const nameLength = bytes.subarray(start, end).indexOf(0)
      if (nameLength < 1 || nameLength > 79 || length <= nameLength + 2 || bytes[start + nameLength + 1] !== 0) {
        throw new Error('INVALID_PNG')
      }
      hasProfile = true
      remove(offset, end + 4)
    } else if (remove && type === 'eXIf' && !hasCanvasExif && !dataBytes
      && isCanvasExif(bytes.subarray(start, end), width, height)) {
      hasCanvasExif = true
      remove(offset, end + 4)
    } else if (type === 'IDAT' && !afterData && length > 0) {
      dataBytes += length
    } else if (remove && type === 'deBG' && dataBytes && !afterData) {
      // Firefox 在连续 IDAT 之后追加私有块。移除它不能让分散的 IDAT 变成合法文件。
      afterData = true
      remove(offset, end + 4)
    } else if (type === 'IEND' && !length && dataBytes && end + 4 === bytes.length) {
      return
    } else {
      throw new Error('INVALID_PNG')
    }
    offset = end + 4
  }
  throw new Error('INVALID_PNG')
}

export function checkPng(buffer: ArrayBuffer, width: number, height: number) {
  inspectPng(buffer, width, height)
}

export async function normalizeCanvasPng(file: File, width: number, height: number, signal?: AbortSignal) {
  const bytes = await file.arrayBuffer()
  signal?.throwIfAborted()
  const parts: Blob[] = []
  let from = 0
  inspectPng(bytes, width, height, (start, end) => {
    if (start > from) parts.push(file.slice(from, start))
    from = end
  })
  // 没有附加块时，已检查的文件就是交付文件，避免大图重复读取。
  if (!from) return file
  parts.push(file.slice(from))
  const output = new File(parts, file.name, { type: 'image/png' })
  const finalBytes = await output.arrayBuffer()
  signal?.throwIfAborted()
  checkPng(finalBytes, width, height)
  return output
}
