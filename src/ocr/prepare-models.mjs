// 仅在首次安装模型时联网。固定模型版本及摘要，绝不向下载端传递用户文件。
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'

const directory = new URL('../../public/ocr-runtime/', import.meta.url)
const source = 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/'
const hashes = {
  'PP-OCRv6_small_det': 'd218f6fbf0f1c23d2161bd6ac7f5eaa6104fa89955c09290497e31008e2618e4',
  'PP-OCRv6_small_rec': 'd267ab077a44a0eedb1ea8f8c542d263f211de8e9d7a029bf9fcfff7e5a88fb1',
}

async function ensureModel(model, hash) {
  const path = new URL(model + '.tar', directory)
  const valid = data => createHash('sha256').update(data).digest('hex') === hash
  const cached = await readFile(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (cached && valid(cached)) return
  if (cached) {
    await rm(path, { force: true })
    console.warn(model + ' 缓存校验失败，已移除损坏的模型。')
  }
  console.log('下载 ' + model)
  const temp = new URL('.' + model + '-' + randomUUID() + '.tmp', directory)
  try {
    const response = await fetch(source + model + '_onnx_infer.tar', { signal: AbortSignal.timeout(300_000) })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!valid(bytes)) throw new Error(model + ' 文件校验失败')
    await writeFile(temp, bytes, { flag: 'wx' })
    await rename(temp, path)
  } catch (error) {
    if (!process.argv.includes('--optional')) throw error
    console.warn('无法准备 ' + model + '，将使用 Tesseract。请联网后运行 npm run prepare:models。')
  } finally {
    await rm(temp, { force: true })
  }
}

await mkdir(directory, { recursive: true })
await Promise.all(Object.entries(hashes).map(([name, hash]) => ensureModel(name, hash)))
