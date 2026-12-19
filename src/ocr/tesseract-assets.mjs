import { copyFile, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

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

// 网页和扩展共用同一份清单，避免将额外模型或缓存复制到扩展中。
export async function copyTesseractAssets(output) {
  await mkdir(output, { recursive: true })
  for (const asset of assets) {
    await copyFile(fileURLToPath(import.meta.resolve(asset)), join(output, basename(asset)))
  }
}
