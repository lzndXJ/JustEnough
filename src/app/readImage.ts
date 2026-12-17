import type { ReadImage } from './index.ts'

// 入口共用。位图解码、编辑和导出均按浏览器纠正方向后的原图坐标处理。
export const readImage: ReadImage = async file => {
  if (file.size > 15 * 1024 ** 2) throw new Error('请选择不超过 15 MB 的图片。')
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => value === bytes[i])
  if (!jpeg && !png) throw new Error('只支持 JPEG 或 PNG 图片。')
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) throw new Error('图片读取失败，请换一张图片。')
  const { width, height } = bitmap
  bitmap.close()
  if (width * height > 12_000_000 || Math.max(width, height) > 12_000) {
    throw new Error('图片尺寸过大，请先缩小图片。')
  }
  return { file, width, height }
}
