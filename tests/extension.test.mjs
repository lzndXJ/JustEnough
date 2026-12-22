import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { isExtensionProtocol } from '../src/ocr/assets.ts'
import { chromium } from 'playwright-core'
import { createServer as createViteServer } from 'vite'
import {
  DEFAULT_SETTINGS,
  isHostProtected,
  normalizeHost,
  sanitizeSettings,
  SETTINGS_STORAGE_KEY,
  toggleHostProtection,
  toRegistrableHost,
} from '../extension/shared/settings.ts'
import {
  buildSanitizedFileName,
  decodeChunksToBytes,
  encodeBytesToChunks,
  inspectSelectedBatch,
  isFrameMessage,
  isSupportedImageFile,
  isUnsupportedImageFile,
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
  test('旧版白名单及全站设置均不接管本机地址', () => {
    const loopback = ['localhost', 'test.localhost', '127.0.0.1', '127.0.0.2', '0.0.0.0', '::', '[::]', '::1', '[::1]']
    const legacy = { ...DEFAULT_SETTINGS, allowedHosts: [...loopback, 'taobao.com'] }
    assert.deepEqual(sanitizeSettings(legacy).allowedHosts, ['taobao.com'])
    for (const host of loopback) {
      assert.equal(isHostProtected(legacy, host), false)
      assert.equal(isHostProtected({ ...legacy, siteMode: 'all' }, host), false)
      assert.equal(toggleHostProtection(DEFAULT_SETTINGS, host, true), DEFAULT_SETTINGS)
    }
    assert.equal(isHostProtected({ ...legacy, siteMode: 'all' }, 'localhost.example.com'), true)
  })

  test('裸 IPv6 规范为浏览器主机名，无效地址不进入站点设置', () => {
    assert.equal(normalizeHost('::1'), '[::1]')
    assert.equal(normalizeHost('2001:db8::5'), '[2001:db8::5]')
    const invalid = [':', 'bad host', 'example..com', 'https://foo:bad', 'not:a:host', 'file:///foo']
    for (const host of invalid) {
      assert.equal(normalizeHost(host), '')
      assert.equal(isHostProtected({ ...DEFAULT_SETTINGS, siteMode: 'all' }, host), false)
    }
    assert.deepEqual(sanitizeSettings({ allowedHosts: [...invalid, '::1', '2001:db8::5'] }).allowedHosts, ['[2001:db8::5]'])
  })

  test('扩展协议与普通网页使用不同的 OCR 加载路径', () => {
    assert.equal(isExtensionProtocol('chrome-extension:'), true)
    assert.equal(isExtensionProtocol('moz-extension:'), true)
    assert.equal(isExtensionProtocol('https:'), false)
    assert.equal(isExtensionProtocol(undefined), false)
  })

  test('白名单与全站模式下的子域名暂停、恢复与同级子域隔离一致', () => {
    assert.equal(normalizeHost('https://Shop.Example.com:8443/order/123?a=1'), 'shop.example.com')
    assert.equal(normalizeHost('  127.0.0.1:5173/ '), '127.0.0.1')
    assert.equal(normalizeHost(''), '')
    assert.equal(toRegistrableHost('rate.taobao.com'), 'taobao.com')
    assert.equal(toRegistrableHost('127.0.0.1'), '127.0.0.1')

    // 默认白名单覆盖主流电商主域，不误伤后缀相似域名
    assert.equal(isHostProtected(DEFAULT_SETTINGS, '127.0.0.1'), false)
    assert.equal(isHostProtected(DEFAULT_SETTINGS, 'localhost'), false)
    assert.equal(isHostProtected(DEFAULT_SETTINGS, 'rate.taobao.com'), true)
    assert.equal(isHostProtected(DEFAULT_SETTINGS, 'im.taobao.com'), true)
    assert.equal(isHostProtected(DEFAULT_SETTINGS, 'aftersale.jd.com'), true)
    assert.equal(isHostProtected(DEFAULT_SETTINGS, 'faketaobao.com'), false)
    assert.equal(isHostProtected(DEFAULT_SETTINGS, 'example.com'), false)

    // 1. 白名单模式（父域 taobao.com 生效）：暂停 rate.taobao.com 不得误关同级子域，恢复后生效
    const pausedAllowlistSub = toggleHostProtection(DEFAULT_SETTINGS, 'rate.taobao.com', false)
    assert.equal(isHostProtected(pausedAllowlistSub, 'rate.taobao.com'), false)
    assert.equal(isHostProtected(pausedAllowlistSub, 'trade.taobao.com'), true)
    assert.equal(isHostProtected(pausedAllowlistSub, 'im.taobao.com'), true)
    assert.equal(pausedAllowlistSub.allowedHosts.includes('taobao.com'), true)

    const resumedAllowlistSub = toggleHostProtection(pausedAllowlistSub, 'rate.taobao.com', true)
    assert.equal(isHostProtected(resumedAllowlistSub, 'rate.taobao.com'), true)
    assert.equal(isHostProtected(resumedAllowlistSub, 'trade.taobao.com'), true)

    // 2. 白名单模式（独立精确域名）：开启、暂停、恢复往返一致
    const addedExact = toggleHostProtection(DEFAULT_SETTINGS, 'https://shop.example.com/refund', true)
    assert.equal(isHostProtected(addedExact, 'shop.example.com'), true)
    assert.equal(isHostProtected(addedExact, 'other.example.com'), false)
    const removedExact = toggleHostProtection(addedExact, 'shop.example.com', false)
    assert.equal(isHostProtected(removedExact, 'shop.example.com'), false)

    // 3. 全站模式：暂停 rate.taobao.com 仅影响当前子域，恢复后立即重新受保护
    const allMode = sanitizeSettings({ ...DEFAULT_SETTINGS, siteMode: 'all', blockedHosts: [] })
    assert.equal(isHostProtected(allMode, 'rate.taobao.com'), true)
    assert.equal(isHostProtected(allMode, 'trade.taobao.com'), true)

    const pausedAllSub = toggleHostProtection(allMode, 'rate.taobao.com', false)
    assert.equal(isHostProtected(pausedAllSub, 'rate.taobao.com'), false)
    assert.equal(isHostProtected(pausedAllSub, 'trade.taobao.com'), true)

    const resumedAllSub = toggleHostProtection(pausedAllSub, 'rate.taobao.com', true)
    assert.equal(isHostProtected(resumedAllSub, 'rate.taobao.com'), true)
    assert.equal(isHostProtected(resumedAllSub, 'trade.taobao.com'), true)
    assert.equal(resumedAllSub.blockedHosts.includes('rate.taobao.com'), false)

    // 全局总开关关闭后所有站点均停止拦截
    assert.equal(isHostProtected({ ...addedExact, enabled: false }, 'taobao.com'), false)

    // 非法存储数据应安全回退到默认配置
    const sanitized = sanitizeSettings({ enabled: 'yes', siteMode: 'unknown', defaultPurpose: 'bad', allowedHosts: [123, 'A.COM'] })
    assert.equal(sanitized.enabled, true)
    assert.equal(sanitized.siteMode, 'allowlist')
    assert.equal(sanitized.defaultPurpose, 'customer_support')
    assert.deepEqual(sanitized.allowedHosts, ['a.com'])
  })

  for (const siteMode of ['all', 'allowlist']) {
    test(`${siteMode} 模式下单独恢复子域保留父域暂停，且不影响同级和下级域名`, () => {
      const parent = 'shop.example.com'
      const child = 'orders.shop.example.com'
      const sibling = 'pay.shop.example.com'
      // 兼容旧版配置，父域暂停规则同样覆盖其所有子域。
      const settings = sanitizeSettings({ siteMode, allowedHosts: ['example.com'], blockedHosts: [parent] })
      assert.equal(isHostProtected(settings, child), false)

      const resumed = sanitizeSettings(toggleHostProtection(settings, child, true))
      assert.equal(isHostProtected(resumed, child), true)
      assert.equal(isHostProtected(resumed, parent), false)
      assert.equal(isHostProtected(resumed, sibling), false)
      assert.equal(isHostProtected(resumed, 'detail.' + child), false)
      assert.equal(isHostProtected({ ...resumed, enabled: false }, child), false)
      assert.equal(isHostProtected(resumed, 'other.example.com'), true)

      const paused = sanitizeSettings(toggleHostProtection(resumed, child, false))
      assert.equal(isHostProtected(paused, child), false)
      assert.equal(isHostProtected(paused, parent), false)
      assert.equal(isHostProtected(paused, sibling), false)
      const restored = toggleHostProtection(resumed, parent, true)
      assert.equal(isHostProtected(restored, sibling), true)
      assert.equal(isHostProtected(toggleHostProtection(restored, parent, false), child), false)
    })
  }

  test('混合格式批次校验、匿名文件名防泄露与二进制分片传输一致', () => {
    assert.equal(isSupportedImageFile({ type: 'image/png', name: 'a.png' }), true)
    assert.equal(isSupportedImageFile({ type: 'image/jpeg', name: 'a.jpg' }), true)
    assert.equal(isSupportedImageFile({ type: '', name: 'ORDER.JPEG' }), true)
    assert.equal(isSupportedImageFile({ type: 'application/pdf', name: 'invoice.pdf' }), false)
    assert.equal(isSupportedImageFile({ type: 'image/webp', name: 'b.webp' }), false)

    assert.equal(isUnsupportedImageFile({ type: 'image/webp', name: 'b.webp' }), true)
    assert.equal(isUnsupportedImageFile({ type: '', name: 'photo.heic' }), true)
    assert.equal(isUnsupportedImageFile({ type: 'image/png', name: 'a.png' }), false)
    assert.equal(isUnsupportedImageFile({ type: 'application/pdf', name: 'invoice.pdf' }), false)

    // 整批混合选图校验：绝不允许未脱敏图片或混选附件静默回填
    const pngA = new File([new Uint8Array([1])], '张三-订单12345.png', { type: 'image/png' })
    const webpB = new File([new Uint8Array([2])], 'B.webp', { type: 'image/webp' })
    const pdfC = new File([new Uint8Array([3])], 'invoice.pdf', { type: 'application/pdf' })

    assert.equal(inspectSelectedBatch([pdfC]).kind, 'passthrough_non_image')
    assert.equal(inspectSelectedBatch([pngA]).kind, 'sanitize_images')
    assert.equal(inspectSelectedBatch([pngA, webpB]).kind, 'reject_unsupported_image')
    assert.equal(inspectSelectedBatch([webpB]).kind, 'reject_unsupported_image')
    assert.equal(inspectSelectedBatch([pngA, pdfC]).kind, 'reject_mixed_non_image')

    // 匿名文件名：绝不保留原图文件名中的姓名、订单号等隐私信息，多图追加序号
    const singleOriginal = buildSanitizedFileName('JustEnough.png', 0, 1)
    assert.equal(singleOriginal, 'JustEnough.png')
    const leakedAttempt = buildSanitizedFileName('张三-订单12345.png', 0, 1)
    assert.equal(leakedAttempt, 'JustEnough.png')
    assert.doesNotMatch(leakedAttempt, /张三|12345/)

    assert.equal(buildSanitizedFileName('JustEnough-card.png', 0, 1), 'JustEnough-card.png')
    assert.equal(buildSanitizedFileName('JustEnough.png', 0, 2), 'JustEnough-1.png')
    assert.equal(buildSanitizedFileName('JustEnough.png', 1, 2), 'JustEnough-2.png')
    assert.equal(buildSanitizedFileName('JustEnough-card.png', 1, 2), 'JustEnough-card-2.png')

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

  test('扩展仅打包 Tesseract，不额外生成 PaddleOCR 或 ORT 资源', { skip: !existsSync(distExtension) }, async () => {
    assert.deepEqual((await readdir(resolve(distExtension, 'ocr-runtime'))).sort(), [
      'LICENSE',
      'LICENSE.md',
      'chi_sim.traineddata.gz',
      'eng.traineddata.gz',
      'tesseract-core-lstm.wasm.js',
      'tesseract-core-relaxedsimd-lstm.wasm.js',
      'tesseract-core-simd-lstm.wasm.js',
      'worker.min.js',
      'worker.min.js.LICENSE.txt',
    ].sort())
    const assets = resolve(distExtension, 'assets')
    for (const file of await readdir(assets)) {
      assert.doesNotMatch(file, /worker-entry-|ort-wasm|ort\.bundle|paddle/i)
      if (file.endsWith('.js')) assert.doesNotMatch(await readFile(resolve(assets, file), 'utf8'), /@paddleocr\/paddleocr-js/)
    }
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
        'icons/icon-128.png',
      ]) {
        assert.equal(existsSync(resolve(distExtension, rel)), true, `缺少扩展构建产物：${rel}`)
      }
    }
  })
})

