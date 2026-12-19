// 只复制已锁定依赖中的静态引擎和语言包。原始截图不会经过此脚本。
import { copyFile, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyTesseractAssets } from './tesseract-assets.mjs'

const output = fileURLToPath(new URL('../../public/ocr-runtime/', import.meta.url))
await copyTesseractAssets(output)

// SDK 0.4.2 的 Worker 内置 ORT 1.24.3，必须使用对应版本的 jsep 资源。
const workers = join(dirname(fileURLToPath(import.meta.resolve('@paddleocr/paddleocr-js'))), 'assets')
const entry = (await readdir(workers)).find(name => /^worker-entry-.*\.js$/.test(name))
if (!entry) throw new Error('PaddleOCR Worker missing')
await copyFile(join(workers, entry), join(output, 'paddle-worker.js'))
const ort = dirname(fileURLToPath(import.meta.resolve('onnxruntime-web')))
for (const extension of ['mjs', 'wasm']) {
  const file = 'ort-wasm-simd-threaded.jsep.' + extension
  await copyFile(join(ort, file), join(output, file))
}
