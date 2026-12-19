import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import {
  DEFAULT_SETTINGS,
  isHostProtected,
  normalizeHost,
  sanitizeSettings,
  toggleHostProtection,
  toRegistrableHost,
} from '../extension/shared/settings.ts'
import {
  buildSanitizedFileName,
  decodeChunksToBytes,
  encodeBytesToChunks,
  isFrameMessage,
  isSupportedImageFile,
  PROTOCOL_CHANNEL,
} from '../extension/shared/protocol.ts'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const distExtension = resolve(root, 'dist-extension')
const executablePath = process.env.CHROMIUM_PATH || [
  chromium.executablePath(),
  process.platform === 'win32' ? process.env['ProgramFiles(x86)'] + '/Microsoft/Edge/Application/msedge.exe' : '',
  process.platform === 'win32' ? process.env.ProgramFiles + '/Microsoft/Edge/Application/msedge.exe' : '',
  ...(process.platform === 'win32' ? [
    process.env.ProgramFiles + '/Google/Chrome/Application/chrome.exe',
    process.env.LOCALAPPDATA + '/Google/Chrome/Application/chrome.exe',
  ] : []),
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/microsoft-edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean).find(existsSync)

describe('Edge 扩展配置与协议单元测试', () => {
  test('站点主机名归一化与白名单/全站开关策略正确工作', () => {
    assert.equal(normalizeHost('https://Shop.Example.com:8443/order/123?a=1'), 'shop.example.com')
    assert.equal(normalizeHost('  127.0.0.1:5173/edge-demo.html '), '127.0.0.1')
    assert.equal(normalizeHost(''), '')

    // 默认按白名单启用，本地测试页与主流演示电商主域受保护，其他第三方站点默认不干预
    assert.equal(isHostProtected(DEFAULT_SETTINGS, '127.0.0.1'), true)
    assert.equal(isHostProtected(DEFAULT_SETTINGS, 'localhost'), true)
    assert.equal(isHostProtected(DEFAULT_SETTINGS, 'rate.taobao.com'), true)
    assert.equal(isHostProtected(DEFAULT_SETTINGS, 'aftersale.jd.com'), true)
    assert.equal(isHostProtected(DEFAULT_SETTINGS, 'example.com'), false)
    assert.equal(toRegistrableHost('rate.taobao.com'), 'taobao.com')
    assert.equal(toRegistrableHost('127.0.0.1'), '127.0.0.1')

    // 开启与关闭单个站点
    const added = toggleHostProtection(DEFAULT_SETTINGS, 'https://shop.example.com/refund', true)
    assert.equal(isHostProtected(added, 'shop.example.com'), true)
    const removed = toggleHostProtection(added, 'shop.example.com', false)
    assert.equal(isHostProtected(removed, 'shop.example.com'), false)

    // 主域名白名单自动覆盖同站子域名（适配淘宝/京东等多子域与内嵌客服 iframe），不误伤后缀相似域名
    const ecommerce = toggleHostProtection(DEFAULT_SETTINGS, 'taobao.com', true)
    assert.equal(isHostProtected(ecommerce, 'trade.taobao.com'), true)
    assert.equal(isHostProtected(ecommerce, 'im.taobao.com'), true)
    assert.equal(isHostProtected(ecommerce, 'faketaobao.com'), false)

    // 全局总开关关闭后所有站点均停止拦截
    assert.equal(isHostProtected({ ...added, enabled: false }, '127.0.0.1'), false)

    // 全站模式支持按黑名单单独排除
    const allMode = sanitizeSettings({ ...DEFAULT_SETTINGS, siteMode: 'all' })
    assert.equal(isHostProtected(allMode, 'any-shop.example'), true)
    const excluded = toggleHostProtection(allMode, 'any-shop.example', false)
    assert.equal(isHostProtected(excluded, 'any-shop.example'), false)

    // 非法存储数据应安全回退到默认配置
    const sanitized = sanitizeSettings({ enabled: 'yes', siteMode: 'unknown', defaultPurpose: 'bad', allowedHosts: [123, 'A.COM'] })
    assert.equal(sanitized.enabled, true)
    assert.equal(sanitized.siteMode, 'allowlist')
    assert.equal(sanitized.defaultPurpose, 'customer_support')
    assert.deepEqual(sanitized.allowedHosts, ['a.com'])
  })

  test('图片类型过滤、安全文件名构造与跨窗口二进制分片传输一致', () => {
    assert.equal(isSupportedImageFile({ type: 'image/png', name: 'a.png' }), true)
    assert.equal(isSupportedImageFile({ type: 'image/jpeg', name: 'a.jpg' }), true)
    assert.equal(isSupportedImageFile({ type: '', name: 'ORDER.JPEG' }), true)
    assert.equal(isSupportedImageFile({ type: 'application/pdf', name: 'invoice.pdf' }), false)
    assert.equal(isSupportedImageFile({ type: 'text/plain', name: 'note.png' }), false)

    assert.equal(buildSanitizedFileName('order_2026.jpg'), 'order_2026-justenough.png')
    assert.equal(buildSanitizedFileName('order-justenough.png'), 'order-justenough.png')
    assert.equal(buildSanitizedFileName('C:\\fakepath\\a:b*c?.jpeg'), 'a_b_c_-justenough.png')
    assert.equal(buildSanitizedFileName(''), 'screenshot-justenough.png')

    // 覆盖跨分片二进制编解码与长度篡改检测
    const sample = new Uint8Array(70_000)
    for (let i = 0; i < sample.length; i++) sample[i] = (i * 31 + 7) & 0xff
    const chunks = encodeBytesToChunks(sample, 16_384)
    assert.equal(chunks.length, 5)
    const restored = decodeChunksToBytes(chunks, sample.byteLength)
    assert.deepEqual(restored, sample)
    assert.throws(() => decodeChunksToBytes(chunks, sample.byteLength + 1), /CHUNK_LENGTH_MISMATCH/)

    // 帧消息严格匹配协议通道与一次性 sessionId
    assert.equal(isFrameMessage({ channel: PROTOCOL_CHANNEL, type: 'JE_READY', sessionId: 's-1' }, 's-1'), true)
    assert.equal(isFrameMessage({ channel: PROTOCOL_CHANNEL, type: 'JE_READY', sessionId: 's-2' }, 's-1'), false)
    assert.equal(isFrameMessage({ channel: 'other', type: 'JE_READY', sessionId: 's-1' }, 's-1'), false)
  })

  test('Edge Manifest V3 声明符合最小权限与隔离沙箱规范', async () => {
    const manifest = JSON.parse(await readFile(resolve(root, 'extension/manifest.json'), 'utf8'))
    assert.equal(manifest.manifest_version, 3)
    assert.deepEqual(manifest.permissions, ['storage', 'activeTab', 'scripting'])
    assert.deepEqual(manifest.host_permissions, ['http://*/*', 'https://*/*'])
    assert.match(manifest.content_security_policy.extension_pages, /wasm-unsafe-eval/)
    assert.equal(manifest.content_scripts.some(item => item.world === 'MAIN'), true)
    assert.equal(manifest.content_scripts.some(item => item.world === 'ISOLATED'), true)

    if (existsSync(distExtension)) {
      for (const rel of [
        'manifest.json',
        'background.js',
        'content/intercept.js',
        'content/detached-hook.js',
        'extension/editor/index.html',
        'extension/popup/index.html',
        'extension/demo/index.html',
        'icons/icon-128.png',
        'ocr-runtime/worker.min.js',
        'ocr-runtime/paddle-worker.js',
      ]) {
        assert.equal(existsSync(resolve(distExtension, rel)), true, `缺少扩展构建产物：${rel}`)
      }
    }
  })
})

