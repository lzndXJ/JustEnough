import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { extname } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const executablePath = process.env.CHROMIUM_PATH || [
  chromium.executablePath(), '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  process.env.ProgramFiles + '/Google/Chrome/Application/chrome.exe',
  process.env['ProgramFiles(x86)'] + '/Microsoft/Edge/Application/msedge.exe',
].find(existsSync)

function installPorts() {
  window.commands = []
  window.copies = []
  window.digest = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(n => n.toString(16).padStart(2, '0')).join('')
  let png
  window.JustEnoughAndroid = {
    async postMessage(data) {
      const reply = msg => window.JustEnoughAndroid.onmessage({ data: JSON.stringify(msg) })
      if (data instanceof ArrayBuffer) {
        const header = new DataView(data)
        if (header.getInt32(0) !== png.id || header.getInt32(4) !== png.offset) throw Error('bad PNG chunk')
        png.parts.push(data.slice(8))
        png.offset += data.byteLength - 8
        reply({ type: 'ack', id: png.id, offset: png.offset })
        return
      }
      const msg = JSON.parse(data)
      if (msg.type === 'begin') {
        png = { ...msg, parts: [], offset: 0 }
        reply({ type: 'ack', id: msg.id, offset: 0 })
      }
      if (msg.type === 'commit') {
        const digest = await window.digest(await new Blob(png.parts).arrayBuffer())
        if (png.sha256 !== digest || png.size !== png.offset) throw Error('bad PNG')
        window.copies.push({ action: png.action, digest })
        reply({ type: 'done', id: msg.id })
      }
    },
  }
  const send = message => window.JustEnoughOcr.onmessage?.({ data: JSON.stringify(message) })
  let task
  window.JustEnoughOcr = {
    async postMessage(data) {
      if (typeof data === 'string') {
        const msg = JSON.parse(data)
        window.commands.push(msg)
        if (msg.type === 'start') {
          task = { ...msg, parts: [], offset: 0 }
          send({ type: 'ack', id: msg.id, offset: 0, binary: true })
        }
        return
      }
      const frame = new DataView(data)
      const { id, parts, offset, size } = task
      if (frame.getInt32(0) !== id || frame.getInt32(4) !== offset) throw Error('bad OCR chunk')
      parts.push(data.slice(8))
      task.offset += data.byteLength - 8
      if (task.offset < size) return send({ type: 'ack', id, offset: task.offset, binary: true })
      if (await window.digest(await new Blob(parts).arrayBuffer()) !== window.original) throw Error('wrong source')
      send({ type: 'progress', stage: 'recognize', id, part: 2, total: 2 })
    },
  }
  window.finish = (id = task.id) => send({ type: 'result', id, words: window.words, width: task.width, height: task.height })
}