/** 生成一张纯色的 320×180 虚构测试 PNG（避免依赖外部图片）。 */
async function createSolidPng(filePath, rgb = [48, 112, 224]) {
  const { deflateSync } = await import('node:zlib')
  const width = 320
  const height = 180
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1)
    raw[rowStart] = 0
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4
      raw[px] = rgb[0]
      raw[px + 1] = rgb[1]
      raw[px + 2] = rgb[2]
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
  const shopUrl = 'https://shop.example.test/upload'
  const shopSettings = { ...DEFAULT_SETTINGS, allowedHosts: [...DEFAULT_SETTINGS.allowedHosts, 'shop.example.test'] }
  let tempDir = ''
  let piiNamedPngPath = ''
  let secondPngPath = ''
  let webpPath = ''
  let pdfPath = ''

  before(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'justenough-edge-e2e-'))
    const profileDir = join(tempDir, 'edge-profile')
    piiNamedPngPath = join(tempDir, '张三-订单12345.png')
    secondPngPath = join(tempDir, '李四-订单67890.png')
    webpPath = join(tempDir, 'unmasked-B.webp')
    pdfPath = join(tempDir, 'invoice.pdf')

    await createSolidPng(piiNamedPngPath, [48, 112, 224])
    await createSolidPng(secondPngPath, [200, 80, 60])
    await writeFile(webpPath, Buffer.from('RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x00', 'binary'))
    await writeFile(pdfPath, Buffer.from('%PDF-1.4\n%%EOF\n', 'utf8'))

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

    // 浏览器直接响应保留测试域名的请求，上传框只在本测试中存在。
    await context.route('https://shop.example.test/**', route => route.fulfill({
      contentType: 'text/html; charset=utf-8',
      headers: { 'Cross-Origin-Embedder-Policy': 'require-corp' },
      body: `<input id="native-input" type="file"><div id="native-result">尚未收到文件</div>
        <button id="detached-btn">选图</button><div id="detached-result">尚未收到文件</div>
        <input id="multi-input" type="file" multiple><div id="multi-result"></div>
        <script>
          function capture(input, name) {
            input.onchange = () => {
              const result = document.getElementById(name + '-result')
              result.replaceChildren()
              for (const file of input.files) {
                const node = document.createElement(file.type.startsWith('image/') ? 'img' : 'span')
                node.dataset.receivedFile = file.name
                if (node.tagName === 'IMG') node.src = URL.createObjectURL(file)
                else node.textContent = file.name
                result.appendChild(node)
              }
            }
          }
          for (const name of ['native', 'multi']) capture(document.getElementById(name + '-input'), name)
          document.getElementById('detached-btn').onclick = () => {
            const input = document.createElement('input')
            input.type = 'file'
            capture(input, 'detached')
            input.click()
          }
        </script>`,
    }))
    await setExtensionSettings({})
  })

  after(async () => {
    await context?.close()
    if (tempDir) await rm(tempDir, { recursive: true, force: true })
  })

  async function setExtensionSettings(patch) {
    let [sw] = context.serviceWorkers()
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10_000 })
    const extId = new URL(sw.url()).host
    const popup = await context.newPage()
    try {
      await popup.goto(`chrome-extension://${extId}/extension/popup/index.html`)
      await popup.evaluate(async ({ key, defaults, updates }) => {
        await chrome.storage.local.set({ [key]: { ...defaults, ...updates } })
      }, { key: SETTINGS_STORAGE_KEY, defaults: shopSettings, updates: patch })
    } finally {
      await popup.close()
    }
  }

  test('白名单和全站模式下，加载扩展的截图处理首页都能直接选图', async t => {
    const vite = await createViteServer({ server: { host: '127.0.0.1', port: 0 } })
    t.after(() => vite.close())
    await vite.listen()
    const home = vite.resolvedUrls.local[0]
    const page = await context.newPage()
    t.after(() => page.close())
    t.after(() => setExtensionSettings({}))
    page.setDefaultTimeout(20_000)

    for (const siteMode of ['allowlist', 'all']) {
      await setExtensionSettings({ siteMode })
      await page.goto(home)
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.getByRole('button', { name: '选择本地图片' }).click(),
      ])
      await chooser.setFiles(piiNamedPngPath)
      await page.locator('.purpose-stage').waitFor()
      assert.equal(await page.locator('[data-justenough-overlay]').count(), 0)
    }
  })

  test('扩展菜单随上传保护开关更新当前站点状态，提示不挤出弹窗', async t => {
    await setExtensionSettings({})
    t.after(() => setExtensionSettings({}))
    const site = await context.newPage()
    const popup = await context.newPage()
    t.after(() => site.close())
    t.after(() => popup.close())
    await popup.setViewportSize({ width: 360, height: 600 })
    await site.goto(shopUrl)
    await site.bringToFront()
    const extId = new URL(context.serviceWorkers()[0].url()).host
    await popup.goto('chrome-extension://' + extId + '/extension/popup/index.html')
    const status = popup.getByText('保护中', { exact: true })
    const toggle = popup.getByRole('switch', { name: '上传保护' })
    await status.waitFor()
    await toggle.uncheck()
    await popup.getByText('未启用', { exact: true }).waitFor()
    await toggle.check()
    await status.waitFor()
    await popup.getByText('已开启上传保护').waitFor()
    assert.ok(await popup.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight,
    ))
  })

  test('从扩展菜单下载虚构订单，购物网站选图后自动识别并回填 PNG', async t => {
    const page = await context.newPage()
    t.after(() => page.close())
    page.setDefaultTimeout(20_000)
    await setExtensionSettings({ defaultPurpose: 'public_post' })
    t.after(() => setExtensionSettings({}))
    const extId = new URL(context.serviceWorkers()[0].url()).host
    await page.goto('chrome-extension://' + extId + '/extension/popup/index.html')
    const [sample] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '下载示例订单' }).click(),
    ])
    await page.getByRole('status').waitFor({ state: 'hidden', timeout: 5000 })
    const buffer = await readFile(await sample.path())
    const response = await page.goto(shopUrl)
    assert.equal(response.headers()['cross-origin-embedder-policy'], 'require-corp')
    const [frame] = await Promise.all([
      page.waitForEvent('framenavigated', frame => frame.url().includes('/extension/editor/index.html')),
      page.locator('#native-input').setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer }),
    ])
    await frame.getByRole('button', { name: '公开晒单 · 更改', exact: true }).waitFor()
    await frame.locator('.field-row').first().waitFor()
    await frame.locator('.picture .mask').first().waitFor()
    assert.equal(await page.locator('#native-result img').count(), 0)
    await frame.getByRole('button', { name: '预览处理结果' }).click()
    await frame.getByRole('button', { name: '确认并填入网页' }).click()
    await page.locator('#native-result img').waitFor()
    assert.equal(await page.locator('#native-input').evaluate(input => input.files[0].type), 'image/png')
  })

  test('原生 <input type="file"> 选图被拦截，确认后回填匿名脱敏 PNG 且脱离 DOM 组件取消零泄密', async t => {
    const page = await context.newPage()
    t.after(() => page.close())
    page.setDefaultTimeout(20_000)

    await page.goto(shopUrl)
    await page.waitForTimeout(300)

    // 1. 选择含姓名与订单号文件名的测试 PNG，验证原事件被阻断且扩展浮层弹出
    await page.locator('#native-input').setInputFiles(piiNamedPngPath)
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

    const confirmBtn = editorFrame.getByRole('button', { name: '确认并填入网页' })
    await confirmBtn.waitFor({ state: 'visible' })
    await confirmBtn.click()

    // 3. 浮层关闭，宿主页面仅收到匿名文件名 JustEnough.png，绝不泄露原图文件名中的姓名与订单号
    await page.locator('[data-justenough-overlay="1"]').waitFor({ state: 'detached' })
    const receivedFiles = await page.locator('#native-result [data-received-file]').evaluateAll(
      nodes => nodes.map(node => node.getAttribute('data-received-file')),
    )
    assert.deepEqual(receivedFiles, ['JustEnough.png'])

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
    await chooser.setFiles(piiNamedPngPath)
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

  test('独立窗口处理中用同一上传框再次选图后取消，input.files.length 严格为 0', async t => {
    await setExtensionSettings({ displayMode: 'window' })
    t.after(() => setExtensionSettings({ displayMode: 'auto' }))

    const page = await context.newPage()
    t.after(() => page.close())
    page.setDefaultTimeout(20_000)

    await page.goto(shopUrl)
    await page.waitForTimeout(300)

    // 1. 首次选择 A.png，弹出独立扩展处理窗口
    const [editorWindow] = await Promise.all([
      context.waitForEvent('page', p => p.url().includes('/extension/editor/index.html') && p.url().includes('mode=window')),
      page.locator('#native-input').setInputFiles(piiNamedPngPath),
    ])
    await editorWindow.locator('.picture').waitFor({ state: 'visible' })

    // 2. 独立窗口尚未结束时，回到原网页用同一上传框选择 B.png，必须立即清空 input.files
    await page.locator('#native-input').setInputFiles(secondPngPath)
    await page.waitForTimeout(200)
    const lengthDuringBusy = await page.locator('#native-input').evaluate(el => el.files?.length ?? -1)
    assert.equal(lengthDuringBusy, 0)

    // 3. 取消 A.png 处理后，断言上传框内仍严格为空，且宿主未收到任何原图
    const closed = editorWindow.waitForEvent('close', { timeout: 10_000 })
    await editorWindow.getByRole('button', { name: '取消上传' }).click().catch(error => {
      if (!editorWindow.isClosed()) throw error
    })
    await closed
    await page.waitForTimeout(250)

    const lengthAfterCancel = await page.locator('#native-input').evaluate(el => el.files?.length ?? -1)
    assert.equal(lengthAfterCancel, 0)
    const received = await page.locator('#native-result [data-received-file]').count()
    assert.equal(received, 0)
  })

  test('混合选择 A.png + B.webp 或 A.png + PDF 时清空上传框且零静默回填，单独选 PDF 正常放行', async t => {
    const page = await context.newPage()
    t.after(() => page.close())
    page.setDefaultTimeout(20_000)

    await page.goto(shopUrl)
    await page.waitForTimeout(300)

    // 1. 同时选择 A.png 与不支持脱敏的 B.webp：不弹编辑器，上传框清空，宿主收不到任何文件
    await page.locator('#multi-input').setInputFiles([piiNamedPngPath, webpPath])
    await page.waitForTimeout(300)
    assert.equal(await page.locator('[data-justenough-overlay="1"]').count(), 0)
    assert.equal(await page.locator('#multi-input').evaluate(el => el.files?.length ?? -1), 0)
    assert.deepEqual(
      await page.locator('#multi-result [data-received-file]').evaluateAll(
        nodes => nodes.map(node => node.getAttribute('data-received-file')),
      ),
      [],
    )

    // 2. 同时选择 A.png 与非图片 PDF：清空上传框且不静默混传
    await page.locator('#multi-input').setInputFiles([piiNamedPngPath, pdfPath])
    await page.waitForTimeout(300)
    assert.equal(await page.locator('[data-justenough-overlay="1"]').count(), 0)
    assert.equal(await page.locator('#multi-input').evaluate(el => el.files?.length ?? -1), 0)
    assert.deepEqual(
      await page.locator('#multi-result [data-received-file]').evaluateAll(
        nodes => nodes.map(node => node.getAttribute('data-received-file')),
      ),
      [],
    )

    // 3. 单独选择非图片 PDF：不受拦截，直接放行给宿主网站
    await page.locator('#multi-input').setInputFiles(pdfPath)
    const receivedPdf = page.locator('#multi-result [data-received-file="invoice.pdf"]')
    await receivedPdf.waitFor({ state: 'visible' })
    assert.deepEqual(
      await page.locator('#multi-result [data-received-file]').evaluateAll(
        nodes => nodes.map(node => node.getAttribute('data-received-file')),
      ),
      ['invoice.pdf'],
    )
  })
})
