import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { indexNativeModels } from './native-models.mjs'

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

// Vite 为 SDK 的默认 Worker 和 WASM 另发一份带哈希的资源。只合并逐字节相同且使用
// 绝对 URL 的副本，其他版本或不同引用格式仍完整打包。网页及扩展构建产物保持原样。
const aliases = new Map()
for (const [pattern, shared] of [
  [/^assets\/worker-entry-[\w-]+\.js$/, 'ocr-runtime/paddle-worker.js'],
  [/^assets\/ort-wasm-simd-threaded\.jsep-[\w-]+\.wasm$/, 'ocr-runtime/ort-wasm-simd-threaded.jsep.wasm'],
]) {
  const file = files.find(path => pattern.test(path))
  if (!file || !(await readFile(new URL(file, dist))).equals(await readFile(new URL(shared, dist)))) continue
  aliases.set(file, shared)
}
const scripts = new Map()
for (const file of files.filter(path => path.startsWith('assets/') && path.endsWith('.js'))) {
  scripts.set(file, await readFile(new URL(file, dist), 'utf8'))
}
for (const [file, shared] of aliases) {
  const name = file.slice('assets/'.length)
  const contents = [...scripts.values()]
  if (!contents.some(s => s.includes('/' + file)) ||
      contents.some(s => s.replaceAll('/' + file, '').includes(name))) {
    aliases.delete(file)
    continue
  }
  for (const [path, script] of scripts) scripts.set(path, script.replaceAll('/' + file, '/' + shared))
}

// 只同步应用构建产物。避免打包工具按 .gz 后缀解压语言包，WebView 仍使用原 URL。
await rm(web, { recursive: true, force: true })
for (const dir of ['assets/', 'ocr-runtime/']) await mkdir(new URL(dir, web), { recursive: true })
for (const file of files) {
  if (aliases.has(file)) continue
  const target = new URL(file.replace(/\.gz$/, '.bin'), web)
  if (scripts.has(file)) await writeFile(target, scripts.get(file))
  else await copyFile(new URL(file, dist), target)
}
await indexNativeModels(new URL('../', web))
console.log('已准备 Android 离线资源，共 ' + (files.length - aliases.size) + ' 个页面文件及原生模型索引和字典。')
