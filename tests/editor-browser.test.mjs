import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { after, before, describe, test } from 'node:test'
import { chromium, devices } from 'playwright-core'
import { createServer } from 'vite'
import { cropBounds } from './photo-crop.mjs'

const executablePath = process.env.CHROMIUM_PATH || [
  chromium.executablePath(),
  ...(process.platform === 'win32' ? [
    process.env['ProgramFiles(x86)'] + '/Microsoft/Edge/Application/msedge.exe',
    process.env.ProgramFiles + '/Google/Chrome/Application/chrome.exe',
    process.env.LOCALAPPDATA + '/Google/Chrome/Application/chrome.exe',
  ] : []),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync)

describe('浏览器编辑器交互回归', {
  skip: !executablePath && '未找到浏览器，请设置 CHROMIUM_PATH 或运行 npx playwright-core install chromium',
}, () => {
  let browser, server

  before(async () => {
    browser = await chromium.launch({ executablePath })
    server = await createServer({ server: { host: '127.0.0.1', port: 0 } })
    await server.listen()
  })

  after(async () => {
    await Promise.all([browser?.close(), server?.close()])
  })

  async function openPage(t, enterSample = true, options = {}) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, ...options })
    t.after(() => page.close())
    page.setDefaultTimeout(15_000)
    await page.goto(server.resolvedUrls.local[0])
    if (enterSample) {
      await page.getByRole('button', { name: '使用示例订单', exact: true }).click()
      await page.locator('[data-purpose-option="public_post"]').click()
    }
    return page
  }

  test('单击缩放手柄中心不改变矩形、不增加撤销记录，拖动手柄时对边固定', async t => {
    const page = await openPage(t)
    const picture = page.locator('.picture')
    await page.locator('.picture .mask').first().waitFor()
    const picBox = await picture.boundingBox()
    assert.ok(picBox && picBox.width > 0 && picBox.height > 0)

    // 在画布上拖出一个手动遮挡框（约占画布 40% × 20%）
    const startX = picBox.x + picBox.width * 0.2
    const startY = picBox.y + picBox.height * 0.2
    const endX = picBox.x + picBox.width * 0.6
    const endY = picBox.y + picBox.height * 0.4
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(endX, endY, { steps: 5 })
    await page.mouse.up()

    const mask = page.locator('[data-area-id="manual-1"]')
    await mask.waitFor({ state: 'visible' })
    await mask.click()
    const initialStyle = await mask.getAttribute('style')
    const initialBox = await mask.boundingBox()
    assert.ok(initialStyle && initialBox)

    // 单击右下角手柄中心，不移动鼠标直接松开
    const seHandle = page.locator('.resize-frame [data-edge="se"]')
    const seBox = await seHandle.boundingBox()
    assert.ok(seBox)
    await page.mouse.move(seBox.x + seBox.width / 2, seBox.y + seBox.height / 2)
    await page.mouse.down()
    await page.mouse.up()

    // 1. 矩形百分比样式与渲染边界完全不变
    const afterClickStyle = await mask.getAttribute('style')
    const afterClickBox = await mask.boundingBox()
    assert.equal(afterClickStyle, initialStyle)
    assert.deepEqual(afterClickBox, initialBox)

    // 2. 未增加多余撤销记录：点击一次「撤销」即可直接撤掉刚画的框，随后撤销按钮重新禁用
    const undoBtn = page.getByRole('button', { name: '撤销', exact: true })
    const redoBtn = page.getByRole('button', { name: '重做', exact: true })
    await undoBtn.click()
    assert.equal(await mask.count(), 0)
    assert.equal(await undoBtn.isDisabled(), true)

    // 重做恢复该遮挡框并重新选中
    await redoBtn.click()
    await mask.click()

    // 3. 拖动右下角手柄放大时，左上对边（left、top）严格固定不变
    const seAfterRedo = await page.locator('.resize-frame [data-edge="se"]').boundingBox()
    assert.ok(seAfterRedo)
    await page.mouse.move(seAfterRedo.x + seAfterRedo.width / 2, seAfterRedo.y + seAfterRedo.height / 2)
    await page.mouse.down()
    await page.mouse.move(
      seAfterRedo.x + seAfterRedo.width / 2 + 40,
      seAfterRedo.y + seAfterRedo.height / 2 + 30,
      { steps: 5 },
    )
    await page.mouse.up()

    const afterSeDragBox = await mask.boundingBox()
    assert.ok(afterSeDragBox)
    assert.ok(Math.abs(afterSeDragBox.x - initialBox.x) < 0.5, '拖动右下角时左边界应固定')
    assert.ok(Math.abs(afterSeDragBox.y - initialBox.y) < 0.5, '拖动右下角时上边界应固定')
    assert.ok(afterSeDragBox.width > initialBox.width + 30)
    assert.ok(afterSeDragBox.height > initialBox.height + 20)

    // 4. 拖动左上角手柄缩小时，右下对边（right、bottom）严格固定不变
    const fixedRight = afterSeDragBox.x + afterSeDragBox.width
    const fixedBottom = afterSeDragBox.y + afterSeDragBox.height
    const nwBox = await page.locator('.resize-frame [data-edge="nw"]').boundingBox()
    assert.ok(nwBox)
    await page.mouse.move(nwBox.x + nwBox.width / 2, nwBox.y + nwBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(nwBox.x + nwBox.width / 2 + 25, nwBox.y + nwBox.height / 2 + 20, { steps: 5 })
    await page.mouse.up()

    const afterNwDragBox = await mask.boundingBox()
    assert.ok(afterNwDragBox)
    assert.ok(Math.abs(afterNwDragBox.x + afterNwDragBox.width - fixedRight) < 0.8, '拖动左上角时右边界应固定')
    assert.ok(Math.abs(afterNwDragBox.y + afterNwDragBox.height - fixedBottom) < 0.8, '拖动左上角时下边界应固定')
  })

  test('触屏小框中心可移动，第二指在画布外按下时中止手势且不产生撤销记录', async t => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true })
    t.after(() => page.close())
    await page.goto(server.resolvedUrls.local[0])
    await page.getByRole('button', { name: '使用示例订单', exact: true }).tap()
    await page.locator('[data-purpose-option="public_post"]').tap()
    await page.locator('.picture .mask').first().waitFor()
    await page.locator('.draw-tool').tap()
    const box = await page.locator('.picture').boundingBox()
    const client = await page.context().newCDPSession(page)
    const touch = (type, ...touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints })
    const point = (dx, dy, id = 1) => ({ x: Math.round(box.x + dx), y: Math.round(box.y + dy), id })
    await touch('touchStart', point(80, 110))
    await touch('touchMove', point(116, 132))
    await touch('touchEnd')
    const mask = page.locator('[data-area-id="manual-1"]')
    await mask.waitFor()
    await mask.tap()
    const initial = await mask.boundingBox()

    await touch('touchStart', point(98, 121))
    await touch('touchMove', point(138, 151))
    await touch('touchEnd')
    const moved = await mask.boundingBox()
    assert.ok(Math.abs(moved.x - initial.x - 40) < 1 && Math.abs(moved.y - initial.y - 30) < 1)
    assert.equal(moved.width, initial.width)
    assert.equal(moved.height, initial.height)

    await touch('touchStart', point(138, 151))
    await touch('touchMove', point(178, 171))
    await touch('touchStart', point(178, 171), { x: 8, y: 80, id: 2 })
    await touch('touchEnd')
    assert.deepEqual(await mask.boundingBox(), moved)
    await page.keyboard.press('Control+z')
    assert.deepEqual(await mask.boundingBox(), initial)
  })

  test('画完框后立即按 Ctrl/Cmd+Z 可撤销、重做可恢复，编辑输入框时仅影响文本', async t => {
    const page = await openPage(t)
    const picture = page.locator('.picture')
    await page.locator('.picture .mask').first().waitFor()
    const box = await picture.boundingBox()
    assert.ok(box)

    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.42, { steps: 5 })
    await page.mouse.up()

    const mask = page.locator('[data-area-id="manual-1"]')
    await mask.waitFor({ state: 'visible' })
    const activeAfterDraw = await page.evaluate(() => document.activeElement?.getAttribute('data-area-id'))
    assert.equal(activeAfterDraw, 'manual-1', '画完框后焦点应自动移至新遮挡框而非停留在 BODY')

    // Ctrl+Z 立即撤销，Ctrl+Shift+Z 立即恢复
    await page.keyboard.press('Control+z')
    assert.equal(await mask.count(), 0)
    await page.keyboard.press('Control+Shift+Z')
    await mask.waitFor({ state: 'visible' })

    // Cmd+Z / Cmd+Shift+Z 同样生效
    await page.keyboard.press('Meta+z')
    assert.equal(await mask.count(), 0)
    await page.keyboard.press('Meta+Shift+Z')
    await mask.waitFor({ state: 'visible' })

    await mask.focus()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Delete')
    assert.equal(await mask.count(), 1, '取消选中后不能误删已失焦的遮挡框')
    assert.equal(await mask.getAttribute('aria-pressed'), 'false')

    // 在文本输入框聚焦时按 Ctrl+Z 只影响输入框自身，不撤销编辑器内的遮挡框
    await page.evaluate(() => {
      const input = document.createElement('input')
      input.id = 'temp-focus-input'
      document.querySelector('.workspace')?.appendChild(input)
      input.focus()
    })
    await page.keyboard.type('测试文字')
    await page.keyboard.press('Control+z')
    assert.equal(await mask.count(), 1, '输入框内按快捷键不得误撤销画布遮挡框')
  })

  // 固定设备特征，避免执行测试的电脑内存影响 OCR 引擎选择。
  async function setOcrDevice(page, profile = {}) {
    await page.evaluate(profile => {
      const device = { userAgent: 'Desktop', deviceMemory: 8, maxTouchPoints: 0, userAgentData: undefined, ...profile }
      for (const [key, value] of Object.entries(device)) {
        Object.defineProperty(navigator, key, { value, configurable: true })
      }
    }, profile)
  }

  const runtime = new URL('../public/ocr-runtime/', import.meta.url)
  const missingWorker = !existsSync(new URL('paddle-worker.js', runtime)) && '请先运行 npm run prepare:ocr'
  const missingModels = missingWorker || !['det', 'rec'].every(type =>
    existsSync(new URL('PP-OCRv6_small_' + type + '.tar', runtime))) && '请先运行 npm run prepare:models'

  test('OCR Worker 命中 ETag 时仍保留 WebKit 所需的跨源隔离头', { skip: missingWorker }, async () => {
    const url = new URL('ocr-runtime/paddle-worker.js', server.resolvedUrls.local[0])
    const initial = await fetch(url, { method: 'HEAD' })
    assert.equal(initial.status, 200)
    const etag = initial.headers.get('etag')
    assert.ok(etag)
    const cached = await fetch(url, { method: 'HEAD', headers: { 'If-None-Match': etag } })
    assert.equal(cached.status, 304)
    assert.equal(cached.headers.get('cross-origin-embedder-policy'), 'require-corp')
  })

  // 金额分布于不同分片，按绘制位置核对输出，不从 OCR 返回的矩形反推测试坐标。
  async function orderFile(page) {
    const data = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 720
      canvas.height = 3400
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.font = '32px "Microsoft YaHei", sans-serif'
      ctx.fillStyle = '#222'
      ctx.fillText('联系电话 13900003742', 42, 300)
      for (const [label, y] of [['无线降噪耳机', 710], ['实付金额', 3110]]) {
        ctx.fillStyle = '#333'
        ctx.fillText(label, 42, y)
        ctx.fillStyle = '#ed4308'
        ctx.fillText('¥649.00', 670 - ctx.measureText('¥649.00').width, y)
      }
      return canvas.toDataURL().split(',')[1]
    })
    return { name: 'order.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') }
  }

  function trackRuntime(page) {
    const requests = []
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname.startsWith('/ocr-runtime/')) {
        requests.push(request.method() + ' ' + url.pathname.split('/').pop())
      }
    })
    return requests
  }

  async function startOrder(page, file) {
    await page.locator('input[type=file]').setInputFiles(file)
    await page.locator('[data-purpose-option="public_post"]').click()
    await page.locator('.picture:not(.unmeasured)').waitFor()
  }

  async function checkDownload(page, regions) {
    const button = name => page.getByRole('button', { name, exact: true })
    await button('预览处理结果').click()
    const preview = await page.getByAltText('即将交付的处理副本').evaluate(async (img, regions) => {
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      ctx.drawImage(img, 0, 0)
      const black = regions.map(rect => ctx.getImageData(...rect).data.every((n, i) => n === (i % 4 === 3 ? 255 : 0)))
      const corner = Array.from(ctx.getImageData(0, 0, 1, 1).data)
      const bytes = await (await fetch(img.src)).arrayBuffer()
      return { black, corner, digest: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))) }
    }, regions)
    assert.deepEqual(preview.black, regions.map(() => true))
    assert.deepEqual(preview.corner, [255, 255, 255, 255])
    const [download] = await Promise.all([page.waitForEvent('download'), button('确认并下载').click()])
    assert.equal(hash('sha256', await readFile(await download.path())), Buffer.from(preview.digest).toString('hex'))
  }

  test('桌面和低内存移动网页实际加载 Paddle，分片金额联动遮挡，预览与下载相同', { skip: missingModels }, async t => {
    const desktop = await openPage(t, false)
    await setOcrDevice(desktop)
    const mobile = await openPage(t, false, devices['Pixel 7'])
    await mobile.evaluate(() => { Object.defineProperty(navigator, 'deviceMemory', { value: 4 }) })
    const file = await orderFile(desktop)
    for (const page of [desktop, mobile]) {
      const requests = trackRuntime(page)
      await startOrder(page, file)
      await page.locator('.field-row').first().waitFor({ timeout: 50_000 })
      for (const asset of ['paddle-worker.js', 'PP-OCRv6_small_det.tar', 'PP-OCRv6_small_rec.tar', 'ort-wasm-simd-threaded.jsep.wasm']) {
        assert.equal(requests.filter(r => r === 'GET ' + asset).length, 1, asset)
      }
      assert.ok(!requests.some(r => /worker\.min\.js|traineddata/.test(r)))
      const price = page.getByRole('checkbox', { name: /649.*2 处/ })
      assert.equal(await price.isChecked(), true)
      await checkDownload(page, [[572, 694, 90, 10], [572, 3094, 90, 10]])
    }
  })

  test('低内存桌面直接使用 Tesseract，移动网页模型缺失或加载失败时只回退一次', { skip: missingWorker }, async t => {
    for (const failure of ['desktop', 'HEAD', 'GET']) {
      const page = await openPage(t, false)
      const mobile = failure !== 'desktop'
      await setOcrDevice(page, { userAgent: mobile ? 'iPhone' : 'Desktop', deviceMemory: 2 })
      const requests = trackRuntime(page)
      await page.route('**/ocr-runtime/*.tar', route => {
        // 区分探测失败与探测成功后 Worker 无法读取模型。
        if (failure === 'GET' && route.request().method() === 'HEAD') {
          return route.fulfill({ status: 200, headers: { 'Content-Length': '1024' } })
        }
        return route.fulfill({ status: 404 })
      })
      await startOrder(page, await orderFile(page))
      await page.getByRole('checkbox', { name: /手机号码/ }).waitFor({ timeout: 50_000 })
      assert.equal(requests.some(r => r.endsWith('.tar')), mobile)
      assert.equal(requests.includes('GET paddle-worker.js'), failure === 'GET')
      assert.equal(requests.filter(r => r === 'GET worker.min.js').length, 1)
    }
  })

  test('移动网页在整图加载中可框选，局部使用 Tesseract，Paddle 返回后保留手动框', { skip: missingModels }, async t => {
    const page = await openPage(t, false)
    await setOcrDevice(page, { userAgent: 'Macintosh', maxTouchPoints: 5, deviceMemory: 4 })
    const requests = trackRuntime(page)
    const gate = Promise.withResolvers()
    await page.route('**/ocr-runtime/paddle-worker.js', async route => {
      await gate.promise
      await route.continue()
    })
    const loading = page.waitForRequest('**/ocr-runtime/paddle-worker.js')
    await startOrder(page, await orderFile(page))
    await loading
    const manual = page.locator('[data-area-id="manual-1"]')
    const local = page.waitForRequest('**/ocr-runtime/worker.min.js')
    let style
    try {
      await page.locator('.canvas-area').press('Enter')
      await manual.waitFor()
      style = await manual.getAttribute('style')
      await local
    } finally {
      gate.resolve()
    }
    await page.locator('.field-row').first().waitFor({ timeout: 50_000 })
    assert.equal(await manual.getAttribute('style'), style)
    assert.equal(requests.filter(r => r === 'GET worker.min.js').length, 1)
    assert.equal(requests.filter(r => r === 'GET paddle-worker.js').length, 1)
  })

  test('移动网页两个引擎都不可用时仍可框选并交付实际 PNG', async t => {
    const page = await openPage(t, false)
    await setOcrDevice(page, { userAgent: 'iPad', deviceMemory: 4 })
    const requests = trackRuntime(page)
    await page.route('**/ocr-runtime/**', route => route.fulfill({ status: 404 }))
    await startOrder(page, await orderFile(page))
    await page.getByText('识别不可用，请手动框选').waitFor()
    assert.ok(requests.some(r => r.endsWith('.tar')))
    assert.ok(requests.some(r => r.endsWith('.traineddata.gz')))
    // 按图片坐标拖出覆盖电话的框。长图默认按宽度展示，视口中心不等于图片中心。
    const box = await page.locator('.picture').boundingBox()
    await page.mouse.move(box.x + box.width * 0.03, box.y + box.height * 0.04)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.95, box.y + box.height * 0.12, { steps: 4 })
    await page.mouse.up()
    await page.locator('[data-area-id="manual-1"]').waitFor()
    await checkDownload(page, [[220, 280, 160, 15]])
  })

  test('移动网页整图未提取字段时仅回退一次', { skip: missingModels }, async t => {
    const page = await openPage(t, false)
    await setOcrDevice(page, { userAgentData: { mobile: true }, deviceMemory: 2 })
    const requests = trackRuntime(page)
    const count = await page.evaluate(async () => {
      const { localRecognizer } = await import('/src/ocr/index.ts')
      const canvas = document.createElement('canvas')
      const { width, height } = canvas
      const file = await new Promise(resolve => canvas.toBlob(resolve))
      const fields = await localRecognizer.recognize({ file, width, height }, new AbortController().signal)
      return fields.length
    })
    assert.equal(count, 0)
    assert.deepEqual(requests.filter(r => r.includes('worker')), ['GET paddle-worker.js', 'GET worker.min.js'])
  })

  test('移动网页下载模型时换图或返回选图会终止旧 Worker，不启动备用识别', { skip: missingModels }, async t => {
    for (const action of ['载入示例', '重新选图']) {
      const page = await openPage(t, false)
      await setOcrDevice(page, { userAgent: 'Android', deviceMemory: 4 })
      const requests = trackRuntime(page)
      const gate = Promise.withResolvers()
      await page.route('**/ocr-runtime/*.tar', async route => {
        if (route.request().method() === 'GET') await gate.promise
        await route.continue()
      })
      const loading = page.waitForRequest(r => r.method() === 'GET' && r.url().endsWith('.tar'))
      await startOrder(page, await orderFile(page))
      await loading
      const worker = page.workers().find(w => w.url().endsWith('paddle-worker.js'))
      assert.ok(worker)
      const closed = worker.waitForEvent('close')
      try {
        await page.getByRole('button', { name: action, exact: true }).click()
        await closed
      } finally {
        gate.resolve()
      }
      if (action === '载入示例') {
        await page.getByRole('checkbox', { name: /收件人/ }).waitFor()
        assert.equal(await page.getByText(/649.*2 处/).count(), 0)
      } else {
        await page.getByRole('button', { name: '使用示例订单' }).waitFor()
        assert.equal(await page.locator('.picture').count(), 0)
      }
      assert.ok(!requests.some(r => /worker\.min\.js|traineddata/.test(r)))
    }
  })

  test('Tesseract 横向订单保留商品和独立合计两处同额遮挡位置', async t => {
    const page = await openPage(t, false)
    const positions = await page.evaluate(async () => {
      const { tesseractRecognizer } = await import('/src/ocr/local.ts')
      const canvas = document.createElement('canvas')
      canvas.width = 1600
      canvas.height = 900
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, 1600, 900)
      ctx.fillStyle = '#222'
      ctx.font = '28px Arial, sans-serif'
      ctx.fillText('Item', 80, 660)
      ctx.fillText('¥38.50', 630, 660)
      ctx.fillText('Total', 1060, 230)
      ctx.font = 'bold 34px Arial, sans-serif'
      ctx.fillText('¥38.50', 1400, 230)
      const blob = await new Promise(resolve => canvas.toBlob(resolve))
      const file = new File([blob], 'order.png', { type: 'image/png' })
      const fields = await tesseractRecognizer.recognize(
        { file, width: canvas.width, height: canvas.height }, new AbortController().signal)
      return fields.filter(f => f.kind === 'price').flatMap(f => f.occurrences.map(o => o.rect))
    })
    for (const [x, y] of [[675, 650], [1450, 220]]) {
      assert.ok(positions.some(r => r && r.x <= x && x < r.x + r.width && r.y <= y && y < r.y + r.height))
    }
  })

  test('模型缺失时回退，超时直接退出，识别取消时释放迟到的位图', async t => {
    const page = await openPage(t, false)
    await setOcrDevice(page)
    await page.route('**/ocr-runtime/*.tar', route => route.fulfill({ status: 404 }))
    const result = await page.evaluate(async () => {
      const { localRecognizer, tesseractRecognizer } = await import('/src/ocr/local.ts')
      const image = { width: 10, height: 10, file: new File([], 'test.png') }
      const run = () => localRecognizer.recognize(image, new AbortController().signal)
      let fallback = 0
      const original = tesseractRecognizer.recognize
      tesseractRecognizer.recognize = async () => { fallback++; return [] }
      await run()
      const timeout = AbortSignal.timeout
      const deadline = new AbortController()
      AbortSignal.timeout = ms => ms === 45000 ? deadline.signal : timeout(ms)
      const request = run()
      deadline.abort(new DOMException('超时', 'TimeoutError'))
      const expired = await request.then(() => '', error => error.name)
      AbortSignal.timeout = timeout

      const abort = new AbortController()
      let closed = 0
      window.createImageBitmap = async () => {
        abort.abort()
        return { close() { closed++ } }
      }
      const stopped = await original(image, abort.signal).then(() => '', error => error.name)
      await new Promise(resolve => setTimeout(resolve, 0))
      return { fallback, expired, stopped, closed }
    })
    assert.deepEqual(result, { fallback: 1, expired: 'TimeoutError', stopped: 'AbortError', closed: 1 })
  })

  test('Paddle 贴边框可重试，退化框被过滤，尺寸不符不启动备用引擎', async t => {
    const page = await openPage(t, false)
    await setOcrDevice(page)
    await page.route('**/ocr-runtime/*.tar', route => route.fulfill({
      status: 200, contentType: 'application/octet-stream', headers: { 'Content-Length': '5' },
    }))
    // 只模拟本地检测器响应，仍经过真实 SDK、画布裁剪与字段转换。
    await page.route('**/ocr-runtime/paddle-worker.js', route => route.fulfill({
      contentType: 'text/javascript',
      headers: { 'Cross-Origin-Embedder-Policy': 'require-corp' },
      body: `
        let calls = 0
        self.onmessage = ({ data: { requestId, type } }) => {
          const items = [
            { poly: [[-0.5, -1], [101, 51]], text: '13800000268', score: 0.6 },
            { poly: [[3, 3], [3, 10]], text: '13900003742', score: 0.99 },
          ]
          const retry = { ...items[0], text: '13800000269', score: 0.95 }
          const payload = type === 'predict' ? [{ items: calls++ ? [retry] : items }] : {}
          self.postMessage({ kind: 'worker-transport-response', requestId, status: 'success', payload })
        }`,
    }))
    const result = await page.evaluate(async () => {
      const { localRecognizer, tesseractRecognizer } = await import('/src/ocr/local.ts')
      const canvas = document.createElement('canvas')
      canvas.width = 100
      canvas.height = 50
      const file = await new Promise(resolve => canvas.toBlob(resolve))
      let fallback = 0
      tesseractRecognizer.recognize = async () => { fallback++; return [] }
      const recognize = width => localRecognizer.recognize({ width, height: 50, file }, new AbortController().signal)
      const error = await recognize(99).then(() => '', e => e.message)
      const fields = await recognize(100)
      return { error, fallback, count: fields.length, retried: fields[0]?.value === '13800000269',
        review: fields[0]?.needsTextReview, rect: fields[0]?.occurrences[0].rect }
    })
    assert.deepEqual(result, { error: 'INVALID_SIZE', fallback: 0, count: 1, retried: true, review: true,
      rect: { x: 0, y: 0, width: 100, height: 50 } })
  })

  test('卡片拖动与右侧排序同步，单击仍可调档，撤销及键盘调序不改变授权', async t => {
    const page = await openPage(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await button('信息卡').click()
    await button('进入信息卡').click()
    const price = button('调整单价展示粒度')
    const product = button('调整商品名称展示粒度')
    await price.waitFor()
    const order = () => page.locator('.card-sheet [data-sort-id]').evaluateAll(rows => rows.map(r => r.dataset.sortId))
    const side = () => page.locator('[data-card-field-id]:has(input:checked)').evaluateAll(rows => rows.map(r => r.dataset.cardFieldId))
    assert.deepEqual(await order(), ['price', 'product'])
    assert.equal(await page.locator('.grip, [aria-label^="上移"], [aria-label^="下移"]').count(), 0)
    await price.dragTo(product)
    await price.waitFor()
    assert.deepEqual(await order(), ['product', 'price'])
    assert.deepEqual(await side(), await order())
    assert.equal(await page.locator('.quick-bar').count(), 0)
    await price.click()
    await button('66%').click()
    await price.waitFor()
    assert.deepEqual(await order(), ['product', 'price'])
    await button('撤销').click()
    await price.waitFor()
    await button('撤销').click()
    await price.waitFor()
    assert.deepEqual(await order(), ['price', 'product'])
    await page.locator('[data-card-field-id="phone"] input').press('Alt+ArrowUp')
    assert.equal(await page.locator('[data-card-field-id]').first().getAttribute('data-card-field-id'), 'phone')
    assert.deepEqual(await side(), ['price', 'product'])
  })

  test('连续五次往返保留原图手动框、信息卡排序、手选区间和自选照片，每次重新生成预览', async t => {
    const page = await openPage(t)
    const button = name => page.getByRole('button', { name, exact: true })
    const enter = async () => {
      await button('信息卡').click()
      assert.match(await page.locator('#mode-description').innerText(), /预计展示 2 项/)
      await button('进入信息卡').click()
    }
    await page.getByRole('radio', { name: '推荐朋友' }).check()
    const box = await page.locator('.picture:not(.unmeasured)').boundingBox()
    await page.mouse.move(box.x + box.width * .75, box.y + box.height * .17)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * .93, box.y + box.height * .30, { steps: 4 })
    await page.mouse.up()
    const manual = page.locator('[data-area-id="manual-1"]')
    const rect = await manual.getAttribute('style')
    await enter()
    await button('编辑单价').click()
    await button('精细区间').click()
    const product = page.getByRole('checkbox', { name: '展示商品名称' })
    await product.press('Alt+ArrowUp')
    await product.press('Alt+ArrowUp')
    await button('更换照片').click()
    const crop = await cropBounds(page)
    await page.mouse.move(crop.x + crop.width * .08, crop.y + crop.height * .20)
    await page.mouse.down()
    await page.mouse.move(crop.x + crop.width * .22, crop.y + crop.height * .34)
    await page.mouse.up()
    const selection = page.locator('.crop-source .selection')
    const saved = await selection.getAttribute('style')
    await button('使用选区').click()
    const preview = page.getByAltText('即将交付的处理副本')
    const urls = new Set()
    for (let i = 0; i < 5; i++) {
      await button('调整商品照片').waitFor()
      urls.add(await preview.getAttribute('src'))
      await button('原图遮挡').click()
      if (!i) await button('确认返回').click()
      assert.equal(await page.locator('.picture .mask').count(), 7)
      assert.equal(await manual.getAttribute('style'), rect)
      assert.equal(await page.getByRole('checkbox', { name: /商品名称/ }).isChecked(), false)
      assert.ok(await page.getByRole('checkbox', { name: /单价/ }).isChecked())
      await enter()
      assert.deepEqual(await page.locator('.card-row-value').allTextContents(), ['H7 无线降噪耳机', '约 600–700 元'])
      assert.ok(await button('撤销').isDisabled())
      await button('更换照片').click()
      assert.equal(await selection.getAttribute('style'), saved)
      await button('取消').click()
    }
    await button('调整商品照片').waitFor()
    urls.add(await preview.getAttribute('src'))
    assert.equal(urls.size, 6)
  })

  async function delayRecognition(page) {
    await page.evaluate(async () => {
      const { localRecognizer } = await import('/src/ocr/index.ts')
      localRecognizer.recognize = () => new Promise((resolve, reject) => { window.finishOcr = resolve; window.failOcr = reject })
      localRecognizer.recognizeRegion = async (_, rect, id) => {
        window.localRect = rect
        return ['other', 'price'].map((kind, i) => ({
          id: 'mask-ocr-' + id + '-' + i, kind, value: i ? '¥49' : '示例备注', sourceMaskId: id,
          occurrences: [{ id: 'local-' + i, rect, sourceMaskId: id }],
        }))
      }
      const canvas = document.createElement('canvas')
      canvas.width = 600
      canvas.height = 400
      const blob = await new Promise(resolve => canvas.toBlob(resolve))
      const transfer = new DataTransfer()
      transfer.items.add(new File([blob], 'late.png', { type: 'image/png' }))
      const input = document.querySelector('input[type=file]')
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await page.waitForFunction(() => !!window.finishOcr)
    await page.locator('.picture:not(.unmeasured)').waitFor()
  }

  for (const entry of ['识别成功', '识别失败']) {
    test(entry + '在整图识别完成前及照片与新字段重叠时阻止交付', async t => {
      const page = await openPage(t)
      const button = name => page.getByRole('button', { name, exact: true })
      await page.locator('.field-row').first().waitFor()
      await delayRecognition(page)
      await page.locator('.canvas-area').press('Enter')
      await page.waitForFunction(() => !!window.localRect)
      await button('信息卡').click()
      await button('进入信息卡').click()
      await page.locator('[data-card-field-id^="mask-ocr-"] input').first().check()
      const action = button('确认并下载')
      await action.waitFor()
      await button('添加照片').click()
      const box = await cropBounds(page)
      await page.mouse.move(box.x + box.width * .02, box.y + box.height * .02)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * .22, box.y + box.height * .18)
      await page.mouse.up()
      await button('使用选区').click()
      await page.getByText(/正在检查整张图片/).waitFor()
      assert.equal(await action.count(), 0)
      if (entry === '识别失败') {
        await page.evaluate(() => window.failOcr(new Error('offline')))
        await page.getByText(/整图识别失败，照片可能包含隐私信息/).waitFor()
      } else {
        await page.evaluate(() => window.finishOcr([{
          id: 'late', kind: 'phone', value: '13800000000',
          occurrences: [{ id: 'late-1', rect: { x: 20, y: 20, width: 100, height: 24 } }],
        }]))
        await page.getByText(/照片与字段或遮挡框重叠/).waitFor()
      }
      assert.equal(await action.count(), 0)
      assert.equal(await page.getByAltText('即将交付的处理副本').count(), 0)
      await button('移除照片').click()
      await action.waitFor()
      await page.getByAltText('即将交付的处理副本').waitFor()
    })
  }

  test('中断首次照片框选时清空草稿，重新框选中断时还原正常松手的选区', async t => {
    const page = await openPage(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await button('信息卡').click()
    await button('进入信息卡').click()
    await button('移除照片').click()
    await button('添加照片').click()
    const area = page.locator('.crop-source')
    const box = await cropBounds(page)
    async function drag(offset, interrupt) {
      await page.mouse.move(box.x + box.width * offset, box.y + box.height * .18)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * .25, box.y + box.height * .36)
      if (interrupt) await area.dispatchEvent(interrupt, { pointerId: 1, pointerType: 'mouse' })
      await page.mouse.up()
    }
    await drag(.06, 'pointercancel')
    assert.equal(await area.locator('.selection').count(), 0)
    assert.ok(await button('使用选区').isDisabled())
    await drag(.06)
    assert.ok(await button('使用选区').isEnabled())
    const saved = await area.locator('.selection').getAttribute('style')
    await drag(.14, 'lostpointercapture')
    assert.equal(await area.locator('.selection').getAttribute('style'), saved)
    await button('使用选区').click()
    await button('调整商品照片').waitFor()
  })

  test('整图识别迟到时保留手动卡片选择，暂停旧预览，清除识别前的撤销历史', async t => {
    const page = await openPage(t)
    await page.locator('.field-row').first().waitFor()
    await delayRecognition(page)
    const button = name => page.getByRole('button', { name, exact: true })
    await page.locator('.canvas-area').press('Enter')
    await button('信息卡').click()
    await button('进入信息卡').click()
    await page.getByText('请至少勾选一项展示内容').waitFor()
    const local = page.locator('[data-card-field-id^="mask-ocr-"] input')
    await local.nth(0).check()
    await local.nth(1).check()
    await button('确认并下载').waitFor()
    await page.getByAltText('即将交付的处理副本').waitFor()
    assert.equal(await button('撤销').isEnabled(), true)
    await page.evaluate(() => window.finishOcr([
      { id: 'merged', kind: 'price', value: '¥49', occurrences: [{ id: 'p', rect: window.localRect }] },
      { id: 'new', kind: 'product', value: '测试商品',
        occurrences: [{ id: 'n', rect: { x: 10, y: 10, width: 100, height: 20 } }] },
    ]))
    await page.locator('[data-card-field-id="new"]').waitFor()
    assert.equal(await local.count(), 1)
    assert.ok(await local.isChecked())
    for (const id of ['merged', 'new']) {
      assert.equal(await page.locator('[data-card-field-id="' + id + '"] input').isChecked(), false)
    }
    assert.equal(await button('撤销').isDisabled(), true)
    assert.equal(await button('重做').isDisabled(), true)
    assert.match(await page.locator('.feedback').innerText(), /识别结果已更新/)
    assert.equal(await page.getByAltText('即将交付的处理副本').count(), 0)
    await button('重新生成').click()
    await page.getByAltText('即将交付的处理副本').waitFor()
    assert.deepEqual(await page.locator('.card-row-value').allTextContents(), ['示例备注'])
  })

  const word = (text, x, y, width, confidence = 95) => ({
    text, confidence, bbox: { x0: x, y0: y, x1: x + width, y1: y + 20 },
  })

  async function uploadOrder(page, lines) {
    await page.locator('.field-row').first().waitFor()
    await page.evaluate(async lines => {
      const { localRecognizer, extractFields } = await import('/src/ocr/index.ts')
      localRecognizer.recognize = async image => extractFields(lines, image)
      const canvas = document.createElement('canvas')
      canvas.width = 600
      canvas.height = 400
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, 600, 400)
      ctx.fillStyle = '#2864c8'
      ctx.font = '16px sans-serif'
      for (const { text, bbox } of lines.flat()) ctx.fillText(text, bbox.x0, bbox.y0 + 16, bbox.x1 - bbox.x0)
      const file = new File([await new Promise(resolve => canvas.toBlob(resolve))], 'mixed.png', { type: 'image/png' })
      const input = document.querySelector('input[type=file]')
      const transfer = new DataTransfer()
      transfer.items.add(file)
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }, lines)
  }

  test('同一行的单价和点分手机号在原图自动遮黑，授权商品和地址的卡片不夹带两者', async t => {
    const page = await openPage(t)
    await uploadOrder(page, [
      [word('商品名称：无线耳机', 30, 30, 180), word('单价（元）：', 250, 30, 110), word('649.00', 380, 30, 80)],
      [word('收货地址：测试市示例路88号', 30, 100, 260), word('138.0000.0268', 320, 100, 170)],
    ])
    const button = name => page.getByRole('button', { name, exact: true })
    const image = page.getByAltText('即将交付的处理副本')
    await page.getByRole('checkbox', { name: /商品名称/ }).waitFor()
    const checked = await page.getByRole('checkbox', { checked: true }).allInnerTexts()
    assert.deepEqual({
      price: checked.some(text => text.includes('649.00')),
      phone: checked.some(text => text.includes('手机号码')),
    }, { price: true, phone: true }, '单价和手机号都应单独勾选')
    await button('预览处理结果').click()
    const masked = await image.evaluate(async img => {
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const black = (x, y, width) => ctx.getImageData(x, y, width, 20).data
        .every((v, i) => v === (i % 4 === 3 ? 255 : 0))
      return { price: black(380, 30, 80), phone: black(320, 100, 170), product: black(30, 30, 180) }
    })
    assert.deepEqual(masked, { price: true, phone: true, product: false })
    await button('返回修改').click()
    await button('信息卡').click()
    await button('进入信息卡').click()
    assert.deepEqual(await page.locator('.card-row-value').allInnerTexts(), ['无线耳机', '约 500–1000 元'])
    await page.getByRole('radio', { name: '自己选择' }).check()
    for (const label of ['商品名称', '收货地址']) {
      const row = page.locator('[data-card-field-id]').filter({ hasText: label })
      await row.getByRole('checkbox').check()
    }
    assert.deepEqual(await page.locator('.card-row-value').allInnerTexts(), ['无线耳机', '测试市示例路88号'])
    // 用仅含两项授权文本的成图比对实时预览文件，避免只检查编辑面板。
    assert.ok(await image.evaluate(async img => {
      const { renderAndVerify } = await import('/src/output/index.ts')
      const expected = await renderAndVerify({ mode: 'card', rows: [
        { label: '商品名称', text: '无线耳机', corrected: false },
        { label: '收货地址', text: '测试市示例路88号', corrected: false },
      ] })
      const actual = new Uint8Array(await (await fetch(img.src)).arrayBuffer())
      const bytes = new Uint8Array(await expected.arrayBuffer())
      return actual.length === bytes.length && actual.every((v, i) => v === bytes[i])
    }))
  })

  test('混合订单单独提示漏遮项，整行定位的低置信度地址须核对再授权', async t => {
    const page = await openPage(t)
    await uploadOrder(page, [
      [word('13800000268', 30, 30, 140)],
      [word('13800000268', 30, 90, 140, 30)],
      [word('订单编号：JE202612081036', 30, 150, 260)],
      [...'测试市示例路88号'].map((s, i) => word(s, 30 + i * 20, 220, 20, i === 6 ? 5 : 95)),
    ])
    const notice = /手机号码.*逐处.*框选/
    await page.locator('.panel').getByText(notice).waitFor()
    assert.equal(await page.getByRole('checkbox', { name: /手机号码/ }).count(), 0)
    for (const name of [/订单编号/, /收货地址/]) assert.ok(await page.getByRole('checkbox', { name }).isChecked())
    assert.equal(await page.locator('.picture .mask').count(), 2)
    const button = name => page.getByRole('button', { name, exact: true })
    await button('预览处理结果').click()
    await page.locator('#preview-guidance').getByText(notice).waitFor()
    await button('返回修改').click()
    await button('信息卡').click()
    await button('进入信息卡').click()
    const address = page.locator('[data-card-field-id]').filter({ hasText: '收货地址' })
    const allow = address.getByRole('checkbox', { name: '展示收货地址' })
    await allow.click()
    await address.getByText(/地址文字需核对/).waitFor()
    assert.equal(await page.locator('.card-row-value').count(), 0)
    await button('核对字段').click()
    assert.ok(await button('完整显示').isDisabled())
    await button('确认文字无误').click()
    assert.equal(await page.locator('.card-row-value').count(), 0)
    await allow.click()
    assert.equal(await address.locator('.card-row-value').innerText(), '测试市示例路88号')
    await page.getByAltText('即将交付的处理副本').waitFor()
    assert.match(await page.locator('#preview-guidance').innerText(), /地址中的电话/)
  })

  test('原图模式隐藏部分脱敏选项，且对缺坐标字段拦截自动隐藏并支持清除无效选择后手动框预览', async t => {
    const page = await openPage(t)
    await page.locator('.picture img').waitFor({ state: 'visible' })

    // 1. 在原图中只能选择遮挡或保留，信息卡入口在工具栏。
    await page.getByRole('button', { name: '编辑手机号码', exact: true }).click()
    const pills = page.locator('.field-dialog .visibility-pills button')
    assert.deepEqual(await pills.allInnerTexts(), ['遮挡', '保留'])
    assert.doesNotMatch(await page.locator('.field-dialog').innerText(), /信息卡|修正|还原识别值/)
    assert.equal(await page.locator('.field-dialog input').count(), 0)

    await page.keyboard.press('Escape')

    // 2. 在浏览器内挂载带「两处出现、一处 rect: null」字段及残留无效选择的真实 Editor + Session
    await page.evaluate(async () => {
      const { createApp, defineComponent, h, shallowRef, ref } = await import('/node_modules/.vite/deps/vue.js')
      const { createSession } = await import('/src/app/index.ts')
      const { Editor } = await import('/src/editor/index.ts')
      const { basicRules } = await import('/src/rules/index.ts')
      const { encodePng, renderAndVerify } = await import('/src/output/index.ts')

      const canvas = document.createElement('canvas')
      canvas.width = 400
      canvas.height = 300
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, 400, 300)
      const file = await encodePng(canvas, 'partial.png')
      const image = { file, width: 400, height: 300 }

      const unlocatedPhone = {
        id: 'phone',
        kind: 'phone',
        value: '138 0000 0268',
        occurrences: [
          { id: 'p1', rect: { x: 40, y: 40, width: 120, height: 32 } },
          { id: 'p2', rect: null },
        ],
      }

      const session = createSession(image, 'public_post', {
        rules: basicRules,
        renderAndVerify,
        recognizer: { async recognize() { return [unlocatedPhone] } },
      })
      await session.recognize()
      // 注入一条残留的无效 hidden 选择，模拟异常或跨模式遗留状态
      session.update({
        ...session.editorProps().edits,
        choices: [{ fieldId: 'phone', visibility: 'hidden' }],
      })

      const host = document.createElement('div')
      host.id = 'unlocated-harness'
      document.body.innerHTML = ''
      document.body.appendChild(host)

      const state = shallowRef(session.editorProps())
      const previewState = ref('IDLE')

      const Root = defineComponent({
        setup() {
          return () => h('div', [
            h(Editor, {
              ...state.value,
              onPreview: async () => {
                previewState.value = 'PENDING'
                try {
                  const res = await session.preview()
                  previewState.value = res.file.size > 0 ? 'OK' : 'EMPTY'
                } catch (err) {
                  previewState.value = err instanceof Error ? err.message : String(err)
                }
              },
              'onUpdate:edits': (next) => {
                session.update(next)
                state.value = session.editorProps()
              },
            }),
            h('output', { id: 'preview-result' }, previewState.value),
          ])
        },
      })
      createApp(Root).mount(host)
    })

    const harness = page.locator('#unlocated-harness')
    const checkbox = harness.locator('[data-field="phone"] [role="checkbox"]')
    assert.equal(await checkbox.count(), 0)
    assert.equal(await harness.locator('[data-area-id^="spot:"]').count(), 0)
    assert.match(await harness.locator('.manual').innerText(), /手机号码.*逐处.*框选/)

    // 手动补画一个遮挡框
    const pic = harness.locator('.picture')
    const box = await pic.boundingBox()
    assert.ok(box)
    await page.mouse.move(box.x + 30, box.y + 30)
    await page.mouse.down()
    await page.mouse.move(box.x + 180, box.y + 90, { steps: 4 })
    await page.mouse.up()
    await harness.locator('[data-area-id="manual-1"]').waitFor({ state: 'visible' })

    // 未清除无效选择前预览会被规则层拦截为 REVIEW_FIELD
    await harness.getByRole('button', { name: '预览处理结果' }).click()
    await page.waitForFunction(() => {
      const text = document.querySelector('#preview-result')?.textContent
      return text && text !== 'IDLE' && text !== 'PENDING'
    })
    assert.equal(await page.locator('#preview-result').innerText(), 'REVIEW_FIELD')

    // 点击「清除无效选择」后，手动框仍保留，且再次点击预览正常生成 PNG
    await harness.getByRole('button', { name: '清除无效选择', exact: true }).click()
    assert.equal(await harness.locator('[data-area-id="manual-1"]').count(), 1, '清除无效选择不得丢失手动框')

    assert.equal(await checkbox.count(), 0, '清除无效选择后仍不展示无法定位的字段')

    await harness.getByRole('button', { name: '预览处理结果' }).click()
    await page.waitForFunction(() => document.querySelector('#preview-result')?.textContent === 'OK')
    assert.equal(await page.locator('#preview-result').innerText(), 'OK')
  })

  async function openPublicWithEmptyRegion(t) {
    const page = await openPage(t, false)
    const button = name => page.getByRole('button', { name, exact: true })
    await page.evaluate(async () => {
      const { localRecognizer } = await import('/src/ocr/index.ts')
      localRecognizer.recognizeRegion = async () => []
    })
    await button('使用示例订单').click()
    await page.locator('[data-purpose-option="public_post"]').click()
    return { page, button }
  }

  // 让手动框只覆盖部分原文。卡片全文被拦截后，回到原图仅删除额外的手动框。
  async function blockFullThenRemoveMask(page, button, field) {
    const box = await page.locator(`.picture:not(.unmeasured) [data-area-id^="spot:${field}:"]`).boundingBox()
    assert.ok(box)
    await page.mouse.move(box.x - 22, box.y)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 3, box.y + box.height, { steps: 4 })
    await page.mouse.up()
    await page.getByText('遮挡区为图片，暂不做后续处理').waitFor()
    await button('信息卡').click()
    await button('进入信息卡').click()
    const row = page.locator(`[data-card-field-id="${field}"]`)
    await row.getByRole('checkbox').check()
    await row.getByText('手动框冲突，未展示').waitFor()
    await button('原图遮挡').click()
    await button('确认返回').click()
    const manual = page.locator('[data-area-id="manual-1"]')
    await manual.click()
    await button('删除手动框').click()
    await manual.waitFor({ state: 'detached' })
    return row
  }

  for (const entry of ['原图', '信息卡']) {
    for (const selected of [true, false]) {
      test(`单价全文被拦截后，在${entry}切换用途仍须重新授权（${selected ? '已手选精细区间' : '仅自动推荐'}）`, async t => {
        const { page, button } = await openPublicWithEmptyRegion(t)
        if (selected) {
          await button('信息卡').click()
          await button('进入信息卡').click()
          await button('编辑单价').click()
          await button('精细区间').click()
          await page.getByText('约 600–700 元', { exact: true }).waitFor()
          await button('原图遮挡').click()
          await button('确认返回').click()
        }
        const row = await blockFullThenRemoveMask(page, button, 'price')
        const recommend = page.getByRole('radio', { name: '推荐朋友' })
        if (entry === '原图') await recommend.check()
        await button('信息卡').click()
        assert.match(await page.locator('#mode-description').innerText(), /预计展示 1 项/)
        await button('进入信息卡').click()
        if (entry === '信息卡') await recommend.check()
        const preview = page.getByAltText('即将交付的处理副本')
        await preview.waitFor()
        const price = row.getByRole('checkbox')
        assert.equal(await price.isChecked(), false)
        assert.deepEqual(await page.locator('.card-row-value').allTextContents(), ['H7 无线降噪耳机'])
        await price.check()
        await preview.waitFor()
        assert.equal(await row.locator('.card-row-value').innerText(), '¥649.00')
      })
    }
  }

  test('公开晒单删除额外手动框后，被拦截的手机号仍不计入预计展示项和卡片预览', async t => {
    const { page, button } = await openPublicWithEmptyRegion(t)
    const originalPhone = page.getByRole('checkbox', { name: /手机号码/ })
    await originalPhone.uncheck()
    await originalPhone.check()
    const row = await blockFullThenRemoveMask(page, button, 'phone')
    const phone = row.getByRole('checkbox')
    assert.ok(await originalPhone.isChecked())
    await button('信息卡').click()
    assert.match(await page.locator('#mode-description').innerText(), /预计展示 2 项/)
    await button('进入信息卡').click()
    await page.getByAltText('即将交付的处理副本').waitFor()
    assert.equal(await phone.isChecked(), false)
    assert.deepEqual(await page.locator('.card-row-value').allTextContents(), ['约 500–1000 元', 'H7 无线降噪耳机'])
    await phone.check()
    assert.equal(await row.locator('.card-row-value').innerText(), '138 0000 0268')
  })

  test('局部识别关联手机号后，Ctrl+Z 撤销画框不能恢复旧卡片全文许可', async t => {
    const page = await openPage(t, false)
    const button = name => page.getByRole('button', { name, exact: true })
    await page.evaluate(async () => {
      const { localRecognizer } = await import('/src/ocr/index.ts')
      localRecognizer.recognizeRegion = async (_, rect, sourceMaskId) => [{
        id: 'mask-ocr-' + sourceMaskId + '-1', kind: 'phone', value: '13800000268', sourceMaskId,
        occurrences: [{ id: 'local-phone', rect, sourceMaskId }],
      }]
    })
    await button('使用示例订单').click()
    await page.locator('[data-purpose-option="custom"]').click()
    await button('信息卡').click()
    await button('进入信息卡').click()
    const phone = page.getByRole('checkbox', { name: '展示手机号码' })
    const preview = page.getByAltText('即将交付的处理副本')
    await phone.check()
    await preview.waitFor()
    assert.equal(await page.locator('.card-row-value').innerText(), '138 0000 0268')
    await button('原图遮挡').click()
    await button('确认返回').click()

    // 手动框覆盖示例的手机号区域，等局部识别与整图结果合并后再撤销。
    const picture = page.locator('.picture:not(.unmeasured) img')
    await picture.waitFor()
    const { x, y, sx, sy } = await picture.evaluate(async img => {
      await img.decode()
      const box = img.getBoundingClientRect()
      return { x: box.x, y: box.y, sx: box.width / img.naturalWidth, sy: box.height / img.naturalHeight }
    })
    await page.mouse.move(x + 300 * sx, y + 580 * sy)
    await page.mouse.down()
    await page.mouse.move(x + 580 * sx, y + 650 * sy, { steps: 4 })
    await page.mouse.up()
    await page.getByText('遮挡区文字已关联现有字段').waitFor()
    const manual = page.locator('[data-area-id="manual-1"]')
    await manual.waitFor()
    await page.keyboard.press('Control+z')
    await manual.waitFor({ state: 'detached' })
    await button('信息卡').click()
    assert.match(await page.locator('#mode-description').innerText(), /预计展示 0 项/)
    await button('进入信息卡').click()
    assert.equal(await phone.isChecked(), false)
    assert.equal(await preview.count(), 0)
    await phone.check()
    await preview.waitFor()
    assert.equal(await page.locator('.card-row-value').innerText(), '138 0000 0268')
  })

  test('信息卡单独授权显示手机全文不解除原图手动保护，返回清空历史，预览 PNG 手机号区域保持全黑', async t => {
    const page = await openPage(t)
    await page.locator('.picture img').waitFor({ state: 'visible' })
    const button = (name) => page.getByRole('button', { name, exact: true })

    // 辅助函数：将预览弹窗中的 PNG 图像绘制到离屏画布，断言示例订单手机号区域 (316, 586, 250, 60) 逐像素全黑
    async function assertPhoneRegionAllBlack() {
      const previewImg = page.getByAltText('即将交付的处理副本')
      await previewImg.waitFor({ state: 'visible' })
      const allBlack = await previewImg.evaluate(async (img) => {
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        const ctx = canvas.getContext('2d')
        ctx.drawImage(img, 0, 0)
        const { data } = ctx.getImageData(316, 586, 250, 60)
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 0 || data[i + 3] !== 255) {
            return false
          }
        }
        return true
      })
      assert.equal(allBlack, true, '原图预览 PNG 中手机号矩形区域必须逐像素全黑')
    }

    // 1. 重新勾选手机号，把自动建议改为明确的手动保护。
    const phone = page.getByRole('checkbox', { name: /手机号码/ })
    await phone.click()
    await phone.click()
    assert.ok(await phone.isChecked())
    await button('预览处理结果').click()
    await assertPhoneRegionAllBlack()
    await button('返回修改').click()

    // 2. 公开晒单自动展示价格区间和商品，自己选择清空推荐。
    await button('信息卡').click()
    await button('进入信息卡').click()
    const cardHeadBadge = page.locator('.info-card-head .badge')
    assert.equal(await cardHeadBadge.innerText(), '展示 2 / 7 项')
    await page.getByRole('radio', { name: '自己选择' }).check()
    assert.equal(await cardHeadBadge.innerText(), '展示 0 / 7 项')

    const sideText = page.locator('.card-fields')
    assert.ok(!(await sideText.innerText()).includes('138 0000 0268'))

    // 3. 展开手机号码选择「仅留后四位」，卡片行只显示尾号。
    await button('编辑手机号码').click()
    await page.locator('.field-dialog .visibility-pills').getByRole('button', { name: '仅留后四位', exact: true }).click()
    const phoneCardRowValue = page.locator('[data-card-field-id="phone"] .card-row-value')
    assert.equal(await phoneCardRowValue.innerText(), '*******0268')
    assert.equal(await cardHeadBadge.innerText(), '展示 1 / 7 项')

    // 4. 取消后重新勾选展示全文，随后切回原图。
    const phoneCardRow = page.locator('[data-card-field-id="phone"]')
    await phoneCardRow.getByRole('checkbox').uncheck()
    assert.equal(await cardHeadBadge.innerText(), '展示 0 / 7 项')
    await phoneCardRow.getByRole('checkbox').check()
    assert.equal(await phoneCardRowValue.innerText(), '138 0000 0268')
    assert.equal(await cardHeadBadge.innerText(), '展示 1 / 7 项')

    await button('原图遮挡').click()
    await button('确认返回').click()

    // 紧随卡片用途切换，原图只保留显式手动保护。不能跨模式撤销。
    assert.equal(await button('撤销').isDisabled(), true)
    await page.keyboard.press('Control+z')
    assert.ok(await phone.isChecked())
    assert.equal(await page.locator('.picture .mask').count(), 1)

    // 5. 切回原图后再次预览：手机号区域必须依然逐像素全黑
    await button('预览处理结果').click()
    await assertPhoneRegionAllBlack()
  })
})
