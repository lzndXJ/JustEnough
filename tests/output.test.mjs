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

// 直接解码预览文件，将指定位置与未经编辑的原图逐像素比较，防止整页误遮也通过检查。
async function checkOriginalPixels(page, hidden, visible = []) {
  const results = await page.getByAltText('即将交付的处理副本').evaluate(async (img, boxes) => {
    async function readRegions(url) {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob())
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      ctx.drawImage(bitmap, 0, 0)
      bitmap.close()
      return boxes.map(({ x, y, width, height }) => ctx.getImageData(x, y, width, height).data)
    }
    const source = await readRegions(document.querySelector('.picture img').src)
    const copy = await readRegions(img.src)
    return copy.map((pixels, index) => {
      if (pixels.every((v, i) => v === (i % 4 === 3 ? 255 : 0))) return 'black'
      return pixels.every((v, i) => v === source[index][i]) ? 'original' : 'changed'
    })
  }, [...hidden, ...visible])
  assert.deepEqual(results, [...hidden.map(() => 'black'), ...visible.map(() => 'original')])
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

  async function openPage(t) {
    const page = await browser.newPage()
    t.after(() => page.close())
    page.setDefaultTimeout(15_000)
    await page.goto(server.resolvedUrls.local[0])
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

  test('原图字段弹窗不关联信息卡，从工具栏进入信息卡后只导出授权的区县与金额区间', async t => {
    const page = await openSampleEditor(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await page.getByRole('radio', { name: '自己选择' }).check()
    await button('编辑收货地址').click()
    assert.doesNotMatch(await page.locator('.field-dialog').innerText(), /信息卡|展示粒度/)
    await button('关闭编辑').click()
    await button('信息卡').click()
    await button('进入信息卡').click()
    await button('编辑收货地址').click()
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

  test('H7 跨用途移动单价框后，自动补遮、预览提示和下载像素一致，明确保留可恢复原价', async t => {
    const page = await openSampleEditor(t)
    await page.setViewportSize({ width: 1380, height: 928 })
    const button = name => page.getByRole('button', { name, exact: true })
    const choose = name => page.getByRole('radio', { name }).check()
    const row = page.locator('[data-field="price"]')
    await row.waitFor()
    await button('信息卡').click()
    await button('进入信息卡').click()
    await choose('推荐朋友')
    await choose('公开晒单')
    await button('编辑单价').click()
    await button('精细区间').click()
    assert.equal(await page.locator('[data-card-field-id="price"] .card-row-value').innerText(), '约 600–700 元')
    await button('原图遮挡').click()
    await button('确认返回').click()
    await choose('推荐朋友')

    const mask = page.locator('.picture [data-area-id^="spot:price:"]')
    await mask.click()
    const box = await mask.boundingBox()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + Math.max(190, box.width + 10), y, { steps: 12 })
    await page.mouse.up()
    const manual = page.locator('.picture [data-area-id^="manual-"]')
    await manual.waitFor()
    assert.ok((await manual.boundingBox()).x >= box.x + box.width)
    await button('撤销').click()
    assert.equal(await manual.count(), 0)
    await button('重做').click()
    await manual.waitFor()
    assert.equal(await row.getByRole('checkbox').isChecked(), true)
    assert.match(await row.innerText(), /信息卡自动遮挡/)

    const image = page.getByAltText('即将交付的处理副本')
    const note = page.locator('#preview-guidance')
    const price = rect(306, 312, 228, 76)
    await button('预览处理结果').click()
    await checkOriginalPixels(page, [price])
    assert.doesNotMatch(await note.innerText(), /单价/)
    const digest = await imageHash(image)
    const [download] = await Promise.all([page.waitForEvent('download'), button('确认并下载').click()])
    assert.equal(hash('sha256', await readFile(await download.path())), digest)

    await button('保留单价').click()
    await button('预览处理结果').click()
    await checkOriginalPixels(page, [], [price])
    assert.match(await note.innerText(), /已保留[^。]*单价/)
  })

  async function openRepeatedOrder(t) {
    const page = await openSampleEditor(t)
    const boxes = [rect(20, 20, 140, 32), rect(220, 20, 140, 32), rect(20, 100, 240, 36)]
    await page.locator('.field-row').first().waitFor()
    await page.evaluate(async boxes => {
      const { localRecognizer } = await import('/src/ocr/index.ts')
      const occurrences = boxes.map((rect, i) => ({ id: 'spot-' + i, rect }))
      localRecognizer.recognize = async () => [
        { id: 'repeat', kind: 'price', value: '¥649.00', labels: ['单价'], occurrences: occurrences.slice(0, 2) },
        { id: 'number', kind: 'order_id', value: 'JE202612081036', occurrences: occurrences.slice(2) },
      ]
      const canvas = document.createElement('canvas')
      canvas.width = 400
      canvas.height = 180
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, 400, 180)
      ctx.fillStyle = '#2864c8'
      for (const box of boxes) ctx.fillRect(box.x, box.y, box.width, box.height)
      const transfer = new DataTransfer()
      transfer.items.add(new File([await new Promise(resolve => canvas.toBlob(resolve))], 'repeat.png', { type: 'image/png' }))
      const input = document.querySelector('input[type=file]')
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }, boxes)
    await page.locator('[data-field="repeat"]').waitFor()
    return { page, boxes }
  }

  test('推荐朋友查看信息卡后原图不变，卡片主动隐藏单价后两处价格都遮挡', async t => {
    const { page, boxes } = await openRepeatedOrder(t)
    const button = name => page.getByRole('button', { name, exact: true })
    const image = page.getByAltText('即将交付的处理副本')
    const prices = boxes.slice(0, 2)
    const number = boxes.slice(2)
    const priceChoice = page.locator('[data-field="repeat"] [role="checkbox"]')
    await page.getByRole('radio', { name: '推荐朋友' }).check()
    await button('预览处理结果').click()
    const before = await imageHash(image)
    await button('返回修改').click()
    await button('信息卡').click()
    await button('进入信息卡').click()
    assert.deepEqual(await page.locator('.card-row-value').allTextContents(), ['¥649.00'])
    await button('原图遮挡').click()
    assert.equal(await priceChoice.isChecked(), false)
    await button('预览处理结果').click()
    assert.equal(await imageHash(image), before)
    await checkOriginalPixels(page, number, prices)
    await button('返回修改').click()

    await button('信息卡').click()
    await button('进入信息卡').click()
    await page.getByRole('checkbox', { name: '展示单价' }).uncheck()
    await button('原图遮挡').click()
    await button('确认返回').click()
    assert.equal(await priceChoice.isChecked(), true)
    await button('预览处理结果').click()
    await checkOriginalPixels(page, boxes)
    await button('返回修改').click()

    // 编号是原图的自动推荐，单价是卡片的手动决定，换用途后两者应有不同结果。
    await page.getByRole('radio', { name: '联系客服' }).check()
    await button('预览处理结果').click()
    await checkOriginalPixels(page, prices, number)
    assert.doesNotMatch(await page.locator('#preview-guidance').innerText(), /单价[^。]*仍可见|已保留[^。]*单价/)
    const digest = await imageHash(image)
    const [download] = await Promise.all([page.waitForEvent('download'), button('确认并下载').click()])
    assert.equal(hash('sha256', await readFile(await download.path())), digest)
  })

  test('卡片限定金额和编号后，在原图连续换用途，预览和下载均遮住重复金额与完整编号', async t => {
    const { page, boxes } = await openRepeatedOrder(t)
    const button = name => page.getByRole('button', { name, exact: true })
    const choose = name => page.getByRole('radio', { name }).check()
    await button('信息卡').click()
    await button('进入信息卡').click()
    await button('编辑单价').click()
    await button('精细区间').click()
    await button('编辑订单编号').click()
    await button('编号后四位').click()
    await button('原图遮挡').click()
    await button('确认返回').click()
    for (const purpose of ['推荐朋友', '联系客服']) {
      await choose(purpose)
      assert.equal(await page.locator('.picture .mask').count(), 3)
      await button('预览处理结果').click()
      const image = page.getByAltText('即将交付的处理副本')
      await checkOriginalPixels(page, boxes)
      assert.doesNotMatch(await page.locator('#preview-guidance').innerText(), /仍可见|已保留|订单编号/)
      const digest = await imageHash(image)
      const [download] = await Promise.all([page.waitForEvent('download'), button('确认并下载').click()])
      assert.equal(hash('sha256', await readFile(await download.path())), digest)
    }
    await button('信息卡').click()
    await button('进入信息卡').click()
    assert.deepEqual(await page.locator('.card-row-value').allTextContents(), ['约 600–700 元', '****1036'])
  })

  test('隐藏手机和商品后往返原图，仅生成并下载已选价格区间', async t => {
    const page = await openSampleEditor(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await page.getByRole('checkbox', { name: /商品名称/ }).click()
    await button('信息卡').click()
    await button('进入信息卡').click()
    const phone = page.getByRole('checkbox', { name: '展示手机号码' })
    await phone.check()
    await phone.uncheck()
    await button('编辑单价').click()
    await button('精细区间').click()
    await button('原图遮挡').click()
    await button('确认返回').click()
    await button('信息卡').click()
    assert.match(await page.locator('#mode-description').innerText(), /预计展示 1 项/)
    await button('进入信息卡').click()
    assert.equal(await phone.isChecked(), false)
    assert.deepEqual(await page.locator('.card-row-value').allTextContents(), ['约 600–700 元'])
    const expected = await page.evaluate(async () => {
      const { renderAndVerify } = await import('/src/output/index.ts')
      const file = await renderAndVerify({ mode: 'card', rows: [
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
    await button('进入信息卡').click()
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
    await button('原图遮挡').click()
    await button('确认返回').click()
    await button('信息卡').click()
    await button('进入信息卡').click()
    await button('调整单价展示粒度').waitFor()
    assert.equal(await button('调整商品照片').count(), 0)
    assert.equal(await imageHash(image), plain)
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
    await page.getByRole('radio', { name: '自己选择' }).check()
    await button('信息卡').click()
    await button('进入信息卡').click()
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

  test('勾选收件人不能恢复被拦截的地址全文，往返和下载后仍需单独授权', async t => {
    const page = await openSampleEditor(t)
    const click = name => page.getByRole('button', { name, exact: true }).click()
    const address = page.locator('[data-card-field-id="address"]')
    const corrected = '上海市嘉定区示例路28号306室（林晓然收）'
    await click('信息卡')
    await click('进入信息卡')
    await click('移除照片')
    await click('编辑收货地址')
    await page.getByLabel('修正识别内容').fill(corrected)
    await click('保存修正')
    await click('编辑收货地址')
    await click('仅到区县')
    assert.equal(await address.locator('.card-row-value').innerText(), '上海市嘉定区')
    await click('编辑收货地址')
    await click('完整显示')
    await address.getByText('含受保护内容，未展示').waitFor()
    await page.getByRole('checkbox', { name: '展示收件人' }).check()

    // 单独生成不含地址的参考卡，同时核对两次预览与实际下载。
    const expected = Buffer.from(await page.evaluate(async () => {
      const { renderAndVerify } = await import('/src/output/index.ts')
      const file = await renderAndVerify({ mode: 'card', rows: [
        { label: '收件人', text: '林晓然', corrected: false },
        { label: '单价', text: '约 500–1000 元', corrected: false },
        { label: '商品名称', text: 'H7 无线降噪耳机', corrected: false },
      ] })
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())))
    })).toString('hex')
    const preview = page.getByAltText('即将交付的处理副本')
    async function checkWithoutAddress() {
      assert.equal(await address.getByRole('checkbox').isChecked(), false)
      assert.equal(await imageHash(preview), expected)
    }
    await checkWithoutAddress()
    await click('原图遮挡')
    await click('确认返回')
    await click('信息卡')
    assert.match(await page.locator('#mode-description').innerText(), /预计展示 3 项/)
    await click('进入信息卡')
    await checkWithoutAddress()
    const [download] = await Promise.all([page.waitForEvent('download'), click('确认并下载')])
    assert.equal(hash('sha256', await readFile(await download.path())), expected)
    await address.getByRole('checkbox').check()
    assert.equal(await address.locator('.card-row-value').innerText(), corrected)
    assert.notEqual(await imageHash(preview), expected)
  })

  test('同时存在可展示行和冲突项时，核对并隐藏冲突项后才开放预览', async t => {
    const page = await openSampleEditor(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await button('信息卡').click()
    await button('进入信息卡').click()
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
    await button('进入信息卡').click()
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
    assert.equal(await page.locator('.picture .mask').count(), 1)
    assert.ok(await page.getByRole('checkbox', { name: /手机号码/ }).isChecked())
    await button('预览处理结果').click()
    const image = page.getByAltText('即将交付的处理副本')
    const digest = await imageHash(image)
    await checkOriginalPixels(page, [rect(316, 586, 250, 60)], [rect(306, 312, 228, 76), rect(306, 178, 370, 58)])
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

  test('调序后只下载当前卡片，取消返回原图和旧图事件不影响新预览', async t => {
    const page = await openSampleEditor(t)
    const button = name => page.getByRole('button', { name, exact: true })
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
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      button('确认并下载').click(),
    ])
    assert.equal(hash('sha256', await readFile(await download.path())), digest)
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

  test('未保存的修改触发浏览器刷新警告，确认下载后不再提示', async t => {
    const page = await openSampleEditor(t)
    const button = name => page.getByRole('button', { name, exact: true })
    const prompts = []
    page.on('dialog', async dialog => {
      prompts.push(dialog.type())
      await dialog.accept()
    })
    const recipient = page.getByRole('checkbox', { name: /收件人/ })
    await recipient.click()
    await page.reload()
    assert.deepEqual(prompts, ['beforeunload'])
    await button('使用示例订单').click()
    await page.locator('[data-purpose-option="public_post"]').click()
    await recipient.click()
    await button('预览处理结果').click()
    await Promise.all([page.waitForEvent('download'), button('确认并下载').click()])
    await page.reload()
    assert.deepEqual(prompts, ['beforeunload'])
  })
}
