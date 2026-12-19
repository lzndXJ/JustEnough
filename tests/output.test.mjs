import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { after, before, describe, test } from 'node:test'
import { chromium, firefox, webkit } from 'playwright-core'
import { createServer } from 'vite'
import { cropBounds } from './photo-crop.mjs'
import { checkPng } from '../src/output/structure.ts'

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

const rect = (x, y, width, height) => ({ x, y, width, height })

// 逐行给出期望像素，不借用实现中的取整或遮挡计算。
// # 为黑框，. 为蓝色原图，W 为透明底铺白，R 为半透明红色铺白。
const cases = [
  {
    name: '透明和半透明背景铺白，遮挡区保持不透明黑色',
    transparent: true,
    masks: [rect(1, 0, 2, 2)],
    expected: ['W##W', 'R##R'],
  },
  {
    name: '12,000 像素宽的图片保留原始尺寸，最右列不漏遮',
    masks: [rect(8191, 1, 3809, 1)],
    expected: ['.'.repeat(12000), '.'.repeat(8191) + '#'.repeat(3809), '.'.repeat(12000)],
  },
  {
    name: '四角贴边和小数坐标向外覆盖，紧邻像素保持原色',
    masks: [rect(0, 0, 1.25, 1.25), rect(5, 0, 1, 1), rect(0, 3, 1, 1), rect(4.75, 2.75, 1.25, 1.25)],
    expected: ['##...#', '##....', '....##', '#...##'],
  },
  {
    name: '重叠遮挡覆盖两个矩形的并集，保留外侧空隙',
    masks: [rect(0, 0, 3, 2), rect(2, 1, 3, 2)],
    expected: ['###..', '#####', '..###'],
  },
]

// 在真实浏览器中执行。输入由虚构色块生成，预览使用独立画布读取。
async function previewAndDownload({ masks, expected, transparent }) {
  const { createOutput, download, encodePng, renderAndVerify } = await import('/src/output/index.ts')
  const width = expected[0].length
  const height = expected.length
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = transparent ? '#ff000080' : '#2864c8'
  if (transparent) ctx.fillRect(0, 1, width, 1)
  else ctx.fillRect(0, 0, width, height)
  const file = await encodePng(canvas, 'source.png')

  const output = createOutput(renderAndVerify)
  const shown = await output.preview(() => ({ mode: 'original', source: { file, width, height }, masks }))
  if (shown.file.type !== 'image/png') throw new Error('预览文件类型不符')
  const image = new Image()
  image.src = URL.createObjectURL(shown.file)
  try {
    await image.decode()
    if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('预览尺寸不符')
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(image, 0, 0)
  } finally {
    URL.revokeObjectURL(image.src)
  }
  const { data } = ctx.getImageData(0, 0, width, height)
  const colors = {
    '#': [0, 0, 0, 255], '.': [40, 100, 200, 255],
    W: [255, 255, 255, 255], R: [255, 127, 127, 255],
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const rgba = colors[expected[y][x]]
      if (rgba.some((value, channel) => data[i + channel] !== value)) {
        throw new Error(`像素 (${x}, ${y}) 期望 ${rgba}，实际 ${data.slice(i, i + 4)}`)
      }
    }
  }
  const confirmed = output.confirm(shown)
  if (confirmed !== shown.file) throw new Error('确认时替换了预览文件')
  download(confirmed)
  return Array.from(new Uint8Array(await shown.file.arrayBuffer()))
}

// 读取界面实际引用的 Blob，避免用缩放后的页面截图比较文件。
async function imageHash(image) {
  const bytes = await image.evaluate(async img => {
    await img.decode()
    const response = await fetch(img.src)
    const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer())
    return Array.from(new Uint8Array(digest))
  })
  return Buffer.from(bytes).toString('hex')
}

