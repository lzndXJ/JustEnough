import type { ReadImage } from './index.ts'

const maxBytes = 15 * 1024 ** 2
const maxPixels = 12_000_000
const maxSide = 12_000
const headerWindow = 64 * 1024
const invalid = '无法读取图片，请重新导出为 JPEG 或 PNG 后再试。'
const tooLarge = '图片尺寸过大，请将长边缩至 12,000 像素以内，且总像素不超过 1,200 万。'

class ImageReadError extends Error {}

function checkDimensions(width: number, height: number) {
  if (!width || !height) throw new ImageReadError(invalid)
  if (width > maxSide || height > maxSide || width * height > maxPixels) {
    throw new ImageReadError(tooLarge)
  }
}

async function readWindow(file: File, offset: number) {
  return new DataView(await file.slice(offset, offset + headerWindow).arrayBuffer())
}

// JPEG 的 EXIF、ICC 等段可能很长，按声明的长度跳过，不能把内嵌缩略图当成原图。
async function jpegSize(file: File, bytes: DataView) {
  let start = 0
  let offset = 2
  while (offset + 10 <= file.size) {
    if (offset + 10 > start + bytes.byteLength) {
      start = offset
      bytes = await readWindow(file, start)
    }
    const i = offset - start
    if (bytes.getUint8(i) !== 0xff) break
    const marker = bytes.getUint8(i + 1)
    if (marker === 0xff) {
      offset++
      continue
    }
    // 在图像扫描数据或文件结尾之前必须找到 SOF 帧头。
    if (!marker || marker === 0xda || marker === 0xd9 || marker === 0xd8) break
    const length = bytes.getUint16(i + 2)
    if (length < 2 || offset + 2 + length > file.size) break
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const components = bytes.getUint8(i + 9)
      if (!components || length !== 8 + components * 3) break
      return { width: bytes.getUint16(i + 7), height: bytes.getUint16(i + 5) }
    }
    offset += 2 + length
  }
  throw new ImageReadError(invalid)
}

async function imageSize(file: File) {
  const bytes = await readWindow(file, 0)
  if (bytes.byteLength >= 8 && bytes.getUint32(0) === 0x89504e47 && bytes.getUint32(4) === 0x0d0a1a0a) {
    // PNG 首块必须是长度 13 的 IHDR。
    if (bytes.byteLength < 33 || bytes.getUint32(8) !== 13 || bytes.getUint32(12) !== 0x49484452) {
      throw new ImageReadError(invalid)
    }
    return { width: bytes.getUint32(16), height: bytes.getUint32(20) }
  }
  if (bytes.byteLength >= 2 && bytes.getUint16(0) === 0xffd8) return jpegSize(file, bytes)
  throw new ImageReadError('只支持 JPEG 或 PNG 图片，请重新选择。')
}

export const readImage: ReadImage = async file => {
  if (file.size > maxBytes) throw new ImageReadError('请选择不超过 15 MB 的图片。')
  try {
    const size = await imageSize(file)
    checkDimensions(size.width, size.height)
    const bitmap = await createImageBitmap(file)
    try {
      const { width, height } = bitmap
      checkDimensions(width, height)
      // EXIF 方向可能交换宽高，编辑器和导出都使用浏览器纠正方向后的尺寸。
      if (!(width === size.width && height === size.height)
        && !(width === size.height && height === size.width)) throw new ImageReadError(invalid)
      return { file, width, height }
    } finally {
      bitmap.close()
    }
  } catch (error) {
    if (error instanceof ImageReadError) throw error
    throw new ImageReadError(invalid)
  }
}
