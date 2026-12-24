import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const executablePath = process.env.CHROMIUM_PATH || [
  chromium.executablePath(),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  process.env.ProgramFiles + '/Google/Chrome/Application/chrome.exe',
  process.env['ProgramFiles(x86)'] + '/Microsoft/Edge/Application/msedge.exe',
].find(existsSync)

test('编辑器浏览器交互', { skip: !executablePath && '请设置 CHROMIUM_PATH' }, async t => {
  const server = await createServer({ server: { host: '127.0.0.1', port: 0 } })
  t.after(() => server.close())
  await server.listen()
  const browser = await chromium.launch({ executablePath })
  t.after(() => browser.close())

  async function open(t, mobile = false, purpose = 'public_post') {
    const page = await browser.newPage({
      viewport: mobile ? { width: 375, height: 667 } : { width: 1280, height: 720 },
      hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce',
    })
    t.after(() => page.close())
    page.setDefaultTimeout(15_000)
    await page.goto(server.resolvedUrls.local[0])
    await page.getByRole('button', { name: '使用示例订单', exact: true }).click()
    await page.locator(`[data-purpose-option="${purpose}"]`).click()
    await page.getByRole('button', { name: '选中遮挡框 收件人', exact: true }).waitFor()
    return page
  }

  async function touchInput(page) {
    const session = await page.context().newCDPSession(page)
    return (type, ...touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints })
  }

  async function checkMaskedPreview(page, x, y, width, height) {
    await page.getByRole('button', { name: '预览处理结果' }).click()
    const black = await page.getByAltText('即将交付的处理副本').evaluate(async (img, [x, y, w, h]) => {
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, -x, -y)
      return ctx.getImageData(0, 0, w, h).data.every((v, i) => v === (i % 4 === 3 ? 255 : 0))
    }, [x, y, width, height])
    assert.ok(black, '预览文件的整个指定区域应为不透明纯黑')
  }

  await t.test('旧链接回到选图页，页头只保留品牌、使用说明和主题开关', async t => {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
    t.after(() => page.close())
    await page.goto(new URL('/demo/after-sales', server.resolvedUrls.local[0]).href)
    await page.locator('.picker-stage').waitFor()
    assert.equal(new URL(page.url()).pathname, '/')
    const header = page.getByRole('banner')
    assert.equal((await header.innerText()).trim(), 'JustEnough')
    assert.equal(await header.getByRole('navigation').count(), 0)
    await header.getByRole('button', { name: '使用说明' }).click()
    const help = page.getByRole('dialog', { name: '使用说明' })
    assert.doesNotMatch(await help.innerText(), /售后|添加凭证/)
    await help.getByRole('button', { name: '关闭说明' }).click()
    await header.getByRole('button', { name: '切换深色模式' }).click()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  })

  await t.test('首页默认进入选图界面，选图后选择四项分享用途模板或自定义命名模板再进入微调编辑', async t => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
    t.after(() => page.close())
    page.setDefaultTimeout(15_000)
    await page.goto(new URL('/', server.resolvedUrls.local[0]).href)

    // 1. 进入后首先出现选图界面，不直接展示样例图编辑画布
    await page.locator('.picker-stage').waitFor()
    assert.doesNotMatch(await page.locator('.picker-stage').innerText(), /下一步/)
    assert.equal(await page.locator('.picture').count(), 0)
    assert.equal(await page.locator('.workspace').count(), 0)

    // 2. 选择示例订单后进入四项分享用途模板选择界面
    await page.getByRole('button', { name: '使用示例订单', exact: true }).click()
    await page.locator('.purpose-stage').waitFor()
    assert.equal(await page.locator('.workspace').count(), 0)
    const thumb = await page.locator('.purpose-thumb').boundingBox()
    const panel = await page.locator('.purpose-picker-panel').boundingBox()
    const viewport = page.viewportSize()
    assert.ok(thumb.height > viewport.height / 2 && panel.height > viewport.height / 2)
    assert.ok(thumb.x + thumb.width <= panel.x && panel.y + panel.height <= viewport.height)
    for (const id of ['public_post', 'recommend', 'customer_support', 'custom']) {
      assert.equal(await page.locator(`[data-purpose-option="${id}"]`).count(), 1)
    }

    // 3. 选择「联系客服」模板进入微调编辑，按该模板自动遮挡 3 处
    await page.locator('[data-purpose-option="customer_support"]').click()
    await page.getByRole('button', { name: '选中遮挡框 收件人', exact: true }).waitFor()
    assert.equal(await page.locator('.mask').count(), 3)
    assert.equal(await page.getByRole('checkbox', { name: /订单编号/ }).isChecked(), false)

    // 4. 返回选图并重新选图，创建自定义命名模板（仅自动遮挡手机号码、收货地址、金额）
    await page.getByRole('button', { name: '重新选图', exact: true }).click()
    await page.locator('.picker-stage').waitFor()
    await page.getByRole('button', { name: '使用示例订单', exact: true }).click()
    await page.getByRole('button', { name: '新建自定义模板', exact: true }).click()
    const dlg = page.locator('dialog.template-dialog')
    await dlg.waitFor()
    await dlg.getByLabel('模板名称').fill('发小红书晒图')
    await dlg.getByRole('checkbox', { name: /收件人/ }).click()
    await dlg.getByRole('checkbox', { name: /金额/ }).click()
    await dlg.getByRole('button', { name: '保存并进入编辑', exact: true }).click()

    // 5. 自动按自定义模板遮挡 3 处（手机号码、收货地址、单价），收件人与订单编号未自动遮挡
    await page.getByRole('button', { name: '选中遮挡框 手机号码', exact: true }).waitFor()
    assert.equal(await page.locator('.mask').count(), 3)
    assert.equal(await page.getByRole('checkbox', { name: /手机号码/ }).isChecked(), true)
    assert.equal(await page.getByRole('checkbox', { name: /收货地址/ }).isChecked(), true)
    assert.equal(await page.getByRole('checkbox', { name: /单价/ }).isChecked(), true)
    assert.equal(await page.getByRole('checkbox', { name: /收件人/ }).isChecked(), false)
    assert.equal(await page.getByRole('checkbox', { name: /订单编号/ }).isChecked(), false)
    assert.equal(await page.getByRole('radio', { name: '发小红书晒图', exact: true }).isChecked(), true)

    // 6. 在微调编辑阶段编辑该自定义模板（改为仅遮挡金额）并立即生效
    await page.getByRole('button', { name: '编辑模板 发小红书晒图', exact: true }).click()
    await dlg.waitFor()
    await dlg.getByLabel('模板名称').fill('仅遮金额')
    await dlg.getByRole('checkbox', { name: /手机号码/ }).click()
    await dlg.getByRole('checkbox', { name: /收货地址/ }).click()
    await dlg.getByRole('button', { name: '保存修改', exact: true }).click()
    assert.equal(await page.locator('.mask').count(), 1)
    assert.equal(await page.getByRole('checkbox', { name: /单价/ }).isChecked(), true)
    assert.equal(await page.getByRole('radio', { name: '仅遮金额', exact: true }).isChecked(), true)

    // 7. 仅保存模板名称和字段类型，绝不写入任何 OCR 正文；刷新后模板仍在并可删除
    const stored = await page.evaluate(() => localStorage.getItem('justenough.custom-purpose-templates.v1') ?? '')
    assert.match(stored, /仅遮金额/)
    assert.doesNotMatch(stored, /138|林栖梧|JE2026/)
    await page.reload()
    await page.getByRole('button', { name: '使用示例订单', exact: true }).click()
    await page.locator('.custom-template-trigger', { hasText: '仅遮金额' }).waitFor()
    await page.getByRole('button', { name: '删除模板 仅遮金额', exact: true }).click()
    assert.equal(await page.locator('.custom-template-trigger', { hasText: '仅遮金额' }).count(), 0)
  })

  await t.test('长图和宽图在用途页与预览中默认完整显示，放大后可以恢复全图', async t => {
    async function checkFit(image) {
      await image.waitFor()
      const fits = await image.evaluate(async img => {
        await img.decode()
        const rect = img.getBoundingClientRect()
        const panel = img.parentElement
        const bounds = panel.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
          && rect.left >= bounds.left && rect.right <= bounds.right
          && rect.top >= bounds.top && rect.bottom <= bounds.bottom
          && panel.scrollHeight <= panel.clientHeight && panel.scrollWidth <= panel.clientWidth
          && Math.abs(rect.width - rect.height * img.naturalWidth / img.naturalHeight) < 1
      })
      assert.ok(fits, '图片应等比放入容器，横向和竖向均不需要滚动')
    }

    for (const [width, height, viewport] of [
      [1279, 2774, { width: 1280, height: 720 }],
      [640, 1700, { width: 390, height: 844 }],
      [2000, 400, { width: 375, height: 667 }],
    ]) {
      const page = await browser.newPage({ viewport, reducedMotion: 'reduce' })
      t.after(() => page.close())
      page.setDefaultTimeout(15_000)
      await page.goto(server.resolvedUrls.local[0])
      await page.locator('.picker-stage').waitFor()
      const png = await page.evaluate(async ([w, h]) => {
        const { localRecognizer } = await import('/src/ocr/index.ts')
        localRecognizer.recognize = async () => [{
          id: 'price', kind: 'price', value: '¥12.00',
          occurrences: [{ id: 'p1', rect: { x: 24, y: 24, width: 100, height: 30 } }],
        }]
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = 'white'
        ctx.fillRect(0, 0, w, h)
        return canvas.toDataURL().split(',')[1]
      }, [width, height])
      await page.locator('input[type=file]').setInputFiles({
        name: '测试.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
      })
      await checkFit(page.locator('.purpose-thumb img'))
      await page.locator('[data-purpose-option="public_post"]').click()
      await page.locator('.picture .mask').waitFor()
      await page.getByRole('button', { name: '预览处理结果' }).click()
      const dialog = page.locator('.preview-dialog')
      const image = dialog.locator('img')
      await checkFit(image)
      assert.ok(await dialog.evaluate(el => el.scrollHeight <= el.clientHeight))
      await dialog.getByRole('button', { name: '原始大小' }).click()
      assert.deepEqual(await image.evaluate(img => [img.clientWidth, img.clientHeight]), [width, height])
      await dialog.locator('.preview-stage').evaluate(el => el.scrollTo(500, 500))
      await dialog.getByRole('button', { name: '适应窗口' }).click()
      await checkFit(image)
    }
  })

  await t.test('工作台切换用途后更换图片，新图按当前用途遮挡订单号和金额，不回退旧用途', async t => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
    t.after(() => page.close())
    page.setDefaultTimeout(15_000)
    await page.goto(new URL('/', server.resolvedUrls.local[0]).href)
    await page.getByRole('button', { name: '使用示例订单', exact: true }).click()
    // 1. 先按「联系客服」进入工作台（订单编号与单价默认不遮挡）
    await page.locator('[data-purpose-option="customer_support"]').click()
    await page.getByRole('button', { name: '选中遮挡框 收件人', exact: true }).waitFor()
    assert.equal(await page.getByRole('checkbox', { name: /订单编号/ }).isChecked(), false)
    assert.equal(await page.getByRole('checkbox', { name: /单价/ }).isChecked(), false)

    // 2. 在工作台切换为「公开晒单」
    await page.getByRole('radio', { name: '公开晒单' }).check()
    assert.equal(await page.getByRole('checkbox', { name: /订单编号/ }).isChecked(), true)
    assert.equal(await page.getByRole('checkbox', { name: /单价/ }).isChecked(), true)

    // 3. 更换一张带订单号与金额的新图，验证新图沿用当前「公开晒单」并自动遮挡两者
    await page.evaluate(async () => {
      const { localRecognizer } = await import('/src/ocr/index.ts')
      localRecognizer.recognize = async () => [
        { id: 'ord-new', kind: 'order_id', value: 'JE202699990001', occurrences: [{ id: 'o1', rect: { x: 40, y: 40, width: 220, height: 32 } }] },
        { id: 'prc-new', kind: 'price', value: '¥888.00', occurrences: [{ id: 'p1', rect: { x: 40, y: 100, width: 140, height: 32 } }] },
      ]
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 300
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, 480, 300)
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      const transfer = new DataTransfer()
      transfer.items.add(new File([blob], 'switched.png', { type: 'image/png' }))
      const input = document.querySelector('input[type=file]')
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await page.getByRole('button', { name: '确认更换', exact: true }).click()
    await page.getByRole('checkbox', { name: /订单编号/ }).waitFor()
    assert.equal(await page.getByRole('radio', { name: '公开晒单' }).isChecked(), true)
    assert.equal(await page.getByRole('checkbox', { name: /订单编号/ }).isChecked(), true)
    assert.equal(await page.getByRole('checkbox', { name: /888\.00/ }).isChecked(), true)
    assert.equal(await page.locator('.picture .mask').count(), 2)
    await checkMaskedPreview(page, 40, 40, 220, 32)
  })

  await t.test('信息卡手动授权并编辑后，仅重命名当前自定义模板，撤销和重做均不能恢复旧展示许可', async t => {
    const page = await open(t)
    const button = name => page.getByRole('button', { name, exact: true })
    // 1. 新建自定义模板（隐藏收件人、手机号、地址、金额，保留商品）
    await button('新建自定义模板').click()
    const dlg = page.locator('dialog.template-dialog')
    await dlg.getByLabel('模板名称').fill('原名模板')
    await dlg.getByRole('checkbox', { name: /金额/ }).click()
    await dlg.getByRole('button', { name: '保存并应用', exact: true }).click()

    // 2. 进入信息卡，手动授权原本隐藏的手机号，再额外勾选单价制造撤销历史，随后撤销一步保留重做栈
    await button('信息卡').click()
    await button('进入信息卡').click()
    const phoneCheck = page.getByRole('checkbox', { name: '展示手机号码' })
    const priceCheck = page.getByRole('checkbox', { name: '展示单价' })
    assert.equal(await phoneCheck.isChecked(), false)
    assert.equal(await priceCheck.isChecked(), false)
    await phoneCheck.check()
    await priceCheck.check()
    await button('撤销').click()
    assert.equal(await phoneCheck.isChecked(), true)
    assert.equal(await priceCheck.isChecked(), false)
    assert.equal(await button('撤销').isEnabled(), true)
    assert.equal(await button('重做').isEnabled(), true)

    // 3. 仅修改当前模板名称，不改字段类型
    await button('编辑模板 原名模板').click()
    await dlg.getByLabel('模板名称').fill('改名后模板')
    await dlg.getByRole('button', { name: '保存修改', exact: true }).click()

    // 4. 已撤回的展示许可不再勾选，且撤销、重做均禁用且快捷键无法恢复
    assert.equal(await phoneCheck.isChecked(), false)
    assert.equal(await priceCheck.isChecked(), false)
    assert.equal(await button('撤销').isDisabled(), true)
    assert.equal(await button('重做').isDisabled(), true)
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+Shift+z')
    assert.equal(await phoneCheck.isChecked(), false)
    assert.equal(await priceCheck.isChecked(), false)

    await button('删除模板 改名后模板').click()
  })

  await t.test('移动端工作台可直接新建、编辑和删除当前自定义模板，无需离开工作台', async t => {
    const page = await open(t, true)
    const dlg = page.locator('dialog.template-dialog')
    const select = page.getByRole('combobox', { name: '分享用途' })

    // 1. 移动端新建自定义模板（仅遮挡金额）
    await page.getByRole('button', { name: '新建自定义模板', exact: true }).tap()
    await dlg.waitFor()
    await dlg.getByLabel('模板名称').fill('移动模板')
    await dlg.getByRole('checkbox', { name: /收件人/ }).tap()
    await dlg.getByRole('checkbox', { name: /手机号码/ }).tap()
    await dlg.getByRole('checkbox', { name: /收货地址/ }).tap()
    await dlg.getByRole('checkbox', { name: /金额/ }).tap()
    await dlg.getByRole('button', { name: '保存并应用', exact: true }).tap()
    assert.equal(await page.locator('.picture .mask').count(), 1)
    assert.match(await select.locator('option:checked').innerText(), /移动模板/)

    // 2. 在工作台直接编辑当前模板（改名并新增遮挡手机号码）
    await page.getByRole('button', { name: '编辑当前模板 移动模板', exact: true }).tap()
    await dlg.waitFor()
    await dlg.getByLabel('模板名称').fill('移动改名')
    await dlg.getByRole('checkbox', { name: /手机号码/ }).tap()
    await dlg.getByRole('button', { name: '保存修改', exact: true }).tap()
    assert.equal(await page.locator('.picture .mask').count(), 2)
    assert.match(await select.locator('option:checked').innerText(), /移动改名/)

    // 3. 在工作台直接删除当前模板，自动安全回落并从选项移除
    await page.getByRole('button', { name: '删除当前模板 移动改名', exact: true }).tap()
    assert.equal(await page.locator('.picture .mask').count(), 6)
    assert.equal(await select.inputValue(), 'public_post')
    assert.equal(await select.locator('option', { hasText: '移动改名' }).count(), 0)
  })

  await t.test('PC 端进入微调编辑时首帧即按自适应尺寸渲染，不先按原图放置再闪烁缩放', async t => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' })
    t.after(() => page.close())
    page.setDefaultTimeout(15_000)
    await page.goto(new URL('/', server.resolvedUrls.local[0]).href)
    await page.getByRole('button', { name: '使用示例订单', exact: true }).click()
    await page.locator('.purpose-stage').waitFor()

    // 在点击进入微调编辑前挂载观察器，记录 .picture 可见后的全部尺寸快照
    await page.evaluate(() => {
      const history = []
      window.__pictureSizes = history
      const record = () => {
        const el = document.querySelector('.picture')
        if (!el) return
        const style = getComputedStyle(el)
        if (style.visibility === 'hidden') return
        const rect = el.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return
        const w = Math.round(rect.width)
        const h = Math.round(rect.height)
        const last = history.at(-1)
        if (!last || last[0] !== w || last[1] !== h) history.push([w, h])
      }
      const mo = new MutationObserver(record)
      mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
      window.__stopPictureWatch = () => mo.disconnect()
    })

    await page.locator('[data-purpose-option="public_post"]').click()
    await page.getByRole('button', { name: '选中遮挡框 收件人', exact: true }).waitFor()
    await page.waitForTimeout(120)
    const sizes = await page.evaluate(() => {
      window.__stopPictureWatch?.()
      return window.__pictureSizes
    })
    assert.equal(sizes.length, 1, 'PC 端可见后应一步到位为最终自适应尺寸，不应发生先默认放置再闪缩: ' + JSON.stringify(sizes))
    assert.ok(sizes[0][0] < 960 && sizes[0][1] < 1240, '示例大图应按自适应缩小渲染而非 100% 原始尺寸')
  })

  await t.test('框选默认中空线框并支持切换实心遮挡，预览始终遮黑且自适应大小有效', async t => {
    const page = await open(t)
    const mask = page.locator('.picture .mask').first()
    const readMark = () => mask.evaluate(el => {
      const style = getComputedStyle(el)
      return [style.backgroundColor, style.outlineStyle, style.outlineColor]
    })
    const solidBtn = page.getByRole('button', { name: '遮挡', exact: true })
    const outlineBtn = page.getByRole('button', { name: '中空线框', exact: true })
    assert.equal(await outlineBtn.getAttribute('aria-pressed'), 'true')
    assert.equal(await solidBtn.getAttribute('aria-pressed'), 'false')
    const outlineMark = await readMark()
    assert.deepEqual(outlineMark, ['rgba(0, 0, 0, 0)', 'solid', 'rgb(22, 133, 84)'])
    assert.equal(await page.locator('.guide').count(), 0)

    // 切换为实心遮挡后显示深黑填充，再切回中空线框恢复透明绿线框。
    await solidBtn.click()
    assert.equal(await solidBtn.getAttribute('aria-pressed'), 'true')
    const solidMark = await readMark()
    assert.deepEqual(solidMark, ['rgb(17, 17, 17)', 'solid', 'rgb(17, 17, 17)'])
    await outlineBtn.click()
    assert.deepEqual(await readMark(), outlineMark)

    // 验证主显示自适应图片大小：手动放大后点击「自适应」或 Ctrl+0 恢复完整适配。
    const autoFitBtn = page.getByRole('button', { name: '自适应图片大小', exact: true })
    assert.equal(await autoFitBtn.getAttribute('aria-pressed'), 'true')
    await page.getByRole('button', { name: '放大', exact: true }).click()
    assert.equal(await autoFitBtn.getAttribute('aria-pressed'), 'false')
    await autoFitBtn.click()
    assert.equal(await autoFitBtn.getAttribute('aria-pressed'), 'true')
    await page.getByRole('button', { name: '放大', exact: true }).click()
    await page.keyboard.press('Control+0')
    assert.equal(await autoFitBtn.getAttribute('aria-pressed'), 'true')

    const bytes = await page.locator('.picture img').evaluate(async img => {
      const response = await fetch(img.src)
      return Array.from(new Uint8Array(await response.arrayBuffer()))
    })
    // 用相同字节重新上传，模拟缺少本地语言包，不能套用示例的预设字段。
    await page.route('**/ocr-runtime/**', route => route.fulfill({ status: 404 }))
    const missingLanguage = page.waitForResponse('**/ocr-runtime/*.traineddata.gz')
    await page.locator('input[type=file]').setInputFiles({
      name: '示例订单.png', mimeType: 'image/png', buffer: Buffer.from(bytes),
    })
    assert.equal((await missingLanguage).status(), 404)
    await page.locator('.pan-tool').click()
    await page.getByText(/识别不可用/).waitFor()
    assert.equal(await page.locator('.picture [data-area-id]').count(), 0)
    await page.locator('.draw-tool').click()
    await page.locator('.manual-view .canvas-area').press('Enter')
    // 键盘新建框在默认中空线框模式下保持透明绿线框；切到实心遮挡（取消选中）后呈深黑实心，再次选中呈绿边。
    assert.deepEqual(await readMark(), outlineMark)
    await solidBtn.click()
    assert.deepEqual(await readMark(), solidMark)
    await mask.click()
    assert.deepEqual(await readMark(), ['rgb(17, 17, 17)', 'solid', 'rgb(22, 133, 84)'])
    await outlineBtn.click()
    assert.deepEqual(await readMark(), outlineMark)
    assert.equal(await page.locator('.guide').count(), 0)
    assert.match(await page.locator('.summary').innerText(), /将遮挡\s*1\s*处/)

    // 即使编辑时保持中空线框，预览文件指定区域仍严格为不透明纯黑，返回编辑保持中空线框。
    await page.getByRole('button', { name: '预览处理结果' }).click()
    const copy = page.getByAltText('即将交付的处理副本')
    await copy.waitFor()
    assert.match(await page.locator('#preview-guidance').innerText(), /识别不可用/)
    assert.ok(await page.locator('.picture img').isHidden())
    const center = await copy.evaluate(async img => {
      await img.decode()
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(img, Math.floor(img.naturalWidth / 2), Math.floor(img.naturalHeight / 2), 1, 1, 0, 0, 1, 1)
      return Array.from(ctx.getImageData(0, 0, 1, 1).data)
    })
    assert.deepEqual(center, [0, 0, 0, 255])
    await page.getByRole('button', { name: '返回修改' }).click()
    assert.ok(await page.locator('.picture img').isVisible())
    assert.deepEqual(await readMark(), outlineMark)
  })

  for (const [purpose, entry] of [['public_post', '公开晒单'], ['customer_support', '联系客服']]) {
    await t.test(entry + '切换焦点后只操作当前框，聚焦收件人时不误删手机号', async t => {
      const page = await open(t, false, purpose)
      const phone = page.getByRole('button', { name: '选中遮挡框 手机号码' })
      const address = page.getByRole('button', { name: '选中遮挡框 收货地址' })
      await phone.click()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Backspace')
      assert.equal(await phone.count(), 1)
      assert.equal(await page.getByRole('button', { name: '选中遮挡框 收件人' }).count(), 0)
      await page.keyboard.press('Control+z')
      await phone.click()
      await page.keyboard.press('Tab')
      assert.ok(await address.evaluate(el => el === document.activeElement))
      assert.equal(await address.getAttribute('aria-pressed'), 'true')
      await page.keyboard.press('ArrowRight')
      assert.equal(await page.locator('.picture [data-area-id^="manual-"]').count(), 1)
      assert.equal(await phone.count(), 1)
      await page.keyboard.press('Control+z')
      await phone.click()
      await page.keyboard.press('Tab')
      await page.keyboard.press('Delete')
      assert.equal(await address.count(), 0)
      assert.equal(await phone.count(), 1)
      await checkMaskedPreview(page, 316, 586, 250, 60)
    })

    await t.test(entry + '第二指落在画布留白时取消单指移动，保留原遮挡和历史', async t => {
      const page = await open(t, true, purpose)
      const touch = await touchInput(page)
      const phone = page.getByRole('button', { name: '选中遮挡框 手机号码' })
      await phone.tap()
      const initial = await phone.getAttribute('style')
      const box = await phone.boundingBox()
      const view = await page.locator('.canvas-area').boundingBox()
      const image = await page.locator('.picture').boundingBox()
      const first = { id: 1, x: box.x + box.width / 2, y: box.y + box.height / 2 }
      const second = { id: 2, x: view.x + 6, y: image.y + 24 }
      assert.ok(second.x < image.x)
      await touch('touchStart', first)
      // 分别覆盖手指刚落下和已经开始拖动的情形。
      if (purpose === 'public_post') {
        first.y += 12
        await touch('touchMove', first)
        await page.locator('.draft').waitFor()
      }
      await touch('touchStart', first, second)
      assert.equal(await page.locator('.draft').count(), 0)
      await touch('touchMove', { ...first, y: first.y + 40 }, second)
      await touch('touchEnd')
      assert.ok((await page.locator('.picture').boundingBox()).width > image.width, '双指拉开仍可缩放')
      assert.equal(await phone.getAttribute('style'), initial)
      assert.equal(await page.locator('.picture .mask').count(), purpose === 'public_post' ? 6 : 3)
      assert.ok(await page.getByRole('button', { name: '撤销' }).isDisabled())
      await checkMaskedPreview(page, 316, 586, 250, 60)
    })
  }

  await t.test('手机横竖细框从中心拖动时只平移，不误缩放', async t => {
    const page = await open(t, true)
    const touch = await touchInput(page)
    const image = await page.locator('.picture').boundingBox()
    await page.locator('.draw-tool').tap()
    const start = { id: 1, x: image.x + 50, y: image.y + 40 }
    for (const [width, height] of [[90, 8], [8, 90]]) {
      await touch('touchStart', start)
      await touch('touchMove', { id: 1, x: start.x + width, y: start.y + height })
      await touch('touchEnd')
      const mask = page.locator('.picture [data-area-id^="manual-"]')
      await mask.tap()
      const before = await mask.boundingBox()
      const center = { id: 1, x: before.x + before.width / 2, y: before.y + before.height / 2 }
      await touch('touchStart', center)
      await touch('touchMove', { id: 1, x: center.x + 20, y: center.y + 50 })
      await touch('touchEnd')
      const after = await mask.boundingBox()
      assert.deepEqual([after.width, after.height], [before.width, before.height])
      assert.ok(Math.abs(after.x - before.x - 20) < 1 && Math.abs(after.y - before.y - 50) < 1)
      await page.keyboard.press('Control+z')
      await page.keyboard.press('Control+z')
      assert.equal(await mask.count(), 0)
    }
  })

  await t.test('自动勾选遮挡，悬停右侧信息栏触发左侧黄框与右侧文字变色联动，单击遮挡框只选中，取消和撤销会同步回字段', async t => {
    const page = await open(t)
    const row = page.locator('.field-row[data-field="recipient"]')
    const field = page.getByRole('checkbox', { name: /收件人/ })
    await field.hover()
    const linkedMask = page.locator('.mask.is-linked')
    assert.equal(await linkedMask.count(), 1)
    assert.equal(await row.evaluate(el => el.classList.contains('is-linked')), true)
    const linkedStyle = await page.evaluate(() => {
      const mask = document.querySelector('.mask.is-linked')
      const copy = document.querySelector('.field-row[data-field="recipient"] .field-copy')
      const maskStyle = mask ? getComputedStyle(mask) : null
      const copyStyle = copy ? getComputedStyle(copy) : null
      return {
        maskOutline: maskStyle?.outlineColor,
        maskShadow: maskStyle?.boxShadow,
        maskAnimation: maskStyle?.animationName,
        textColor: copyStyle?.color,
        textShadow: copyStyle?.textShadow,
        textAnimation: copyStyle?.animationName,
      }
    })
    assert.equal(linkedStyle.maskOutline, 'rgb(245, 180, 0)')
    assert.doesNotMatch(linkedStyle.maskShadow ?? '', /245,\s*180,\s*0/)
    assert.equal(linkedStyle.maskAnimation, 'none')
    assert.equal(linkedStyle.textColor, 'rgb(184, 122, 0)')
    assert.equal(linkedStyle.textShadow, 'none')
    assert.equal(linkedStyle.textAnimation, 'none')
    assert.ok(await field.isChecked())
    await page.getByRole('button', { name: '选中遮挡框 收件人' }).click()
    assert.equal(await page.locator('.mask').count(), 6)
    await page.getByRole('button', { name: '取消遮挡', exact: true }).click()
    assert.equal(await field.isChecked(), false)
    await page.keyboard.press('Control+z')
    assert.ok(await field.isChecked())
  })

  await t.test('触屏取消卡片拖动时保留顺序和授权，不打开调档菜单', async t => {
    const page = await open(t, true)
    const touch = await touchInput(page)
    await page.getByRole('button', { name: '信息卡', exact: true }).tap()
    await page.getByRole('button', { name: '进入信息卡' }).tap()
    const rows = page.locator('.card-sheet [data-sort-id]')
    await rows.first().scrollIntoViewIfNeeded()
    const visible = () => rows.evaluateAll(items => items.map(el => el.dataset.sortId))
    const allowed = () => page.locator('[data-card-field-id]:has(input:checked)')
      .evaluateAll(items => items.map(el => el.dataset.cardFieldId))
    const before = await visible()
    assert.deepEqual(before, ['price', 'product'])
    const box = await rows.first().boundingBox()
    await touch('touchStart', { id: 1, x: box.x + box.width / 2, y: box.y + box.height / 2 })
    const active = page.locator('.card-sheet .sorting')
    await active.waitFor()
    await touch('touchCancel')
    await active.waitFor({ state: 'detached' })
    assert.deepEqual(await visible(), before)
    assert.deepEqual(await allowed(), before)
    assert.equal(await page.locator('.quick-bar').count(), 0)
  })

  await t.test('触屏长按排序支持边缘滚动，普通滑动和多指中断不改顺序', async t => {
    const page = await open(t, true)
    const touch = await touchInput(page)
    await page.getByRole('button', { name: '信息卡', exact: true }).tap()
    await page.getByRole('button', { name: '进入信息卡' }).tap()
    const list = page.locator('.card-fields ol')
    const panel = page.locator('.panel-controls')
    const order = () => list.locator('li').evaluateAll(items => items.map(el => el.dataset.sortId))
    const before = await order()
    // 让字段超出一屏，确保必须滚动才能命中末行。
    await page.addStyleTag({ content: '.panel-controls { height: 210px !important; overflow-y: auto !important }' })
    const first = list.locator('.card-row-body').first()
    async function start() {
      await first.evaluate(el => el.scrollIntoView({ block: 'center' }))
      const box = await first.boundingBox()
      const point = { id: 1, x: box.x + box.width / 2, y: box.y + box.height / 2 }
      await touch('touchStart', point)
      return point
    }
    const active = list.locator('.sorting')
    const original = await start()
    const initial = await panel.evaluate(el => el.scrollTop)
    for (const dy of [20, 40, 60]) await touch('touchMove', { ...original, y: original.y - dy })
    await touch('touchEnd')
    await page.waitForFunction(y => document.querySelector('.panel-controls').scrollTop > y, initial)
    assert.deepEqual(await order(), before)

    const point = await start()
    await active.waitFor()
    await touch('touchStart', point, { ...point, x: point.x + 40, id: 2 })
    await active.waitFor({ state: 'detached' })
    await touch('touchEnd')
    assert.deepEqual(await order(), before)

    const drag = await start()
    await active.waitFor()
    const bounds = await panel.boundingBox()
    await touch('touchMove', { ...drag, y: bounds.y + bounds.height - 30 })
    await page.waitForFunction(() => {
      const el = document.querySelector('.panel-controls')
      return el.scrollTop + el.clientHeight >= el.scrollHeight - 1
    })
    await touch('touchEnd')
    await active.waitFor({ state: 'detached' })
    assert.deepEqual(await order(), [...before.slice(1), before[0]])
    assert.equal(await page.locator('.quick-bar').count(), 0)
  })

  await t.test('手机端长按信息栏目触发左侧黄框与右侧文字变色联动且松手不误改勾选，随即轻点另一行正常响应', async t => {
    const page = await open(t, true)
    const touch = await touchInput(page)
    const rowA = page.locator('.field-row[data-field="recipient"]')
    const fieldA = rowA.getByRole('checkbox', { name: /收件人/ })
    const rowB = page.locator('.field-row[data-field="phone"]')
    const fieldB = rowB.getByRole('checkbox', { name: /手机号码/ })
    assert.ok(await fieldA.isChecked())
    assert.ok(await fieldB.isChecked())
    const boxA = await rowA.boundingBox()
    assert.ok(boxA)
    const pointA = { id: 1, x: Math.round(boxA.x + boxA.width / 2), y: Math.round(boxA.y + boxA.height / 2) }
    await touch('touchStart', pointA)
    await page.waitForTimeout(420)
    assert.equal(await page.locator('.mask.is-linked').count(), 1)
    assert.equal(await rowA.evaluate(el => el.classList.contains('is-linked')), true)
    const maskOutline = await page.locator('.mask.is-linked').evaluate(el => getComputedStyle(el).outlineColor)
    const textColor = await rowA.locator('.field-copy').evaluate(el => getComputedStyle(el).color)
    assert.equal(maskOutline, 'rgb(245, 180, 0)')
    assert.equal(textColor, 'rgb(184, 122, 0)')
    await touch('touchEnd')
    await page.waitForTimeout(30)
    assert.equal(await page.locator('.mask.is-linked').count(), 0)
    assert.equal(await rowA.evaluate(el => el.classList.contains('is-linked')), false)
    assert.ok(await fieldA.isChecked(), '长按 A 松手后不能误取消勾选 A')

    // 紧接着（远小于 450ms 窗口）轻点另一行 B，即使浏览器未对 A 派发合成点击，B 也必须立即响应一次
    await fieldB.tap()
    assert.equal(await fieldB.isChecked(), false, '长按 A 后随即轻点 B 必须正常响应')
    assert.ok(await fieldA.isChecked())

    // 再次短按 A 本身也依然可以正常切换
    await fieldA.tap()
    assert.equal(await fieldA.isChecked(), false)
  })

  await t.test('切换用途后恢复原遮挡可直接重新选图，有实际改动时仍保护编辑', async t => {
    const page = await open(t)
    const reset = page.getByRole('button', { name: '重新选图', exact: true })
    await page.getByRole('radio', { name: '推荐朋友' }).check()
    assert.equal(await page.locator('.mask').count(), 5)
    await page.getByRole('radio', { name: '公开晒单' }).check()
    assert.equal(await page.locator('.mask').count(), 6)
    await reset.click()
    await page.getByRole('button', { name: '使用示例订单', exact: true }).click()
    await page.locator('[data-purpose-option="public_post"]').click()
    await page.getByRole('radio', { name: '联系客服' }).check()
    assert.equal(await page.locator('.mask').count(), 3)
    await reset.click()
    await page.getByRole('button', { name: '继续编辑' }).click()
    assert.equal(await page.locator('.mask').count(), 3)
  })

  await t.test('按用途自动勾选，手动重选的字段不会随自动勾选一起清除', async t => {
    const page = await open(t)
    const order = page.getByRole('checkbox', { name: /订单编号/ })
    assert.equal(await page.locator('.apply, .purpose-advice').count(), 0)
    assert.equal(await page.locator('.mask').count(), 6)
    await page.getByRole('radio', { name: '联系客服' }).check()
    assert.equal(await order.isChecked(), false)
    assert.equal(await page.locator('.mask').count(), 3)
    await page.getByRole('radio', { name: '公开晒单' }).check()
    await order.click()
    assert.equal(await order.isChecked(), false)
    await order.click()
    await page.getByRole('radio', { name: '自己选择' }).check()
    assert.equal(await page.locator('.mask').count(), 1)
    assert.ok(await order.isChecked())
    await checkMaskedPreview(page, 316, 774, 312, 60)
  })

  await t.test('联系客服取消勾选订单号后改为公开晒单，旧许可不能撤销恢复，预览完整遮黑', async t => {
    const page = await open(t)
    const order = page.getByRole('checkbox', { name: /订单编号/ })
    await page.getByRole('radio', { name: '联系客服' }).check()
    await order.click()
    await order.click()
    assert.equal(await order.isChecked(), false)
    await page.getByRole('radio', { name: '公开晒单' }).check()
    assert.ok(await page.getByRole('button', { name: '撤销' }).isDisabled())
    await page.keyboard.press('Control+z')
    assert.ok(await order.isChecked())
    await checkMaskedPreview(page, 316, 774, 312, 60)
  })

  await t.test('用途切换时即使当前只有隐藏选项，也不能重做旧的公开许可', async t => {
    const page = await open(t)
    const phone = page.getByRole('checkbox', { name: /手机号码/ })
    const redo = page.getByRole('button', { name: '重做' })
    await phone.click()
    await page.keyboard.press('Control+z')
    assert.ok(await phone.isChecked())
    assert.ok(await redo.isEnabled())
    await page.getByRole('radio', { name: '推荐朋友' }).check()
    assert.ok(await redo.isDisabled())
    await page.keyboard.press('Control+Shift+z')
    assert.ok(await phone.isChecked())
  })

  await t.test('手机浏览默认不画框，首屏可触达字段与预览，按住原图后恢复', async t => {
    const page = await open(t, true)
    assert.equal(await page.locator('.pan-tool').getAttribute('aria-pressed'), 'true')
    const footer = await page.locator('.panel-end').boundingBox()
    const last = await page.getByRole('checkbox', { name: /订单编号/ }).boundingBox()
    assert.ok(last.y + last.height <= footer.y && footer.y + footer.height <= 667)
    await page.getByRole('button', { name: '选中遮挡框 收件人', exact: true }).tap()
    assert.equal(await page.locator('.mask').count(), 6)
    await page.locator('.compare').focus()
    await page.keyboard.down('Space')
    assert.equal(await page.locator('.mask').count(), 0)
    await page.keyboard.up('Space')
    assert.equal(await page.locator('.mask').count(), 6)
  })

  await t.test('自己选择清除自动勾选，手动遮挡后预览仍可定位未遮挡的个人信息', async t => {
    const page = await open(t)
    await page.getByRole('radio', { name: '自己选择' }).check()
    assert.equal(await page.locator('.mask').count(), 0)
    assert.equal(await page.locator('.guide').count(), 0)
    await page.getByRole('checkbox', { name: /手机号码/ }).click()
    await page.getByRole('checkbox', { name: /收货地址/ }).click()
    await page.getByRole('button', { name: '预览处理结果' }).click()
    const note = page.locator('#preview-guidance')
    assert.match(await note.innerText(), /收件人、订单编号、单价、下单时间仍可见/)
    await note.getByRole('button', { name: '收件人' }).click()
    assert.equal(await page.locator('.mask').count(), 2)
    assert.ok(await page.getByRole('checkbox', { name: /收件人/ }).evaluate(el => el === document.activeElement))
  })

  await t.test('推荐朋友仅查看信息卡不改变原图，卡片内改为公开晒单后按新用途保护', async t => {
    const page = await open(t, false, 'recommend')
    const button = name => page.getByRole('button', { name, exact: true })
    const checked = () => page.locator('.field-row.is-checked').evaluateAll(rows => rows.map(row => row.dataset.field))
    const masks = () => page.locator('.picture .mask').evaluateAll(items => items.map(item =>
      [item.dataset.areaId, item.getAttribute('style')]))
    const before = await masks()
    assert.equal(before.length, 5)
    await button('信息卡').click()
    await button('进入信息卡').click()
    assert.deepEqual(await page.locator('.card-row-value').allTextContents(), ['¥649.00', 'H7 无线降噪耳机'])
    await button('原图遮挡').click()
    assert.deepEqual(await masks(), before)
    assert.deepEqual(await checked(), ['recipient', 'phone', 'address', 'order_id', 'date'])

    // 手动保留的编号不在卡片推荐中，也不能据此推断用户想隐藏原图编号。
    const order = page.getByRole('checkbox', { name: /订单编号/ })
    await order.click()
    await button('信息卡').click()
    await button('进入信息卡').click()
    assert.equal(await page.getByRole('checkbox', { name: '展示订单编号' }).isChecked(), false)
    await button('原图遮挡').click()
    assert.equal(await order.isChecked(), false)
    assert.equal(await page.locator('.guide').count(), 0)

    await button('信息卡').click()
    await button('进入信息卡').click()
    await page.getByRole('radio', { name: '公开晒单' }).check()
    await button('原图遮挡').click()
    assert.deepEqual(await checked(), ['recipient', 'phone', 'address', 'order_id', 'price', 'date'])
    assert.ok(await button('撤销').isDisabled())
    assert.ok(await button('重做').isDisabled())
    await checkMaskedPreview(page, 306, 312, 228, 76)
  })

  await t.test('自己选择仅画一个框，取消切换保留历史，往返后只保留已调整的手动框', async t => {
    const page = await open(t)
    const button = name => page.getByRole('button', { name, exact: true })
    await page.getByRole('radio', { name: '自己选择' }).check()
    const box = await page.locator('.picture:not(.unmeasured)').boundingBox()
    await page.mouse.move(box.x + box.width * .74, box.y + box.height * .18)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * .92, box.y + box.height * .29, { steps: 4 })
    await page.mouse.up()
    const manual = page.locator('[data-area-id="manual-1"]')
    const initial = await manual.getAttribute('style')
    await manual.click()
    await manual.press('ArrowRight')
    await manual.press('Shift+ArrowDown')
    const adjusted = await manual.getAttribute('style')
    assert.notEqual(adjusted, initial)
    await button('信息卡').click()
    await button('继续编辑').click()
    assert.equal(await manual.getAttribute('style'), adjusted)
    assert.ok(await button('撤销').isEnabled())
    await button('信息卡').click()
    assert.match(await page.locator('#mode-description').innerText(), /预计展示 0 项/)
    await button('进入信息卡').click()
    assert.equal(await page.locator('.card-fields input:checked').count(), 0)
    await button('原图遮挡').click()
    assert.equal(await page.locator('.picture .mask').count(), 1)
    assert.equal(await manual.getAttribute('style'), adjusted)
    assert.equal(await page.locator('.field-row.is-checked').count(), 0)
    assert.ok(await button('撤销').isDisabled())
  })

  await t.test('返回原图重算保护时区分推荐与手选上限，解除限制可撤销和重做', async t => {
    const page = await open(t)
    const button = name => page.getByRole('button', { name, exact: true })
    const choose = name => page.getByRole('radio', { name }).check()
    const checked = id => page.locator(`[data-field="${id}"] [role=checkbox]`).isChecked()
    async function enter() {
      await button('信息卡').click()
      await button('进入信息卡').click()
    }
    async function back() {
      await button('原图遮挡').click()
      await button('确认返回').click()
    }
    await enter()
    await button('原图遮挡').click()
    await choose('推荐朋友')
    assert.equal(await checked('price'), false)
    await choose('联系客服')
    assert.equal(await checked('order_id'), false)

    await choose('公开晒单')
    await enter()
    await button('编辑单价').click()
    await button('精细区间').click()
    await button('编辑订单编号').click()
    await button('编号后四位').click()
    await button('编辑单价').click()
    await button('完整显示').click()
    await button('撤销').click()
    await back()
    for (const purpose of ['推荐朋友', '自己选择', '联系客服']) {
      await choose(purpose)
      assert.equal(await checked('price'), true)
      assert.equal(await checked('order_id'), true)
    }
    await enter()
    const value = id => page.locator(`[data-card-field-id="${id}"] .card-row-value`).innerText()
    assert.equal(await value('price'), '约 600–700 元')
    assert.equal(await value('order_id'), '****1036')
    await button('编辑单价').click()
    await button('完整显示').click()
    await button('撤销').click()
    await button('重做').click()
    await back()
    await choose('推荐朋友')
    await choose('联系客服')
    assert.equal(await checked('price'), false)
    assert.equal(await checked('order_id'), true)
  })

  await t.test('手选精细区间跨用途保留，全文只在当前用途生效，显式重选推荐档位可撤销', async t => {
    const page = await open(t)
    const button = name => page.getByRole('button', { name, exact: true })
    const choose = name => page.getByRole('radio', { name }).check()
    const price = () => page.locator('[data-card-field-id="price"] .card-row-value').innerText()
    await button('信息卡').click()
    const prompt = page.getByRole('dialog', { name: '切换到信息卡？' })
    assert.equal(await prompt.getByRole('checkbox').count(), 0)
    assert.match(await prompt.innerText(), /预计展示 2 项/)
    await button('进入信息卡').click()
    await button('编辑单价').click()
    await button('宽泛区间').click()
    assert.ok(await button('撤销').isEnabled())
    await choose('推荐朋友')
    assert.equal(await price(), '约 500–1000 元')
    await choose('公开晒单')
    await button('编辑单价').click()
    await button('精细区间').click()
    await choose('推荐朋友')
    assert.equal(await price(), '约 600–700 元')
    await choose('公开晒单')
    assert.equal(await price(), '约 600–700 元')
    await button('编辑单价').click()
    await button('完整显示').click()
    assert.equal(await price(), '¥649.00')
    await choose('自己选择')
    await choose('公开晒单')
    assert.equal(await price(), '约 500–1000 元')
  })

  await t.test('订单号末四位在更严格的用途暂停展示，解除限制支持撤销与重做', async t => {
    const page = await open(t)
    const button = name => page.getByRole('button', { name, exact: true })
    const choose = name => page.getByRole('radio', { name }).check()
    const order = page.locator('[data-card-field-id="order_id"] .card-row-value')
    await button('信息卡').click()
    await button('进入信息卡').click()
    await button('编辑订单编号').click()
    await button('编号后四位').click()
    await choose('推荐朋友')
    assert.equal(await order.count(), 0)
    await choose('联系客服')
    assert.equal(await order.innerText(), '****1036')
    await button('编辑订单编号').click()
    await button('完整显示').click()
    await button('撤销').click()
    assert.equal(await order.innerText(), '****1036')
    await button('重做').click()
    assert.equal(await order.innerText(), 'JE202612081036')
    await button('撤销').click()
    await choose('公开晒单')
    await choose('联系客服')
    assert.equal(await order.innerText(), '****1036')
    await button('编辑订单编号').click()
    await button('完整显示').click()
    await choose('公开晒单')
    assert.equal(await order.count(), 0)
    await choose('联系客服')
    assert.equal(await order.innerText(), 'JE202612081036')
  })

  await t.test('信息卡按用途预选，手动改选可撤销，切换用途清除旧许可并刷新成图', async t => {
    const page = await open(t)
    const button = name => page.getByRole('button', { name, exact: true })
    const choose = name => page.getByRole('radio', { name }).check()
    const checked = () => page.locator('.card-fields input:checked').evaluateAll(items =>
      items.map(item => item.closest('li').dataset.cardFieldId))
    const values = () => page.locator('.card-row-value').allTextContents()
    const preview = page.getByAltText('即将交付的处理副本')
    await button('信息卡').click()
    await button('进入信息卡').click()
    assert.deepEqual(await checked(), ['price', 'product'])
    assert.deepEqual(await values(), ['约 500–1000 元', 'H7 无线降噪耳机'])
    await preview.waitFor()
    const previous = await preview.getAttribute('src')
    await choose('推荐朋友')
    assert.deepEqual(await values(), ['¥649.00', 'H7 无线降噪耳机'])
    await preview.waitFor()
    assert.notEqual(await preview.getAttribute('src'), previous)
    await page.getByRole('checkbox', { name: '展示单价' }).uncheck()
    assert.deepEqual(await checked(), ['product'])
    await button('撤销').click()
    assert.deepEqual(await checked(), ['price', 'product'])
    await choose('联系客服')
    assert.deepEqual(await checked(), ['order_id', 'price', 'date', 'product'])
    assert.deepEqual(await values(), ['JE202612081036', '¥649.00', '2026-12-08 10:36:24', 'H7 无线降噪耳机'])
    assert.ok(await button('重做').isDisabled())
    await choose('自己选择')
    assert.deepEqual(await checked(), [])
    assert.equal(await preview.count(), 0)
    await page.getByRole('checkbox', { name: '展示手机号码' }).check()
    await choose('公开晒单')
    assert.deepEqual(await checked(), ['price', 'product'])
    assert.ok(await button('撤销').isDisabled())
    await preview.waitFor()
  })

  await t.test('卡片中手动隐藏单价后往返模式和切换用途，主动勾选后才恢复推荐', async t => {
    const page = await open(t, false, 'recommend')
    const choose = name => page.getByRole('radio', { name }).check()
    const button = name => page.getByRole('button', { name, exact: true })
    const price = page.getByRole('checkbox', { name: '展示单价' })
    const originalPrice = page.getByRole('checkbox', { name: /单价/ })
    assert.equal(await originalPrice.isChecked(), false)
    await button('信息卡').click()
    await button('进入信息卡').click()
    await price.uncheck()
    await button('原图遮挡').click()
    await button('确认返回').click()
    assert.ok(await originalPrice.isChecked())
    assert.equal(await page.getByRole('checkbox', { name: /商品名称/ }).isChecked(), false)
    await checkMaskedPreview(page, 306, 312, 228, 76)
    await button('返回修改').click()
    await button('信息卡').click()
    await button('进入信息卡').click()
    assert.deepEqual(await page.locator('.card-row-value').allTextContents(), ['H7 无线降噪耳机'])
    for (const name of ['公开晒单', '推荐朋友', '联系客服', '公开晒单']) {
      await choose(name)
      assert.equal(await price.isChecked(), false)
      assert.equal(await page.locator('[data-card-field-id="price"] .card-row-value').count(), 0)
    }
    await price.check()
    await choose('推荐朋友')
    assert.equal(await price.isChecked(), true)
  })

  await t.test('联系客服模板下有重做记录时切换信息卡需确认，取消切换保留重做', async t => {
    const page = await open(t, false, 'customer_support')
    const button = name => page.getByRole('button', { name, exact: true })
    const order = page.getByRole('checkbox', { name: /订单编号/ })
    assert.equal(await order.isChecked(), false)
    await order.click()
    await button('撤销').click()
    assert.equal(await order.isChecked(), false)
    await button('信息卡').click()
    const prompt = page.getByRole('dialog', { name: '切换到信息卡？' })
    assert.match(await prompt.innerText(), /清空撤销和重做记录/)
    assert.ok(await button('继续编辑').evaluate(el => el === document.activeElement))
    await page.keyboard.press('Escape')
    await prompt.waitFor({ state: 'hidden' })
    await button('重做').click()
    assert.ok(await order.isChecked())
    assert.equal(await page.locator('.mask').count(), 4)
    await button('信息卡').click()
    await button('进入信息卡').click()
    assert.ok(await button('撤销').isDisabled())
    assert.ok(!await page.getByRole('checkbox', { name: '展示订单编号' }).isChecked())
    assert.ok(await page.getByRole('checkbox', { name: '展示下单时间' }).isChecked())
    await button('原图遮挡').click()
    assert.equal(await page.locator('.mask').count(), 4)
    assert.ok(await order.isChecked())
    assert.equal(await page.getByRole('checkbox', { name: /下单时间/ }).isChecked(), false)
    await page.getByRole('radio', { name: '自己选择' }).check()
    assert.ok(await order.isChecked())
    assert.equal(await page.locator('.mask').count(), 1)
  })

  await t.test('手机修正后需重新授权，调整卡片顺序可撤销，切回原图后清空历史', async t => {
    const page = await open(t, true)
    const button = name => page.getByRole('button', { name, exact: true })
    await button('编辑字段').tap()
    await page.getByLabel('选择字段').selectOption('phone')
    const original = page.getByRole('dialog', { name: '设置遮挡' })
    assert.equal(await original.getByRole('textbox').count(), 0)
    await original.getByRole('button', { name: '保留', exact: true }).tap()
    assert.ok(!await page.getByRole('checkbox', { name: /手机号码/ }).isChecked())
    await button('信息卡').tap()
    assert.match(await page.locator('#mode-description').innerText(), /预计展示 2 项/)
    await button('继续编辑').tap()
    assert.ok(await button('撤销').isEnabled())
    await button('信息卡').tap()
    await button('进入信息卡').tap()
    assert.equal(await page.locator('.card-row-value').count(), 2)
    await page.getByRole('combobox', { name: '分享用途' }).selectOption('custom')
    assert.equal(await page.locator('.card-row-value').count(), 0)
    assert.equal(await button('预览处理结果').count(), 0)
    await button('编辑手机号码').tap()
    await page.getByLabel('修正识别内容').fill('139 0000 1234')
    await button('保存修正').tap()
    assert.ok(!await page.getByRole('checkbox', { name: '展示手机号码' }).isChecked())
    assert.equal(await page.locator('.card-row-value').count(), 0)
    await button('编辑手机号码').tap()
    await button('仅留后四位').tap()
    assert.equal(await page.locator('.card-row-value').innerText(), '*******1234')
    assert.equal(await button('预览处理结果').count(), 0)
    await page.getByAltText('即将交付的处理副本').waitFor()
    await button('确认并下载').waitFor()
    const note = await page.locator('#preview-guidance').innerText()
    assert.match(note, /人工修正/)
    assert.doesNotMatch(note, /商品名|地址/)
    await page.locator('[data-card-field-id="phone"] .card-row-body').dragTo(
      page.locator('[data-card-field-id="recipient"] .card-row-body'))
    const first = page.locator('[data-card-field-id]').first()
    assert.equal(await first.getAttribute('data-card-field-id'), 'phone')
    await button('撤销').tap()
    assert.equal(await first.getAttribute('data-card-field-id'), 'recipient')
    await button('原图遮挡').tap()
    await button('继续编辑').tap()
    assert.equal(await page.locator('.card-row-value').innerText(), '*******1234')
    assert.ok(await button('重做').isEnabled())
    await button('原图遮挡').tap()
    await button('确认返回').tap()
    assert.equal(await page.locator('.mask').count(), 1)
    assert.ok(await page.getByRole('checkbox', { name: /手机号码/ }).isChecked())
    assert.ok(await button('撤销').isDisabled())
    assert.ok(await button('重做').isDisabled())
    await button('编辑字段').tap()
    await page.getByLabel('选择字段').selectOption('phone')
    assert.equal(await original.locator('form').count(), 0)
    await button('关闭编辑').tap()
    await button('信息卡').tap()
    assert.match(await page.locator('#mode-description').innerText(), /预计展示 1 项/)
    await button('进入信息卡').tap()
    assert.equal(await page.locator('.card-row-value').innerText(), '*******1234')
    await button('编辑手机号码').tap()
    assert.equal(await page.getByLabel('修正识别内容').inputValue(), '139 0000 1234')
  })

  await t.test('画框后立即预览，局部 OCR 返回新字段时自动关闭旧预览并引导重新预览', async t => {
    const page = await open(t)
    page.setDefaultTimeout(20000)

    // 在示例订单底部「下单时间」行拖画一个手动遮挡框，立即触发预览（早于 250ms 防抖 + OCR 完成）
    const pic = await page.locator('.picture').boundingBox()
    assert.ok(pic)
    await page.mouse.move(pic.x + pic.width * 0.08, pic.y + pic.height * 0.87)
    await page.mouse.down()
    await page.mouse.move(pic.x + pic.width * 0.62, pic.y + pic.height * 0.94, { steps: 3 })
    await page.mouse.up()

    await page.getByRole('button', { name: '预览处理结果' }).click()
    const copy = page.getByAltText('即将交付的处理副本')
    await copy.waitFor()

    // 局部 OCR 返回新字段后，旧预览弹窗必须自动关闭并显示重新预览提示
    await page.getByText('遮挡区识别结果已更新，请核对后重新预览。').waitFor()
    assert.equal(await copy.count(), 0)

    // 重新预览后，可正常发起下载
    await page.getByRole('button', { name: '预览处理结果' }).click()
    await copy.waitFor()
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: '确认并下载' }).click()
    const file = await downloadPromise
    assert.equal(file.suggestedFilename(), 'JustEnough.png')
  })
})
