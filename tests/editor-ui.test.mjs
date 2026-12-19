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

  async function open(t, mobile = false, embedded = false) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 375, height: 667 } : { width: 1280, height: 720 },
      hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce',
    })
    t.after(() => page.close())
    page.setDefaultTimeout(6000)
    await page.goto(new URL(embedded ? '/demo/after-sales' : '/', server.resolvedUrls.local[0]).href)
    if (embedded) await page.getByRole('button', { name: '使用示例订单', exact: true }).click()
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

  await t.test('框选默认实心遮挡并支持切换中空线框，预览始终遮黑且自适应大小有效', async t => {
    const page = await open(t)
    const mask = page.locator('.picture .mask').first()
    const readMark = () => mask.evaluate(el => {
      const style = getComputedStyle(el)
      return [style.backgroundColor, style.outlineStyle, style.outlineColor]
    })
    const solidBtn = page.getByRole('button', { name: '遮挡', exact: true })
    const outlineBtn = page.getByRole('button', { name: '中空线框', exact: true })
    assert.equal(await solidBtn.getAttribute('aria-pressed'), 'true')
    assert.equal(await outlineBtn.getAttribute('aria-pressed'), 'false')
    const solidMark = await readMark()
    assert.deepEqual(solidMark, ['rgb(17, 17, 17)', 'solid', 'rgb(17, 17, 17)'])
    assert.equal(await page.locator('.guide').count(), 0)

    // 切换为中空线框后显示透明绿线框，再切回遮挡恢复实心遮挡。
    await outlineBtn.click()
    assert.equal(await outlineBtn.getAttribute('aria-pressed'), 'true')
    const outlineMark = await readMark()
    assert.deepEqual(outlineMark, ['rgba(0, 0, 0, 0)', 'solid', 'rgb(22, 133, 84)'])
    await solidBtn.click()
    assert.deepEqual(await readMark(), solidMark)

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
    // 键盘新建框会自动选中：实心遮挡底色为深黑，外圈为高对比绿色选中描边。
    assert.deepEqual(await readMark(), ['rgb(17, 17, 17)', 'solid', 'rgb(22, 133, 84)'])
    await outlineBtn.click()
    assert.deepEqual(await readMark(), outlineMark)
    assert.equal(await page.locator('.guide').count(), 0)
    assert.match(await page.locator('.summary').innerText(), /将遮挡\s*1\s*处/)

    // 即使编辑时切为中空线框，预览文件指定区域仍严格为不透明纯黑，返回编辑保持中空线框。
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

  for (const embedded of [false, true]) {
    const entry = embedded ? '售后弹窗' : '独立页'
    await t.test(entry + '切换焦点后只操作当前框，聚焦收件人时不误删手机号', async t => {
      const page = await open(t, false, embedded)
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
      const page = await open(t, true, embedded)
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
      if (!embedded) {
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
      assert.equal(await page.locator('.picture .mask').count(), embedded ? 3 : 6)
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

  await t.test('自动勾选遮挡，单击遮挡框只选中，取消和撤销会同步回字段', async t => {
    const page = await open(t)
    const field = page.getByRole('checkbox', { name: /收件人/ })
    await field.hover()
    assert.equal(await page.locator('.mask.is-linked').count(), 1)
    assert.ok(await field.isChecked())
    await page.getByRole('button', { name: '选中遮挡框 收件人' }).click()
    assert.equal(await page.locator('.mask').count(), 6)
    await page.getByRole('button', { name: '取消遮挡', exact: true }).click()
    assert.equal(await field.isChecked(), false)
    await page.keyboard.press('Control+z')
    assert.ok(await field.isChecked())
  })

  await t.test('只换用途且遮挡相同时直接离开，有实际改动时仍保护编辑', async t => {
    const page = await open(t)
    const service = page.getByRole('link', { name: '模拟售后' })
    await page.getByRole('radio', { name: '推荐朋友' }).check()
    assert.equal(await page.locator('.mask').count(), 5)
    await page.getByRole('radio', { name: '公开晒单' }).check()
    assert.equal(await page.locator('.mask').count(), 6)
    await service.click()
    await page.getByRole('textbox', { name: /问题描述/ }).waitFor()
    await page.getByRole('link', { name: '截图处理' }).click()
    await page.getByRole('radio', { name: '联系客服' }).check()
    assert.equal(await page.locator('.mask').count(), 3)
    await service.click()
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

  await t.test('信息卡按用途预选，手动改选可撤销，切换用途清除旧许可并刷新成图', async t => {
    const page = await open(t)
    const button = name => page.getByRole('button', { name, exact: true })
    const choose = name => page.getByRole('radio', { name }).check()
    const checked = () => page.locator('.card-fields input:checked').evaluateAll(items =>
      items.map(item => item.closest('li').dataset.cardFieldId))
    const price = page.locator('[data-card-field-id="price"] .card-row-value')
    const preview = page.getByAltText('即将交付的处理副本')
    await button('信息卡').click()
    assert.deepEqual(await checked(), ['price', 'product'])
    assert.equal(await price.innerText(), '约 500–1000 元')
    await preview.waitFor()
    const previous = await preview.getAttribute('src')
    await choose('推荐朋友')
    assert.equal(await price.innerText(), '¥649.00')
    await preview.waitFor()
    assert.notEqual(await preview.getAttribute('src'), previous)
    await page.getByRole('checkbox', { name: '展示单价' }).uncheck()
    assert.deepEqual(await checked(), ['product'])
    await button('撤销').click()
    assert.deepEqual(await checked(), ['price', 'product'])
    await choose('联系客服')
    assert.deepEqual(await checked(), ['order_id', 'price', 'date', 'product'])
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

  await t.test('卡片中手动隐藏的单价不会因连续切换用途重新展示，主动勾选后恢复推荐', async t => {
    const page = await open(t)
    const choose = name => page.getByRole('radio', { name }).check()
    const price = page.getByRole('checkbox', { name: '展示单价' })
    await page.getByRole('button', { name: '信息卡', exact: true }).click()
    await price.uncheck()
    for (const name of ['推荐朋友', '联系客服', '公开晒单']) {
      await choose(name)
      assert.equal(await price.isChecked(), false)
      assert.equal(await page.locator('[data-card-field-id="price"] .card-row-value').count(), 0)
    }
    await price.check()
    await choose('推荐朋友')
    assert.equal(await price.isChecked(), true)
  })

  await t.test('售后入口有重做记录时切换信息卡需确认，取消切换保留重做', async t => {
    const page = await open(t, false, true)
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
    assert.equal(await page.locator('.mask').count(), 7)
    await button('发给客服 · 更改').click()
    await page.getByRole('radio', { name: '自己选择' }).check()
    assert.ok(await order.isChecked())
    assert.equal(await page.locator('.mask').count(), 1)
    assert.equal(await page.getByAltText('已确认的副本').count(), 0)
  })

  await t.test('手机修正后需重新授权，调整卡片顺序可撤销，切回原图后清空历史', async t => {
    const page = await open(t, true)
    const button = name => page.getByRole('button', { name, exact: true })
    await button('编辑字段').tap()
    await page.getByLabel('选择字段').selectOption('phone')
    await page.getByLabel('识别内容').fill('139 0000 1234')
    await button('保存修正').tap()
    await page.getByRole('checkbox', { name: /手机号码/ }).tap()
    await button('信息卡').tap()
    assert.match(await page.locator('#mode-description').innerText(), /按当前用途勾选/)
    await button('继续编辑').tap()
    assert.ok(await button('撤销').isEnabled())
    await button('信息卡').tap()
    await button('进入信息卡').tap()
    assert.equal(await page.locator('.card-row-value').count(), 2)
    await page.getByRole('combobox', { name: '分享用途' }).selectOption('custom')
    assert.equal(await page.locator('.card-row-value').count(), 0)
    assert.equal(await button('预览处理结果').count(), 0)
    await button('编辑手机号码').tap()
    await button('仅留后四位').tap()
    assert.equal(await page.locator('.card-row-value').innerText(), '*******1234')
    assert.equal(await button('预览处理结果').count(), 0)
    await page.getByAltText('即将交付的处理副本').waitFor()
    await button('确认并下载').waitFor()
    const note = await page.locator('#preview-guidance').innerText()
    assert.match(note, /人工修正/)
    assert.doesNotMatch(note, /商品名|地址/)
    await button('上移手机号码').tap()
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
    assert.equal(await page.locator('.mask').count(), 7)
    assert.ok(await button('撤销').isDisabled())
    assert.ok(await button('重做').isDisabled())
  })

  for (const embedded of [false, true]) {
    const entry = embedded ? '售后确认' : '独立下载'
    await t.test(entry + '：画框后立即预览，局部 OCR 返回新字段时自动关闭旧预览并引导重新预览', async t => {
      const page = await open(t, false, embedded)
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

      // 重新预览后，可正常发起下载或确认加入售后附件
      await page.getByRole('button', { name: '预览处理结果' }).click()
      await copy.waitFor()
      if (embedded) {
        await page.getByRole('button', { name: '确认并添加凭证' }).click()
        await page.getByText('JustEnough.png').waitFor()
      } else {
        const downloadPromise = page.waitForEvent('download')
        await page.getByRole('button', { name: '确认并下载' }).click()
        const file = await downloadPromise
        assert.equal(file.suggestedFilename(), 'JustEnough.png')
      }
    })
  }
})
