import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('离线可选安装清理残缺模型，主动下载仍报错，错误正文不能替换模型', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'justenough-models-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const dir = join(cwd, 'public/ocr-runtime')
  await mkdir(dir, { recursive: true })
  await mkdir(join(cwd, 'src/ocr'), { recursive: true })
  const script = 'src/ocr/prepare-models.mjs'
  await copyFile(new URL('../' + script, import.meta.url), join(cwd, script))
  const run = (optional, offline) => spawnSync(process.execPath, ['--input-type=module', '-e', `
    globalThis.fetch = async () => {
      if (${offline}) throw new Error('OFFLINE')
      return new Response('invalid')
    }
    if (${optional}) process.argv.push('--optional')
    await import('./${script}')
  `], { cwd, encoding: 'utf8' })
  await writeFile(join(dir, 'PP-OCRv6_small_det.tar'), 'incomplete')
  const optional = run(true, true)
  assert.equal(optional.status, 0, optional.stderr)
  assert.match(optional.stderr, /缓存校验失败/)
  assert.match(optional.stderr, /Tesseract/)
  assert.deepEqual(await readdir(dir), [])
  for (const offline of [true, false]) {
    const result = run(false, offline)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, offline ? /OFFLINE/ : /文件校验失败/)
    assert.deepEqual(await readdir(dir), [])
  }
})
