// 只复制已锁定依赖中的静态引擎和语言包。原始截图不会经过此脚本。
import { copyFile, mkdir, readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const output = fileURLToPath(new URL('../../public/ocr-runtime/', import.meta.url))
const assets = [
  'tesseract.js/dist/worker.min.js',
  'tesseract.js/dist/worker.min.js.LICENSE.txt',
  'tesseract.js/LICENSE.md',
  'tesseract.js-core/LICENSE',
  ...['', 'simd-', 'relaxedsimd-'].map(variant =>
    'tesseract.js-core/tesseract-core-' + variant + 'lstm.wasm.js'),
  ...['chi_sim', 'eng'].map(lang =>
    '@tesseract.js-data/' + lang + '/4.0.0_best_int/' + lang + '.traineddata.gz'),
]

await mkdir(output, { recursive: true })
for (const asset of assets) {
  await copyFile(fileURLToPath(import.meta.resolve(asset)), join(output, basename(asset)))
}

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
