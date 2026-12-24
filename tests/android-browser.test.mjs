import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright-core'

const origin = 'https://appassets.androidplatform.net'
const assets = new URL('../android/app/build/generated/justEnough/web/', import.meta.url)
const executablePath = process.env.CHROMIUM_PATH || [
  chromium.executablePath(), '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  process.env.ProgramFiles + '/Google/Chrome/Application/chrome.exe',
  process.env['ProgramFiles(x86)'] + '/Microsoft/Edge/Application/msedge.exe',
].find(existsSync)
const skip = !executablePath ? '请设置 CHROMIUM_PATH'
  : !existsSync(new URL('index.html', assets)) && '请先执行 npm run prepare:android'

// 仅模拟原生 WebMessage 端点，其余全部 HTTPS 请求均映射至准备打入 APK 的离线静态资源目录。
function installPort() {
  const deliver = data => window.JustEnoughAndroid.onmessage({ data })
  const send = message => deliver(JSON.stringify(message))
  const incoming = new Map()
  let serial = 0
  let transfer
  const copies = []
  window.copies = copies
  window.backPress = () => send({ type: 'back' })
  window.fromGallery = async blob => {
    incoming.set(--serial, new Uint8Array(await blob.arrayBuffer()))
    send({ type: 'import', id: serial })
  }
  window.JustEnoughAndroid = {
    postMessage(message) {
      queueMicrotask(async () => {
        if (message instanceof ArrayBuffer) {
          const header = new DataView(message)
          if (header.getInt32(0) !== transfer.id || header.getInt32(4) !== transfer.offset) throw Error('bad frame')
          transfer.parts.push(message.slice(8))
          transfer.offset += message.byteLength - 8
          send({ type: 'ack', id: transfer.id, offset: transfer.offset })
          return
        }
        const { type, id, offset, size, sha256, action } = JSON.parse(message)
        if (type === 'next') {
          const bytes = incoming.get(id)
          if (offset === bytes.length) {
            incoming.delete(id)
            send({ type: 'end', id, size: offset })
          } else {
            const part = bytes.subarray(offset, offset + 65536)
            const frame = new Uint8Array(part.length + 8)
            new DataView(frame.buffer).setInt32(0, id)
            new DataView(frame.buffer).setInt32(4, offset)
            frame.set(part, 8)
            deliver(frame.buffer)
          }
        } else if (type === 'begin') {
          transfer = { id, size, sha256, action, offset: 0, parts: [] }
          send({ type: 'ack', id, offset: 0 })
        } else if (type === 'commit') {
          const bytes = await new Blob(transfer.parts).arrayBuffer()
          const digest = await window.digest(bytes)
          if (window.rejectNext || bytes.byteLength !== transfer.size || digest !== transfer.sha256) {
            window.rejectNext = false
            send({ type: 'error', id })
          } else {
            copies.push({ action: transfer.action, digest })
            send({ type: 'done', id })
          }
          transfer = null
        }
      })
    },
  }
  window.digest = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(n => n.toString(16).padStart(2, '0')).join('')
}

async function previewDigest(page) {
  return page.getByAltText('即将交付的处理副本').evaluate(async img => {
    await img.decode()
    return window.digest(await (await fetch(img.src)).arrayBuffer())
  })
}

async function black(page, x, y, width, height) {
  return page.getByAltText('即将交付的处理副本').evaluate(async (img, [x, y, w, h]) => {
    await img.decode()
    const surface = document.createElement('canvas')
    surface.width = w
    surface.height = h
    const ctx = surface.getContext('2d')
    ctx.drawImage(img, -x, -y)
    return ctx.getImageData(0, 0, w, h).data.every((n, i) => n === (i % 4 === 3 ? 255 : 0))
  }, [x, y, width, height])
}