async function pickOrder(page) {
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 720
    canvas.height = 4100
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#222'
    ctx.font = '30px sans-serif'
    window.words = ['手机号码 13900003742', '实付 ¥19.92', '实付 ¥19.92'].map((text, i) => {
      const y = 100 + i * 1900
      ctx.fillText(text, 50, y)
      return { text, confidence: 97, bbox: { x0: 50, x1: 420, y0: y - 32, y1: y + 6 } }
    })
    const file = new File([await new Promise(resolve => canvas.toBlob(resolve))], 'synthetic.png', { type: 'image/png' })
    window.original = await window.digest(await file.arrayBuffer())
    const list = new DataTransfer()
    list.items.add(file)
    const input = document.querySelector('input[type=file]')
    input.files = list.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

test('Android 端口模拟：预热、取消、重试、换图、切换用途与模式、遮挡像素和确认后交付', {
  skip: !executablePath && '请设置 CHROMIUM_PATH',
}, async t => {
  // 使用实时前端代码在内存中构建，避免依赖本机之前生成的离线包。
  const { output } = await build({ logLevel: 'error', build: { write: false, copyPublicDir: false } })
  const files = new Map(output.map(f => ['/' + f.fileName, f.type === 'asset' ? f.source : f.code]))
  const browser = await chromium.launch({ executablePath })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(10_000)
  const origin = 'https://appassets.androidplatform.net'
  const unexpected = []
  const runtime = []
  page.on('pageerror', error => unexpected.push(error.message))
  page.on('download', () => unexpected.push('browser download'))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      unexpected.push(url.origin)
      return route.abort()
    }
    const path = url.pathname === '/' ? '/index.html' : url.pathname
    if (path.startsWith('/ocr-runtime/')) runtime.push(path)
    const body = files.get(path)
    if (!body) return route.fulfill({ status: 404 })
    const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' }
    return route.fulfill({ body, contentType: mime[extname(path)] })
  })
  await page.addInitScript(installPorts)
  await page.goto(origin)
  const button = name => page.getByRole('button', { name, exact: true })
  const commands = () => page.evaluate(() => window.commands.map(c => c.type))
  const progress = page.getByText('正在识别文字内容 · 第 2 / 2 部分')
  await button('从相册选择图片').waitFor()
  await pickOrder(page)
  await button('返回选图').waitFor()
  assert.deepEqual(await commands(), ['warmup'])
  await button('返回选图').tap()
  assert.deepEqual(await commands(), ['warmup', 'release'])
  await pickOrder(page)
  await page.locator('[data-purpose-option="public_post"]').tap()
  await progress.waitFor()
  await button('取消识别').tap()
  await page.getByText(/已取消识别/).waitFor()
  await button('重新识别').tap()
  await progress.waitFor()
  await page.evaluate(() => window.finish(window.commands.find(c => c.type === 'start').id))
  assert.ok(await progress.isVisible())
  assert.equal(await page.locator('.field-row').count(), 0)
  await page.evaluate(() => window.finish())
  await page.getByText(/识别完成，请核对遮挡范围/).waitFor()
  await button('信息卡').tap()
  await button('进入信息卡').tap()
  await button('原图遮挡').tap()
  const purpose = page.getByLabel('分享用途', { exact: true }).filter({ visible: true })
  await purpose.selectOption('recommend')
  await purpose.selectOption('public_post')
  assert.deepEqual(await commands(), ['warmup', 'release', 'warmup', 'start', 'cancel', 'start'])
  assert.deepEqual(runtime, [])
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await button('预览处理结果').tap()
  const preview = await page.getByAltText('即将交付的处理副本').evaluate(async img => {
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const pixels = [80, 1980, 3880, 3500].map(y => [...ctx.getImageData(140, y, 1, 1).data])
    const digest = await window.digest(await (await fetch(img.src)).arrayBuffer())
    return { pixels, digest }
  })
  const black = [0, 0, 0, 255]
  assert.deepEqual(preview.pixels, [black, black, black, [255, 255, 255, 255]])
  assert.deepEqual(await page.evaluate(() => window.copies), [])
  await button('保存副本').tap()
  await page.getByText(/副本已保存到相册/).waitFor()
  assert.deepEqual(await page.evaluate(() => window.copies), [{ action: 'save', digest: preview.digest }])
  await button('重新识别').tap()
  await button('确认重新识别').tap()
  await progress.waitFor()
  await pickOrder(page)
  await page.waitForFunction(() => window.commands.filter(c => c.type === 'start').length === 4)
  await progress.waitFor()
  assert.deepEqual((await commands()).slice(-3), ['start', 'cancel', 'start'])
  await button('框选遮挡').tap()
  await page.locator('.canvas-area').press('Enter')
  const manual = page.locator('[data-area-id="manual-1"]')
  await manual.waitFor()
  const position = await manual.getAttribute('style')
  await page.evaluate(() => window.finish())
  await page.getByText(/识别完成，请核对遮挡范围/).waitFor()
  assert.equal(await manual.getAttribute('style'), position)
  // 用可中断的语言包请求停在真实 Tesseract 回退路径，原生端口此时已结束。
  await button('重新识别').tap()
  await button('确认重新识别').tap()
  await progress.waitFor()
  await page.evaluate(() => {
    const fetchAsset = window.fetch
    window.fetch = (url, init) => {
      if (!String(url).endsWith('.traineddata.gz')) return fetchAsset(url, init)
      window.fallbackSignal = init.signal
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
      })
    }
    const id = window.commands.findLast(c => c.type === 'start').id
    window.JustEnoughOcr.onmessage({ data: JSON.stringify({ type: 'error', code: 'UNAVAILABLE', id }) })
  })
  await page.waitForFunction(() => !!window.fallbackSignal)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    delete document.hidden
  })
  await page.getByText(/已取消识别/).waitFor()
  assert.equal(await page.evaluate(() => window.fallbackSignal.aborted), true)
  assert.equal(await manual.getAttribute('style'), position)
  await button('重新识别').tap()
  await button('确认重新识别').tap()
  await progress.waitFor()
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await page.getByText(/已取消识别/).waitFor()
  assert.equal((await commands()).at(-1), 'cancel')
  assert.deepEqual(unexpected, [])
})