/** 生成一张纯蓝色的 320×180 虚构测试 PNG（避免依赖外部图片）。 */
async function createSolidBluePng(filePath) {
  const { deflateSync } = await import('node:zlib')
  const width = 320
  const height = 180
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1)
    raw[rowStart] = 0
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4
      raw[px] = 48
      raw[px + 1] = 112
      raw[px + 2] = 224
      raw[px + 3] = 255
    }
  }
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    crcTable[n] = c >>> 0
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const name = Buffer.from(type, 'ascii')
    const body = Buffer.concat([name, data])
    let crc = 0xffffffff
    for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0)
    return Buffer.concat([len, body, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
  await writeFile(filePath, png)
}

describe('Edge 扩展真实加载端到端上传拦截回归', {
  skip: (!executablePath || !existsSync(resolve(distExtension, 'manifest.json')))
    && '需先构建 dist-extension 并安装 Microsoft Edge / Chromium',
}, () => {
  let context
  let httpServer
  let demoUrl = ''
  let tempDir = ''
  let samplePngPath = ''

  before(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'justenough-edge-e2e-'))
    const profileDir = join(tempDir, 'edge-profile')
    samplePngPath = join(tempDir, 'fictional-order.png')
    await createSolidBluePng(samplePngPath)

    const demoHtml = await readFile(resolve(root, 'public/edge-demo.html'), 'utf8')
    httpServer = createHttpServer((req, res) => {
      if (req.url === '/edge-demo.html' || req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(demoHtml)
        return
      }
      res.writeHead(404)
      res.end('Not Found')
    })
    await new Promise(resolveListen => httpServer.listen(0, '127.0.0.1', resolveListen))
    const address = httpServer.address()
    demoUrl = `http://127.0.0.1:${address.port}/edge-demo.html`

    context = await chromium.launchPersistentContext(profileDir, {
      executablePath,
      headless: false,
      viewport: { width: 1280, height: 860 },
      ignoreDefaultArgs: ['--disable-extensions'],
      args: [
        '--headless=new',
        `--disable-extensions-except=${distExtension}`,
        `--load-extension=${distExtension}`,
        '--no-first-run',
      ],
    })
  })

  after(async () => {
    await context?.close()
    await new Promise(resolveClose => httpServer?.close(() => resolveClose()))
    if (tempDir) await rm(tempDir, { recursive: true, force: true })
  })

  test('原生 <input type="file"> 选图被隔离拦截，确认后仅回填脱敏黑框 PNG，取消时不泄密原图', async t => {
    const page = await context.newPage()
    t.after(() => page.close())
    page.setDefaultTimeout(20_000)

    await page.goto(demoUrl)
    await page.waitForTimeout(300)

    // 1. 选择本地测试 PNG，验证原事件被阻断且扩展浮层弹出
    await page.locator('#native-input').setInputFiles(samplePngPath)
    await page.locator('[data-justenough-overlay="1"]').waitFor({ state: 'attached' })

    // 确认前宿主网页绝对不能收到原图
    const beforeConfirm = await page.locator('#native-result').textContent()
    assert.match(beforeConfirm ?? '', /尚未收到文件/)

    // 2. 定位隔离 Shadow DOM 内的 chrome-extension:// iframe
    const editorFrame = await (async () => {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        const found = page.frames().find(f => f.url().includes('/extension/editor/index.html'))
        if (found) return found
        await page.waitForTimeout(100)
      }
      throw new Error('未检测到扩展编辑器 iframe')
    })()

    const picture = editorFrame.locator('.picture')
    await picture.waitFor({ state: 'visible' })
    await editorFrame.locator('.picture img').waitFor({ state: 'visible' })
    await editorFrame.evaluate(async () => {
      const img = document.querySelector('.picture img')
      if (img && !img.complete) {
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej })
      }
    })
    const drawTool = editorFrame.locator('.draw-tool')
    if (await drawTool.count()) {
      const pressed = await drawTool.getAttribute('aria-pressed')
      if (pressed !== 'true') await drawTool.click()
    }
    // 等待扩展内本地 OCR 检查收敛（避免识别完成时按安全规则撤回已打开的预览）
    await editorFrame.getByText('正在检查图片，仍可手动框选').waitFor({ state: 'detached', timeout: 25_000 }).catch(() => undefined)

    // 在框选模式下聚焦 .canvas-area 画布视口并按 Enter 在正中央添加遮挡框
    const canvasArea = editorFrame.locator('.canvas-area')
    await canvasArea.focus()
    await canvasArea.press('Enter')

    await editorFrame.locator('.picture .mask').first().waitFor({ state: 'visible' })
    await editorFrame.getByText('正在识别遮挡区文字…').waitFor({ state: 'detached', timeout: 20_000 }).catch(() => undefined)

    await editorFrame.getByRole('button', { name: '预览处理结果' }).click()

    const confirmBtn = editorFrame.getByRole('button', { name: '确认并添加凭证' })
    await confirmBtn.waitFor({ state: 'visible' })
    await confirmBtn.click()

    // 3. 浮层关闭，宿主页面收到名为 fictional-order-justenough.png 的脱敏 PNG
    await page.locator('[data-justenough-overlay="1"]').waitFor({ state: 'detached' })
    const received = page.locator('#native-result [data-received-file="fictional-order-justenough.png"]')
    await received.waitFor({ state: 'visible' })

    // 核对回填后的图片像素：中心点已被彻底涂黑，左上角保持原蓝色
    const pixels = await page.evaluate(async () => {
      const img = document.querySelector('#native-result img')
      if (!img) throw new Error('missing preview img')
      if (!img.complete) await new Promise((res, rej) => { img.onload = res; img.onerror = rej })
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const center = Array.from(ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data)
      const corner = Array.from(ctx.getImageData(4, 4, 1, 1).data)
      return { width: canvas.width, height: canvas.height, center, corner }
    })
    assert.equal(pixels.width, 320)
    assert.equal(pixels.height, 180)
    assert.deepEqual(pixels.center, [0, 0, 0, 255])
    assert.deepEqual(pixels.corner, [48, 112, 224, 255])

    // 4. 取消测试：点击脱离 DOM 树的动态上传组件，取消后宿主页面保持空
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.locator('#detached-btn').click(),
    ])
    await chooser.setFiles(samplePngPath)
    await page.locator('[data-justenough-overlay="1"]').waitFor({ state: 'attached' })

    const secondFrame = await (async () => {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        const found = page.frames().find(f => f.url().includes('/extension/editor/index.html'))
        if (found) return found
        await page.waitForTimeout(100)
      }
      throw new Error('脱离 DOM 树的动态上传框未被扩展拦截')
    })()

    await secondFrame.getByRole('button', { name: '取消上传' }).click()
    await page.locator('[data-justenough-overlay="1"]').waitFor({ state: 'detached' })
    const detachedText = await page.locator('#detached-result').textContent()
    assert.match(detachedText ?? '', /尚未收到文件/)
  })
})
