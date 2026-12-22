import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises'

const dist = new URL('../dist/', import.meta.url)
const web = new URL('../android/app/build/generated/justEnough/web/', import.meta.url)
const files = ['index.html', 'mark.svg']
for (const dir of ['assets/', 'ocr-runtime/']) {
  for (const entry of await readdir(new URL(dir, dist), { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.startsWith('.') && !entry.name.endsWith('.map')) files.push(dir + entry.name)
  }
}

for (const name of [
  'worker.min.js', 'chi_sim.traineddata.gz', 'eng.traineddata.gz',
  'tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js',
  'paddle-worker.js', 'PP-OCRv6_small_det.tar', 'PP-OCRv6_small_rec.tar',
  'ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm',
]) {
  const path = 'ocr-runtime/' + name
  if (!files.includes(path) || !(await stat(new URL(path, dist))).size) throw new Error('缺少离线资源 ' + name)
}

// 只同步应用构建产物。避免打包工具按 .gz 后缀解压语言包，WebView 仍使用原 URL。
await rm(web, { recursive: true, force: true })
for (const dir of ['assets/', 'ocr-runtime/']) await mkdir(new URL(dir, web), { recursive: true })
for (const file of files) {
  await copyFile(new URL(file, dist), new URL(file.replace(/\.gz$/, '.bin'), web))
}
console.log('已准备 Android 离线资源，共 ' + files.length + ' 个文件。')
