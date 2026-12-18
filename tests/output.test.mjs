import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { after, before, describe, test } from 'node:test'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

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

describe('浏览器 PNG 输出', {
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

  async function openPage(t, path = '/') {
    const page = await browser.newPage()
    t.after(() => page.close())
    page.setDefaultTimeout(15_000)
    await page.goto(new URL(path, server.resolvedUrls.local[0]).href)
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
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
      assert.deepEqual(bytes, Buffer.from(preview))
    })
  }

  test('编码后的遮挡区有透明像素时拒绝交付，不能透出旧画布上的黑框', async t => {
    const page = await openPage(t)
    await assert.rejects(page.evaluate(async () => {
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
      } finally {
        HTMLCanvasElement.prototype.toBlob = original
      }
    }), /MASK_FAILED/)
  })

  test('独立页修改遮挡后，实际下载与最新预览一致', async t => {
    const page = await openPage(t)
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
    await page.getByRole('checkbox', { name: /收件人/ }).click()
    await button('取消处理').click()
    await button('继续编辑').click()
    assert.ok(await page.getByRole('checkbox', { name: /收件人/ }).isChecked())
    await page.keyboard.press('Escape')
    await button('放弃编辑').click()
    assert.equal(await page.locator('dialog[open]').count(), 0)
    assert.equal(await imageHash(attachment), preview)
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
})