test('Android 离线资源与手机界面（模拟原生消息）', { skip }, async t => {
  const browser = await chromium.launch({ executablePath })
  t.after(() => browser.close())
  async function open(t, { blockPaddle = false } = {}) {
    const page = await browser.newPage({
      viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce',
      userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36',
    })
    const unexpected = []
    const loadedAssets = new Set()
    t.after(async () => {
      await page.close()
      assert.deepEqual(unexpected, [])
    })
    page.setDefaultTimeout(20_000)
    page.on('pageerror', error => unexpected.push(error.message))
    page.on('download', () => unexpected.push('browser download'))
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) {
        unexpected.push(url.origin)
        return route.abort()
      }
      const name = url.pathname.slice(1) || 'index.html'
      if (blockPaddle && name.endsWith('.tar')) return route.fulfill({ status: 404 })
      loadedAssets.add(name)
      const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
        '.svg': 'image/svg+xml', '.webp': 'image/webp', '.wasm': 'application/wasm' }
      const path = new URL(name.replace(/\.gz$/, '.bin'), assets)
      if (!path.href.startsWith(assets.href) || !existsSync(path)) return route.fulfill({ status: 404 })
      const headers = {
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'self' blob: data:; frame-src 'none'; object-src 'none'; base-uri 'none'",
      }
      return route.fulfill({ body: await readFile(path), contentType: mime[extname(name)] ?? 'application/octet-stream', headers })
    })
    await page.addInitScript(installPort)
    await page.goto(origin)
    await page.getByText('相册隐私遮挡').waitFor()
    return Object.assign(page, { loadedAssets })
  }

  await t.test('返回取消、重复点击、原图和信息卡交付，失败后重新预览', async t => {
    const page = await open(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await button('使用示例订单').tap()
    await page.locator('[data-purpose-option="public_post"]').tap()
    await button('选中遮挡框 手机号码').waitFor()
    await button('预览处理结果').tap()
    assert.ok(await black(page, 316, 586, 250, 60))
    await page.evaluate(() => window.backPress())
    await page.locator('.preview-dialog').waitFor({ state: 'detached' })
    assert.deepEqual(await page.evaluate(() => window.copies), [])
    await button('预览处理结果').tap()
    const digest = await previewDigest(page)
    await button('保存副本').evaluate(el => { el.click(); el.click() })
    await page.getByText(/副本已保存到相册/).waitFor()
    assert.deepEqual(await page.evaluate(() => window.copies), [{ action: 'save', digest }])
    await button('信息卡').tap()
    await button('进入信息卡').tap()
    assert.deepEqual(await page.locator('.card-row-value').allTextContents(), ['约 500–1000 元', 'H7 无线降噪耳机'])
    const card = await previewDigest(page)
    assert.notEqual(card, digest)
    await page.evaluate(() => { window.rejectNext = true })
    await button('确认并分享').tap()
    await page.getByText(/副本交付失败/).waitFor()
    assert.equal(await page.evaluate(() => window.copies.length), 1)
    await button('重新生成').tap()
    const retry = await previewDigest(page)
    await button('确认并分享').tap()
    await page.getByText(/已打开系统分享菜单/).waitFor()
    assert.deepEqual(await page.evaluate(() => window.copies), [{ action: 'save', digest }, { action: 'share', digest: retry }])
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  })

  await t.test('相册导入后查看信息卡不改变原图，读取失败和拒绝换图保留编辑', async t => {
    const page = await open(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 720
      canvas.height = 980
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, 720, 980)
      ctx.fillStyle = '#222'
      ctx.font = '40px "Microsoft YaHei", sans-serif'
      const rows = ['订单详情', '商品单价 ¥649.00', '联系电话 13900003742', '实付金额 ¥649.00']
      rows.forEach((row, i) => ctx.fillText(row, 50, 100 + i * 110))
      window.fixture = await new Promise(resolve => canvas.toBlob(resolve))
      await window.fromGallery(window.fixture)
    })
    await page.locator('[data-purpose-option="recommend"]').tap()
    await page.getByText('相册图片.png', { exact: true }).waitFor()
    await page.locator('.field-row').first().waitFor({ timeout: 50_000 })
    assert.ok(page.loadedAssets.has('ocr-runtime/PP-OCRv6_small_det.tar'), '离线包优先加载 PaddleOCR 模型')
    await button('预览处理结果').tap()
    assert.equal(await black(page, 280, 190, 25, 12), false)
    assert.equal(await black(page, 280, 410, 25, 12), false)
    const before = await previewDigest(page)
    await button('返回修改').tap()
    await button('信息卡').tap()
    await button('进入信息卡').tap()
    await button('原图遮挡').tap()
    await button('预览处理结果').tap()
    assert.equal(await previewDigest(page), before)
    assert.deepEqual(await page.evaluate(() => window.copies), [])
    await button('返回修改').tap()
    await page.getByLabel('分享用途', { exact: true }).filter({ visible: true }).selectOption('public_post')
    await button('预览处理结果').tap()
    assert.ok(await black(page, 280, 190, 25, 12), '商品区金额')
    assert.ok(await black(page, 280, 410, 25, 12), '实付金额')
    const digest = await previewDigest(page)
    await button('确认并分享').tap()
    await page.getByText(/已打开系统分享菜单/).waitFor()
    assert.deepEqual(await page.evaluate(() => window.copies), [{ action: 'share', digest }])
    const phone = page.getByRole('checkbox', { name: /手机号码/ })
    await phone.click()
    await page.evaluate(() => window.fromGallery(new Blob(['invalid'])))
    await page.getByRole('alert').waitFor()
    assert.equal(await phone.isChecked(), false)
    await page.evaluate(() => window.fromGallery(window.fixture))
    await button('继续编辑').tap()
    assert.equal(await phone.isChecked(), false)
    assert.equal(await page.evaluate(() => window.copies.length), 1)
  })

  await t.test('PaddleOCR 模型不可用时自动回退至离线内置 Tesseract.js', async t => {
    const page = await open(t, { blockPaddle: true })
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 720
      canvas.height = 420
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, 720, 420)
      ctx.fillStyle = '#222'
      ctx.font = '40px "Microsoft YaHei", sans-serif'
      ctx.fillText('联系电话 13900003742', 50, 180)
      const blob = await new Promise(resolve => canvas.toBlob(resolve))
      await window.fromGallery(blob)
    })
    await page.locator('[data-purpose-option="public_post"]').tap()
    await page.locator('.field-row').first().waitFor({ timeout: 50_000 })
    assert.ok(page.loadedAssets.has('ocr-runtime/chi_sim.traineddata.gz'), '回退加载离线 Tesseract 语言包')
  })
})
