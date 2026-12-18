// 只复制已锁定依赖中的静态引擎和语言包。原始截图不会经过此脚本。
import { copyFile, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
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