for (const engine of [chromium, firefox, webkit]) {
  const path = engine === chromium ? executablePath : engine.executablePath()
  const skip = (!path || !existsSync(path)) && '请运行 npx playwright-core install ' + engine.name()
  describe(engine.name() + ' PNG 输出', { skip }, () => outputTests(engine, path))
}

function outputTests(engine, browserPath) {
  let browser, server

  before(async () => {
    browser = await engine.launch({ executablePath: browserPath })
    server = await createServer({ server: { host: '127.0.0.1', port: 0 } })
    await server.listen()
  })

  after(async () => {
    await Promise.all([browser?.close(), server?.close()])
  })

  async function openPage(t, path = '/') {
    const page = await browser.newPage()
    t.after(() => page.close())
    page.setDefaultTimeout(15_000)
    await page.goto(new URL(path, server.resolvedUrls.local[0]).href)
    return page
  }

  async function openSampleEditor(t) {
    const page = await openPage(t)
    await page.getByRole('button', { name: '使用示例订单', exact: true }).click()
    await page.locator('[data-purpose-option="public_post"]').click()
    return page
  }

  for (const fixture of cases) {
    test(fixture.name + '，下载与预览逐字节一致', async t => {
      const page = await openPage(t)
      const [download, preview] = await Promise.all([
        page.waitForEvent('download'),
        page.evaluate(previewAndDownload, fixture),
      ])
      assert.equal(download.suggestedFilename(), 'JustEnough.png')
      const bytes = await readFile(await download.path())
      checkPng(Uint8Array.from(bytes).buffer, fixture.expected[0].length, fixture.expected.length)
      assert.deepEqual(bytes, Buffer.from(preview))
    })
  }

  test('编码后的遮挡区有透明像素时拒绝交付，不能透出旧画布上的黑框', async t => {
    const page = await openPage(t)
    const failure = await page.evaluate(async () => {
      const { encodePng, renderAndVerify } = await import('/src/output/index.ts')
      const canvas = document.createElement('canvas')
      canvas.width = 2
      canvas.height = 1
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'red'
      ctx.fillRect(0, 0, 2, 1)
      const file = await encodePng(canvas, 'source.png')

      // 只替换编码结果，仍由浏览器解码真实 PNG。右侧像素全透明。
      ctx.fillStyle = 'black'
      ctx.fillRect(0, 0, 1, 1)
      ctx.clearRect(1, 0, 1, 1)
      const corrupted = await encodePng(canvas, 'corrupted.png')
      const original = HTMLCanvasElement.prototype.toBlob
      HTMLCanvasElement.prototype.toBlob = callback => callback(corrupted)
      try {
        await renderAndVerify({
          mode: 'original', source: { file, width: 2, height: 1 },
          masks: [{ x: 0, y: 0, width: 2, height: 1 }],
        })
      } catch (error) {
        return error.message
      } finally {
        HTMLCanvasElement.prototype.toBlob = original
      }
    })
    assert.equal(failure, 'MASK_FAILED')
  })

  test('信息卡按授权顺序完整换行，单独标记修正行和凭证性质', async t => {
    const page = await openPage(t)
    const title = '虚构商品长名称'.repeat(10)
    const result = await page.evaluate(async title => {
      const { renderAndVerify } = await import('/src/output/index.ts')
      const rows = [
        { label: '手机号', text: '*******0268', corrected: true },
        { label: '商品名称', text: title, corrected: false },
      ]
      const drawn = []
      const original = CanvasRenderingContext2D.prototype.fillText
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y) {
        const metrics = this.measureText(text)
        drawn.push({ text, left: x - metrics.actualBoundingBoxLeft, right: x + metrics.actualBoundingBoxRight, y })
        original.call(this, text, x, y)
      }
      try {
        const file = await renderAndVerify({ mode: 'card', rows })
        const image = await createImageBitmap(file)
        const { width, height } = image
        image.close()
        return { drawn, width, height }
      } finally {
        CanvasRenderingContext2D.prototype.fillText = original
      }
    }, title)
    const { drawn, width, height } = result
    const strings = drawn.map(item => item.text)
    assert.equal(strings.filter(text => text === '人工修正').length, 1)
    assert.ok(strings.includes('信息整理，非正式凭证'))
    const lines = strings.slice(strings.indexOf('商品名称') + 1, strings.indexOf('信息整理，非正式凭证'))
    assert.ok(lines.length > 1)
    assert.equal(lines.join(''), title)
    assert.ok(strings.indexOf('*******0268') > -1 && strings.indexOf('*******0268') < strings.indexOf('商品名称'))
    assert.ok(drawn.every(item => item.left >= 0 && item.right <= width && item.y > 0 && item.y < height))
  })

  test('空卡、超长卡、编码失败、同尺寸空白替换均阻断，重试后只交付最新文件', async t => {
    const page = await openPage(t)
    const errors = await page.evaluate(async () => {
      const { createOutput, renderAndVerify } = await import('/src/output/index.ts')
      const output = createOutput(renderAndVerify)
      const row = { label: '收件人', text: '林**', corrected: false }
      const preview = (rows = [row]) => output.preview(() => ({ mode: 'card', rows }))
      const results = []
      const record = async job => {
        try { await job() } catch (error) { results.push(error.message) }
      }
      const first = await preview()
      await record(() => preview([]))
      await record(() => output.confirm(first))
      await record(() => preview([{ ...row, text: '地址'.repeat(7000) }]))
      const draw = CanvasRenderingContext2D.prototype.fillText
      try {
        CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
          if (text !== '人工修正') draw.call(this, text, ...args)
        }
        await record(() => preview([{ ...row, corrected: true }]))
      } finally {
        CanvasRenderingContext2D.prototype.fillText = draw
      }
      const encode = HTMLCanvasElement.prototype.toBlob
      try {
        HTMLCanvasElement.prototype.toBlob = callback => callback(null)
        await record(() => preview())
        HTMLCanvasElement.prototype.toBlob = function (callback) {
          const blank = document.createElement('canvas')
          blank.width = this.width
          blank.height = this.height
          const ctx = blank.getContext('2d')
          ctx.fillStyle = 'white'
          ctx.fillRect(0, 0, blank.width, blank.height)
          encode.call(blank, callback)
        }
        await record(() => preview())
      } finally {
        HTMLCanvasElement.prototype.toBlob = encode
      }
      const latest = await preview()
      if (output.confirm(latest) !== latest.file) throw new Error('文件被替换')
      return results
    })
    assert.deepEqual(errors, [
      'EMPTY_CARD', 'STALE_PREVIEW', 'CARD_TOO_LARGE', 'CARD_TEXT_MISSING', 'ENCODE_FAILED', 'PIXEL_MISMATCH',
    ])
  })

  test('从原图字段进入信息卡，区县与精细区间下载只包含授权结果', async t => {
    const page = await openSampleEditor(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await page.getByRole('radio', { name: '自己选择' }).check()
    await button('编辑收货地址').click()
    await button('去信息卡设置展示粒度 →').click()
    await button('仅到区县').click()
    await button('编辑单价').click()
    await button('精细区间').click()
    assert.deepEqual(await page.locator('.card-row-value').allTextContents(), ['上海市嘉定区', '约 600–700 元'])
    const expected = await page.evaluate(async () => {
      const { renderAndVerify } = await import('/src/output/index.ts')
      const file = await renderAndVerify({ mode: 'card', rows: [
        { label: '收货地址', text: '上海市嘉定区', corrected: false },
        { label: '单价', text: '约 600–700 元', corrected: false },
      ] })
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())))
    })
    const digest = await imageHash(page.getByAltText('即将交付的处理副本'))
    assert.equal(digest, Buffer.from(expected).toString('hex'))
    const [download] = await Promise.all([page.waitForEvent('download'), button('确认并下载').click()])
    assert.equal(hash('sha256', await readFile(await download.path())), digest)
  })

  test('直接点卡片切换粒度，照片可移除和重选，禁止覆盖隐私字段', async t => {
    const page = await openSampleEditor(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await button('信息卡').click()
    await button('调整商品照片').waitFor()
    const image = page.getByAltText('即将交付的处理副本')
    const before = await imageHash(image)
    await button('调整单价展示粒度').click()
    await button('66%').click()
    await button('调整单价展示粒度').waitFor()
    assert.ok((await page.locator('.card-row-value').allTextContents()).includes('约 600–700 元'))
    assert.notEqual(before, await imageHash(image))
    await button('调整商品照片').click()
    await page.locator('.quick-bar').getByText('移除照片').click()
    await button('调整单价展示粒度').waitFor()
    const plain = await imageHash(image)
    await button('添加照片').click()
    const box = await cropBounds(page)
    async function drag(x, y, w, h) {
      await page.mouse.move(box.x + x * box.width, box.y + y * box.height)
      await page.mouse.down()
      await page.mouse.move(box.x + (x + w) * box.width, box.y + (y + h) * box.height)
      await page.mouse.up()
    }
    await drag(.3, .49, .2, .1)
    assert.ok(await button('使用选区').isDisabled())
    await drag(.06, .18, .20, .20)
    await button('使用选区').click()
    await button('调整商品照片').waitFor()
    const digest = await imageHash(image)
    assert.notEqual(plain, digest)
    const [download] = await Promise.all([page.waitForEvent('download'), button('确认并下载').click()])
    assert.equal(hash('sha256', await readFile(await download.path())), digest)
  })

  async function previewPhoneCard(page) {
    const button = name => page.getByRole('button', { name, exact: true })
    await button('信息卡').waitFor()
    if (await button('发给客服 · 更改').count()) await button('发给客服 · 更改').click()
    await page.getByRole('radio', { name: '自己选择' }).check()
    await button('信息卡').click()
    await button('编辑手机号码').click()
    await button('仅留后四位').click()
    const image = page.getByAltText('即将交付的处理副本')
    assert.equal(await button('预览处理结果').count(), 0)
    assert.equal(await page.locator('.panel [data-card-field-id]').count(), 7)
    await page.locator('.board img[alt="即将交付的处理副本"]').waitFor()
    const actual = await imageHash(image)
    assert.match(await page.locator('#preview-guidance').innerText(), /人工修正/)
    // 和单行尾号卡独立成图对比，避免把整张示例、隐藏字段或完整号码交付出去。
    const expected = await page.evaluate(async () => {
      const { renderAndVerify } = await import('/src/output/index.ts')
      const file = await renderAndVerify({ mode: 'card', rows: [
        { label: '手机号', text: '*******0268', corrected: false },
      ] })
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())))
    })
    assert.equal(actual, Buffer.from(expected).toString('hex'))
    return actual
  }

  test('同时存在可展示行和冲突项时，核对并隐藏冲突项后才开放预览', async t => {
    const page = await openSampleEditor(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await button('信息卡').click()
    await button('编辑收件人').click()
    await button('姓名脱敏').click()
    await button('编辑手机号码').click()
    await page.getByLabel('识别内容').fill('无效号码')
    await button('保存修正').click()
    await button('编辑手机号码').click()
    await button('仅留后四位').click()
    assert.equal(await button('预览处理结果').count(), 0)
    await button('核对字段').click()
    assert.equal(await page.getByLabel('选择字段').inputValue(), 'phone')
    await button('隐藏遮挡').click()
    await page.getByAltText('即将交付的处理副本').waitFor()
  })

  async function delayPhoneCard(page) {
    const button = name => page.getByRole('button', { name, exact: true })
    await page.getByRole('radio', { name: '自己选择' }).check()
    await button('信息卡').click()
    await button('编辑手机号码').click()
    await page.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob
      HTMLCanvasElement.prototype.toBlob = function (callback) {
        HTMLCanvasElement.prototype.toBlob = encode
        window.releaseFirst = () => new Promise(resolve => {
          encode.call(this, blob => {
            callback(blob)
            resolve()
          })
        })
      }
    })
    await button('仅留后四位').click()
    await button('生成中 · 取消').waitFor()
  }

  test('生成中确认返回原图，迟到的卡片不能替换当前原图副本', async t => {
    const page = await openSampleEditor(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await delayPhoneCard(page)
    await button('原图遮挡').click()
    await button('确认返回').click()
    assert.equal(await page.locator('.mask').count(), 7)
    await button('预览处理结果').click()
    const image = page.getByAltText('即将交付的处理副本')
    const digest = await imageHash(image)
    await page.evaluate(() => window.releaseFirst())
    const [file] = await Promise.all([page.waitForEvent('download'), button('确认并下载').click()])
    assert.equal(file.suggestedFilename(), 'JustEnough.png')
    assert.equal(hash('sha256', await readFile(await file.path())), digest)
  })

  test('取消编码后保留卡片编辑，迟到的旧回调不覆盖新预览', async t => {
    const page = await openSampleEditor(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await delayPhoneCard(page)
    await button('生成中 · 取消').click()
    assert.equal(await page.locator('.card-row-value').innerText(), '*******0268')
    await button('编辑收件人').click()
    await button('姓名脱敏').click()
    const image = page.getByAltText('即将交付的处理副本')
    const latest = await imageHash(image)
    await page.evaluate(() => window.releaseFirst())
    const [item] = await Promise.all([page.waitForEvent('download'), button('确认并下载').click()])
    assert.equal(hash('sha256', await readFile(await item.path())), latest)
  })

  test('独立页信息卡下载失败保留授权，重新预览并下载相同内容', async t => {
    const page = await openSampleEditor(t)
    const digest = await previewPhoneCard(page)
    await page.evaluate(() => {
      const click = HTMLAnchorElement.prototype.click
      HTMLAnchorElement.prototype.click = function () {
        HTMLAnchorElement.prototype.click = click
        throw new Error('模拟下载被阻止')
      }
    })
    const button = name => page.getByRole('button', { name, exact: true })
    await button('确认并下载').click()
    await page.getByText(/重新预览/).waitFor()
    await button('重新生成').click()
    const preview = page.getByAltText('即将交付的处理副本')
    assert.equal(await imageHash(preview), digest)
    const [width, height] = await preview.evaluate(img => [img.naturalWidth, img.naturalHeight])
    const [download] = await Promise.all([page.waitForEvent('download'), button('确认并下载').click()])
    assert.equal(download.suggestedFilename(), 'JustEnough-card.png')
    const bytes = await readFile(await download.path())
    checkPng(Uint8Array.from(bytes).buffer, width, height)
    assert.equal(hash('sha256', bytes), digest)
  })

  test('模拟售后调序后只交付当前卡片，取消返回原图和旧图事件不影响新预览', async t => {
    const page = await openPage(t, '/demo/after-sales')
    const button = name => page.getByRole('button', { name, exact: true })
    await button('使用示例订单').click()
    const phoneOnly = await previewPhoneCard(page)
    const image = page.getByAltText('即将交付的处理副本')
    await button('编辑收件人').click()
    await button('姓名脱敏').click()
    const before = await imageHash(image)
    assert.notEqual(before, phoneOnly)
    const previous = await image.elementHandle()
    await button('调整手机号码展示粒度').dragTo(button('调整收件人展示粒度'))
    const digest = await imageHash(image)
    assert.notEqual(digest, before)
    const url = await image.getAttribute('src')
    await previous.evaluate(img => img.dispatchEvent(new Event('error')))
    await previous.dispose()
    await button('原图遮挡').click()
    await button('继续编辑').click()
    assert.equal(await image.getAttribute('src'), url)
    const attachment = page.getByAltText('已确认的副本')
    assert.equal(await attachment.count(), 0)
    await button('确认并添加凭证').click()
    assert.equal(await imageHash(attachment), digest)
    assert.ok(await button('模拟提交申请').isEnabled())
  })

  test('独立页修改遮挡后，实际下载与最新预览一致', async t => {
    const page = await openSampleEditor(t)
    const button = name => page.getByRole('button', { name, exact: true })
    const preview = page.getByAltText('即将交付的处理副本')
    await button('预览处理结果').click()
    const first = await imageHash(preview)
    await button('返回修改').click()
    await page.getByRole('checkbox', { name: /收件人/ }).click()
    await button('预览处理结果').click()
    const latest = await imageHash(preview)
    assert.notEqual(latest, first)
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      button('确认并下载').click(),
    ])
    assert.equal(hash('sha256', await readFile(await download.path())), latest)
  })

  test('模拟售后取消不新增或替换附件，确认后只加入预览副本', async t => {
    const page = await openPage(t, '/demo/after-sales')
    const button = name => page.getByRole('button', { name, exact: true })
    const attachment = page.getByAltText('已确认的副本')
    await button('使用示例订单').click()
    await button('取消处理').click()
    assert.equal(await attachment.count(), 0)

    await button('使用示例订单').click()
    await button('预览处理结果').click()
    const preview = await imageHash(page.getByAltText('即将交付的处理副本'))
    await button('确认并添加凭证').click()
    assert.equal(await imageHash(attachment), preview)
    assert.ok(await button('模拟提交申请').isEnabled())

    await button('使用示例订单').click()
    const recipient = page.getByRole('checkbox', { name: /收件人/ })
    assert.ok(await recipient.isChecked())
    await recipient.click()
    await button('取消处理').click()
    await button('继续编辑').click()
    assert.equal(await recipient.isChecked(), false)
    await page.keyboard.press('Escape')
    await button('放弃编辑').click()
    assert.equal(await page.locator('dialog[open]').count(), 0)
    assert.equal(await imageHash(attachment), preview)
  })

  async function openService(t, withAttachment = false) {
    const page = await openPage(t)
    const service = page.getByRole('link', { name: '模拟售后' })
    const button = name => page.getByRole('button', { name, exact: true })
    const reason = page.getByRole('textbox', { name: /问题描述/ })
    const attachment = page.getByAltText('已确认的副本')
    const home = page.getByRole('region', { name: '截图处理' })
    const leave = () => page.getByRole('link', { name: '截图处理' }).click()
    await service.click()
    await reason.waitFor()
    if (withAttachment) {
      await button('使用示例订单').click()
      await button('预览处理结果').click()
      await button('确认并添加凭证').click()
      await attachment.waitFor()
    }
    return { page, button, reason, attachment, home, service, leave }
  }

  test('仅改描述时默认继续填写，取消保留草稿，还原后直接离开', async t => {
    const { page, button, reason, home, leave } = await openService(t)
    const initial = await reason.inputValue()
    await reason.fill('希望换货')
    await leave()
    const stay = button('继续填写')
    await stay.waitFor()
    assert.ok(await stay.evaluate(el => el === document.activeElement))
    await page.keyboard.press('Escape')
    await stay.waitFor({ state: 'hidden' })
    assert.equal(await reason.inputValue(), '希望换货')
    await reason.fill(initial)
    await leave()
    await home.waitFor()
  })

  test('只添加附件后退也需确认，取消不换副本，移除后没有草稿', async t => {
    const { page, button, attachment, home, leave } = await openService(t, true)
    const url = page.url()
    const src = await attachment.getAttribute('src')
    await page.goBack()
    await button('继续填写').click()
    await page.waitForURL(url)
    assert.equal(await attachment.getAttribute('src'), src)
    await button('查看附件').click()
    await page.goBack()
    await button('继续查看').click()
    await page.waitForURL(url)
    await button('关闭预览').click()
    await button('移除附件').click()
    await leave()
    await home.waitFor()
  })

  test('关闭替换只放弃图片编辑，明确放弃草稿才清空表单', async t => {
    const { page, button, reason, attachment, home, service, leave } = await openService(t, true)
    const initial = await reason.inputValue()
    await reason.fill('左侧耳机有杂音')
    const src = await attachment.getAttribute('src')
    await button('使用示例订单').click()
    const recipient = page.getByRole('checkbox', { name: /收件人/ })
    assert.ok(await recipient.isChecked())
    await recipient.click()
    const url = page.url()
    await page.goBack()
    await page.getByText(/放弃本次图片编辑和未提交的售后草稿/).waitFor()
    await button('继续编辑').click()
    await page.waitForURL(url)
    assert.equal(await recipient.isChecked(), false)
    await button('取消处理').click()
    await button('放弃编辑').click()
    assert.equal(await attachment.getAttribute('src'), src)
    assert.equal(await reason.inputValue(), '左侧耳机有杂音')
    await leave()
    await button('放弃草稿').click()
    await home.waitFor()
    await service.click()
    assert.equal(await reason.inputValue(), initial)
    assert.equal(await attachment.count(), 0)
  })

  test('提交后修改会重新保护，再次提交后跳转不再询问', async t => {
    const { button, reason, home, leave } = await openService(t, true)
    await button('模拟提交申请').click()
    await reason.fill('申请检测')
    await leave()
    await button('继续填写').click()
    await button('模拟提交申请').click()
    await leave()
    await home.waitFor()
  })

  test('售后编辑时后退，继续编辑或按 Esc 保留遮挡和历史，放弃后才离开', async t => {
    const page = await openPage(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await page.getByRole('link', { name: '模拟售后' }).click()
    await button('使用示例订单').click()
    const serviceUrl = page.url()
    const serviceTitle = await page.title()
    await button('框选遮挡').click()
    await page.getByRole('group', { name: '截图画布' }).press('Enter')
    const mask = page.locator('[data-area-id="manual-1"]')
    const position = await mask.getAttribute('style')

    await page.goBack()
    await button('继续编辑').click()
    await page.waitForURL(serviceUrl)
    assert.equal(await page.title(), serviceTitle)
    assert.equal(await mask.getAttribute('style'), position)
    await button('撤销').click()
    assert.equal(await mask.count(), 0)
    await button('重做').click()
    assert.equal(await mask.getAttribute('style'), position)

    await page.goBack()
    await button('放弃并离开').waitFor()
    await page.keyboard.press('Escape')
    await page.waitForURL(serviceUrl)
    assert.equal(await mask.getAttribute('style'), position)

    await page.goBack()
    await page.getByRole('dialog', { name: '离开售后页？' }).evaluate(dialog => dialog.close())
    await page.waitForURL(serviceUrl)
    assert.equal(await mask.getAttribute('style'), position)

    await page.goBack()
    await button('放弃并离开').click()
    await page.getByRole('region', { name: '截图处理' }).waitFor()
    assert.equal(await page.locator('dialog[open]').count(), 0)
  })

  test('售后未确认的修改触发浏览器刷新警告，确认添加凭证后不再提示', async t => {
    const page = await openPage(t, '/demo/after-sales')
    const button = name => page.getByRole('button', { name, exact: true })
    const prompts = []
    page.on('dialog', async dialog => {
      prompts.push(dialog.type())
      await dialog.accept()
    })
    async function edit() {
      await button('使用示例订单').click()
      await page.getByRole('checkbox', { name: /收件人/ }).click()
    }

    await edit()
    await page.reload()
    assert.deepEqual(prompts, ['beforeunload'])
    await edit()
    await button('预览处理结果').click()
    await button('确认并添加凭证').click()
    await page.getByAltText('已确认的副本').waitFor()
    await page.reload()
    assert.deepEqual(prompts, ['beforeunload'])
  })
}
