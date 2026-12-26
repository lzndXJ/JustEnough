import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'

const base = new URL('../android/app/build/generated/justEnough/', import.meta.url)
const sha = data => createHash('sha256').update(data).digest('hex')

test('Android 离线包共用模型、Worker 和 WASM，索引与字典和原始资源一致', {
  skip: !existsSync(new URL('web/index.html', base)) && '请先执行 npm run prepare:android',
}, async () => {
  const index = Object.fromEntries((await readFile(new URL('ocr-index.properties', base), 'utf8'))
    .trim().split('\n').map(entry => entry.split('=')))
  const dict = await readFile(new URL('ocr-dict.txt', base))
  assert.equal(sha(dict), index['dict.sha256'])
  const entries = dict.toString().split('\n')
  assert.equal(entries.length, 18710)
  assert.equal(entries.at(-2), ' ')
  for (const kind of ['det', 'rec']) {
    const name = 'PP-OCRv6_small_' + kind + '.tar'
    const archive = await readFile(new URL('web/ocr-runtime/' + name, base))
    assert.equal(sha(archive), sha(await readFile(new URL('../public/ocr-runtime/' + name, import.meta.url))))
    const start = Number(index[kind + '.offset'])
    const size = Number(index[kind + '.size'])
    assert.ok(size > 0 && start >= 512 && start + size <= archive.length)
    assert.equal(sha(archive.subarray(start, start + size)), index[kind + '.sha256'])
  }

  const assets = new URL('web/assets/', base)
  const files = await readdir(assets)
  const js = await Promise.all(files.filter(f => f.endsWith('.js')).map(f => readFile(new URL(f, assets), 'utf8')))
  for (const name of ['paddle-worker.js', 'ort-wasm-simd-threaded.jsep.wasm']) {
    assert.ok(js.some(code => code.includes('/ocr-runtime/' + name)))
    assert.equal(sha(await readFile(new URL('web/ocr-runtime/' + name, base))),
      sha(await readFile(new URL('../public/ocr-runtime/' + name, import.meta.url))))
  }
  assert.ok(!files.some(f => /^(worker-entry-|ort-wasm-)/.test(f)))
  assert.ok(!js.some(code => /\/assets\/(worker-entry-|ort-wasm-)/.test(code)))
})
