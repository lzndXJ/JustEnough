import assert from 'node:assert/strict'
import test from 'node:test'
import { createSession } from '../src/app/index.ts'
import { extractFields, extractRegionFields } from '../src/ocr/index.ts'
import { applyCardPurpose, basicRules, changeMode, correctField, reviewCardFields, setFieldVisibility } from '../src/rules/index.ts'
import { services, source } from './fixtures.ts'

function word(text, x0 = 20, y0 = 20, width = 120, confidence = 92) {
  return { text, confidence, bbox: { x0, y0, x1: x0 + width, y1: y0 + 24 } }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

test('遮挡区局部 OCR：识别结构化敏感文字与普通文字并映射回原图坐标，纯图片低置信度噪点不做后续处理', () => {
  const imageSize = { width: 1000, height: 1000 }
  const region = { x: 200, y: 300, width: 300, height: 60 }
  const raster = { width: 332, height: 92 }

  // 1. 命中结构化敏感字段（手机号）
  const phoneFields = extractRegionFields(
    [[word('手机号：13800000268', 24, 24, 220, 95)]],
    raster, region, imageSize, 'manual-1', 16,
  )
  assert.equal(phoneFields.length, 1)
  assert.equal(phoneFields[0].kind, 'phone')
  assert.equal(phoneFields[0].value, '13800000268')
  assert.equal(phoneFields[0].sourceMaskId, 'manual-1')
  assert.ok(phoneFields[0].occurrences[0].rect)
  assert.ok(phoneFields[0].occurrences[0].rect.x >= region.x)
  assert.ok(phoneFields[0].occurrences[0].rect.y >= region.y)

  // 2. 清晰普通文字回退为 other 类型用于建立信息卡
  const noteFields = extractRegionFields(
    [[word('请放置于丰巢快递柜', 24, 24, 200, 88)]],
    raster, region, imageSize, 'manual-2', 16,
  )
  assert.equal(noteFields.length, 1)
  assert.equal(noteFields[0].kind, 'other')
  assert.equal(noteFields[0].value, '请放置于丰巢快递柜')
  assert.equal(noteFields[0].sourceMaskId, 'manual-2')
  assert.deepEqual(noteFields[0].occurrences[0].rect, region)

  // 3. 图片/图形区域的低置信度误检或空结果：返回空数组，不做后续处理
  assert.deepEqual(extractRegionFields([], raster, region, imageSize, 'manual-3', 16), [])
  assert.deepEqual(extractRegionFields(
    [[word('l', 24, 24, 12, 52), word('~.', 40, 24, 15, 70)]],
    raster, region, imageSize, 'manual-4', 16,
  ), [])
  assert.deepEqual(extractRegionFields(
    [[word('噪点文字', 24, 24, 80, 32)]],
    raster, region, imageSize, 'manual-5', 16,
  ), [])
})

test('会话遮挡区联动：文字遮挡框自动建立信息卡字段且自身来源框不触发冲突，其他重叠框仍拦截，删框同步清理', async () => {
  const rendered = []
  let asyncUpdates = 0
  const session = createSession(source, 'public_post', {
    rules: basicRules,
    async renderAndVerify(input) {
      rendered.push(input)
      return new File(['ok'], 'card.png', { type: 'image/png' })
    },
    regionRecognizer: {
      async recognizeRegion(_image, rect, maskId) {
        if (rect.y >= 400) return []
        return [{
          id: `mask-ocr-${maskId}-1`,
          kind: 'phone',
          value: '13900001234',
          sourceMaskId: maskId,
          occurrences: [{ id: `mask-ocr-${maskId}-1-1`, rect }],
        }]
      },
    },
    onAsyncUpdate() {
      asyncUpdates++
    },
  })

  // 新增文字遮挡框 + 纯图片遮挡框
  const textMask = { id: 'manual-1', x: 100, y: 100, width: 220, height: 48 }
  const imageMask = { id: 'manual-2', x: 100, y: 450, width: 180, height: 180 }
  session.update({ ...session.editorProps().edits, masks: [textMask, imageMask] })
  await flush()

  const propsAfterOcr = session.editorProps()
  assert.ok(asyncUpdates >= 2)
  assert.equal(propsAfterOcr.fields.length, 1)
  assert.equal(propsAfterOcr.fields[0].value, '13900001234')
  assert.equal(propsAfterOcr.fields[0].sourceMaskId, 'manual-1')
  assert.equal(propsAfterOcr.maskOcr?.extracted, 1)
  assert.equal(propsAfterOcr.maskOcr?.ignoredImages, 1)
  // 原图模式下不应对已遮挡的局部提取字段重复生成遮挡建议
  assert.equal(propsAfterOcr.suggestions.length, 0)

  // 切换至信息卡模式并授权「仅留后四位」，自身来源框不应触发 MANUAL_MASK 冲突
  session.update(changeMode(session.editorProps(), 'card'))
  session.update(setFieldVisibility(session.editorProps(), propsAfterOcr.fields[0].id, 'last_four'))
  await session.preview()
  assert.deepEqual(rendered.at(-1), {
    mode: 'card',
    rows: [{ label: '手机号', text: '*******1234', corrected: false }],
  })

  // 如果用户再额外画另一个重叠遮挡框覆盖该区域，仍须按安全规则拦截
  const extraOverlap = { id: 'manual-3', x: 110, y: 105, width: 100, height: 40 }
  session.update({ ...session.editorProps().edits, masks: [textMask, imageMask, extraOverlap] })
  await flush()
  await assert.rejects(session.preview(), /REVIEW_FIELD/)

  // 删除原文字遮挡框后，对应提取字段及其 choices 一并清理
  session.update({ ...session.editorProps().edits, masks: [imageMask] })
  await flush()
  const afterDelete = session.editorProps()
  assert.equal(afterDelete.fields.length, 0)
  assert.equal(afterDelete.edits.choices.length, 0)
  assert.equal(afterDelete.maskOcr?.extracted, 0)
})

test('回归 P1-1：局部地址保留低置信度词框证据，未核对前不得直接展示全文，并透传 labels 与 positionOnly', () => {
  const imageSize = { width: 1000, height: 1000 }
  const region = { x: 100, y: 200, width: 320, height: 50 }
  const raster = { width: 352, height: 82 }

  // 逐字词框「测试市示例路88号」，第一个「8」置信度为 5，其余为 95
  const chars = [
    ['测', 95], ['试', 95], ['市', 95], ['示', 95], ['例', 95], ['路', 95],
    ['8', 5], ['8', 95], ['号', 95],
  ]
  const line = chars.map(([ch, conf], i) => word(ch, 24 + i * 24, 24, 22, conf))
  const [addr] = extractRegionFields([line], raster, region, imageSize, 'manual-addr', 16)
  assert.ok(addr)
  assert.equal(addr.kind, 'address')
  assert.equal(addr.value, '测试市示例路88号')
  assert.equal(addr.needsTextReview, true)
  assert.ok(addr.occurrences[0].rect)

  // 未经核对直接授权全文须被拦截
  const ctx = {
    purpose: 'public_post',
    fields: [addr],
    edits: {
      mode: 'card',
      masks: [{ id: 'manual-addr', ...region }],
      choices: [{ fieldId: addr.id, visibility: 'full' }],
      cardOrder: [],
      rejectedSuggestionIds: [],
    },
  }
  assert.throws(() => basicRules.resolve(ctx), /REVIEW_FIELD/)

  // 明确核对后才允许展示全文
  const reviewed = correctField(ctx, addr.id, '测试市示例路88号')
  const authorized = setFieldVisibility({ ...ctx, edits: reviewed }, addr.id, 'full')
  const resolved = basicRules.resolve({ ...ctx, edits: authorized })
  assert.equal(resolved.mode, 'card')
  assert.equal(resolved.rows[0].text, '测试市示例路88号')

  // 同时验证透传标准 labels 属性（如实付金额）
  const [priceField] = extractRegionFields(
    [[word('实付', 24, 24, 50, 95), word('¥649.00', 80, 24, 90, 95)]],
    raster, region, imageSize, 'manual-price', 16,
  )
  assert.equal(priceField.kind, 'price')
  assert.deepEqual(priceField.labels, ['实付'])
})

test('回归 P1-2：整图与局部命中同一手机号时关联来源框且不误报为图片，覆盖两种返回顺序', async () => {
  const phoneRect = { x: 100, y: 120, width: 180, height: 32 }
  const manualMask = { id: 'manual-1', x: 96, y: 116, width: 188, height: 40 }

  for (const order of ['base-first', 'region-first']) {
    let resolveBase
    let resolveRegion
    const basePromise = new Promise(r => { resolveBase = r })
    const regionPromise = new Promise(r => { resolveRegion = r })

    const rendered = []
    const session = createSession(source, 'public_post', {
      rules: basicRules,
      async renderAndVerify(input) {
        rendered.push(input)
        return new File(['ok'], 'card.png', { type: 'image/png' })
      },
      recognizer: { recognize: () => basePromise },
      regionRecognizer: { recognizeRegion: () => regionPromise },
    })

    const recDone = session.recognize()
    session.update({ ...session.editorProps().edits, masks: [manualMask] })

    const basePhone = {
      id: 'phone-base',
      kind: 'phone',
      value: '13800000268',
      occurrences: [{ id: 'p-1', rect: phoneRect }],
    }
    const regionPhone = {
      id: 'mask-ocr-manual-1-1',
      kind: 'phone',
      value: '13800000268',
      sourceMaskId: 'manual-1',
      occurrences: [{ id: 'mp-1', rect: phoneRect, sourceMaskId: 'manual-1' }],
    }

    if (order === 'base-first') {
      resolveBase([basePhone])
      await recDone
      resolveRegion([regionPhone])
      await flush()
    } else {
      resolveRegion([regionPhone])
      await flush()
      resolveBase([basePhone])
      await recDone
    }

    const props = session.editorProps()
    assert.equal(props.fields.length, 1, order + ' 不应重复建卡')
    assert.equal(props.fields[0].id, 'phone-base', order)
    assert.equal(props.fields[0].occurrences[0].sourceMaskId, 'manual-1', order + ' 应关联来源框')
    assert.equal(props.maskOcr?.ignoredImages, 0, order + ' 不得误报为图片')
    assert.equal(props.maskOcr?.matchedExisting, 1, order)

    // 切换信息卡并授权「仅留后四位」，应成功输出且不被自身来源框拦截
    session.update(changeMode(props, 'card'))
    session.update(setFieldVisibility(session.editorProps(), 'phone-base', 'last_four'))
    await session.preview()
    assert.deepEqual(rendered.at(-1), {
      mode: 'card',
      rows: [{ label: '手机号', text: '*******0268', corrected: false }],
    })

    // 再新增其他重叠手动框时仍须严格拦截
    session.update({
      ...session.editorProps().edits,
      masks: [manualMask, { id: 'manual-2', x: 110, y: 120, width: 80, height: 30 }],
    })
    await flush()
    await assert.rejects(session.preview(), /REVIEW_FIELD/, order + ' 其他重叠框必须拦截')
  }
})

test('回归 P2-3 & P2-4：异步失效信号准确区分，且撤销删框后重新识别为空或失败仍可正常预览原图', async () => {
  for (const mode of ['empty', 'reject']) {
    let call = 0
    const events = []
    const session = createSession(source, 'public_post', {
      rules: basicRules,
      async renderAndVerify() {
        return new File(['ok'], 'out.png', { type: 'image/png' })
      },
      regionRecognizer: {
        async recognizeRegion(_image, rect, maskId) {
          call++
          if (call === 1) {
            return [{
              id: `mask-ocr-${maskId}-1`,
              kind: 'phone',
              value: '13800000268',
              sourceMaskId: maskId,
              occurrences: [{ id: `mask-ocr-${maskId}-1-1`, rect, sourceMaskId: maskId }],
            }]
          }
          if (mode === 'reject') throw new Error('OCR_FAILED')
          return []
        },
      },
      onAsyncUpdate(event) {
        events.push(event)
      },
    })

    // 1. 新增手动框并等待首次识别出文字 -> invalidated 应为 true
    const mask = { id: 'manual-1', x: 80, y: 80, width: 180, height: 40 }
    session.update({ ...session.editorProps().edits, masks: [mask] })
    await flush()
    assert.deepEqual(events.at(-1), { invalidated: true })
    assert.equal(session.editorProps().fields.length, 1)

    // 2. 主动选择仅留后四位，生成同时含原图保护和卡片许可的历史快照。
    const id = session.editorProps().fields[0].id
    session.update(changeMode(session.editorProps(), 'card'))
    session.update(setFieldVisibility(session.editorProps(), id, 'last_four'))
    assert.equal(basicRules.resolve(session.editorProps()).rows[0].text, '*******0268')
    session.update(changeMode(session.editorProps(), 'original'))
    const snapshotBeforeDelete = session.editorProps().edits
    assert.ok(snapshotBeforeDelete.choices.some(c => c.fieldId === id && c.visibility === 'hidden'))
    assert.ok(snapshotBeforeDelete.cardLimits.has(id))
    assert.equal(snapshotBeforeDelete.cardDraft.entries.get(id).choice.visibility, 'last_four')

    // 3. 删除手动框
    session.update({ ...snapshotBeforeDelete, masks: [], choices: [] })
    await flush()
    assert.equal(session.editorProps().fields.length, 0)

    // 4. 撤销删框（恢复包含旧 mask-ocr-* choice 的历史快照）
    session.update(snapshotBeforeDelete)
    await flush()

    // 此时第二次识别返回空或失败 -> invalidated 应为 false，旧局部字段选择已清理且原图预览正常
    assert.deepEqual(events.at(-1), { invalidated: false }, mode)
    const afterUndo = session.editorProps()
    assert.deepEqual(afterUndo.edits.masks, [mask], mode + ' 应保留手动遮挡框')
    assert.equal(afterUndo.edits.choices.some(c => c.fieldId.startsWith('mask-ocr-')), false, mode)
    assert.ok(!afterUndo.edits.cardLimits?.has(id))
    assert.ok(!afterUndo.edits.cardDraft?.entries.has(id))
    const preview = await session.preview()
    assert.ok(preview.file.size > 0, mode + ' 应可正常预览原图')
  }
})

const area = { id: 'manual-a', x: 96, y: 116, width: 188, height: 40 }

function regionSession(recognize, words, purpose = 'public_post', renderAndVerify = services.renderAndVerify) {
  return createSession(source, purpose, {
    renderAndVerify,
    rules: basicRules,
    recognizer: {
      recognize,
      async recognizeRegion(_image, rect, id) {
        return extractRegionFields([words(rect)], rect, rect, source, id)
      },
    },
  })
}

async function setMasks(session, masks) {
  session.update({ ...session.editorProps().edits, masks })
  await flush()
}

function enterCard(session) {
  const props = session.editorProps()
  session.update(applyCardPurpose({ ...props, edits: changeMode(props, 'card') }, new Set()))
}

test('只框选金额数字时合并到同位置的价格，撤销局部授权，保留区间展示', async () => {
  for (const localFirst of [true, false]) {
    const prices = extractFields([[word('实付', 20, 120, 40), word('¥', 65, 120, 15), word('1,649.00', 100, 120)]], source)
    const session = regionSession(async () => prices, () => [word('１６４９', 4, 4)])
    if (!localFirst) await session.recognize()
    await setMasks(session, [area])
    if (localFirst) {
      const { fields } = session.editorProps()
      assert.equal(fields[0].kind, 'other')
      session.update(changeMode(session.editorProps(), 'card'))
      session.update(setFieldVisibility(session.editorProps(), fields[0].id, 'full'))
      const old = await session.preview()
      await session.recognize()
      assert.throws(() => session.confirm(old), /STALE_PREVIEW/)
      assert.deepEqual(session.editorProps().edits.choices, [])
    }
    const props = session.editorProps()
    assert.deepEqual(props.fields.map(f => f.kind), ['price'])
    assert.equal(props.maskOcr.matchedExisting, 1)
    const id = prices[0].id
    session.update(changeMode(props, 'card'))
    session.update(setFieldVisibility(session.editorProps(), id, 'hidden'))
    await assert.rejects(session.preview(), /EMPTY_CARD/)
    session.update(setFieldVisibility(session.editorProps(), id, 'price_range'))
    assert.deepEqual(basicRules.resolve(session.editorProps()).rows.map(r => r.text), ['约 1000–5000 元'])
    session.close()
  }
})

function orderPrices(total = '¥649.00') {
  return extractFields([
    [word('实付', 20, 120, 40), word(total, 100, 120)],
    [word('单价', 20, 320, 40), word('¥649.00', 100, 320)],
  ], source)
}

test('局部金额并入整图重复价格时只继承保护，两处原价都遮挡，修正和展示许可不转移', async () => {
  const [price] = orderPrices()
  assert.equal(price.occurrences.length, 2)
  const full = Promise.withResolvers()
  const session = regionSession(() => full.promise, () => [word('¥649.00', 4, 4)], 'recommend')
  const pending = session.recognize()
  await setMasks(session, [area])
  const [local] = session.editorProps().fields
  enterCard(session)
  session.update(correctField(session.editorProps(), local.id, '¥629.00'))
  session.update(setFieldVisibility(session.editorProps(), local.id, 'price_band'))
  const old = await session.preview()
  full.resolve([price])
  await pending
  const merged = session.editorProps()
  assert.deepEqual(merged.fields.map(f => f.id), [price.id])
  assert.ok(merged.edits.choices.every(c => c.visibility === 'hidden' && c.correctedValue === undefined))
  assert.throws(() => session.confirm(old), /STALE_PREVIEW/)
  await assert.rejects(session.preview(), /EMPTY_CARD/)
  session.update(changeMode(merged, 'original'))
  const props = session.editorProps()
  assert.deepEqual(props.edits.masks, [area])
  assert.deepEqual(basicRules.resolve(props).extraMasks, price.occurrences.map(o => o.rect))
  enterCard(session)
  await assert.rejects(session.preview(), /EMPTY_CARD/)
  session.close()
})

test('整图重试合并局部价格时，原图预览保留手动框并遮挡两处原价', async () => {
  const [price] = orderPrices()
  assert.equal(price.occurrences.length, 2)
  let fields = []
  let rendered
  const session = regionSession(async () => fields, () => [word('¥649.00', 4, 4)], 'recommend', input => {
    rendered = input
    return services.renderAndVerify(input)
  })
  await session.recognize()
  await setMasks(session, [area])
  const [local] = session.editorProps().fields
  enterCard(session)
  session.update(setFieldVisibility(session.editorProps(), local.id, 'price_band'))
  const old = await session.preview()
  fields = [price]
  await session.recognize()
  assert.throws(() => session.confirm(old), /STALE_PREVIEW/)
  await assert.rejects(session.preview(), /EMPTY_CARD/)
  session.update(changeMode(session.editorProps(), 'original'))
  await session.preview()
  assert.deepEqual(rendered.masks, [area, ...price.occurrences.map(o => o.rect)])
  enterCard(session)
  await assert.rejects(session.preview(), /EMPTY_CARD/)

  // 即使局部结果已合并，下一批次新增的第三个位置也应受到相同保护。
  const third = { ...price.occurrences[1].rect, y: 516 }
  fields = [{ ...price, id: 'new-price', occurrences: [...price.occurrences, { id: 'third', rect: third }] }]
  await session.recognize()
  session.update(changeMode(session.editorProps(), 'original'))
  assert.ok(basicRules.resolve(session.editorProps()).extraMasks.includes(third))
  await flush() // 旧位置保留为独立框，会触发局部识别并使正在生成的预览失效。
  await session.preview()
  assert.ok(rendered.masks.some(rect => rect.y === third.y))
  session.close()
})

test('局部价格修正并授权全文后重试，只保留匹配的原图遮挡，不转移修正与卡片许可', async () => {
  const [price] = orderPrices()
  let fields = []
  const session = regionSession(async () => fields, () => [word('¥649.00', 4, 4)], 'recommend')
  await session.recognize()
  await setMasks(session, [area])
  const [local] = session.editorProps().fields
  enterCard(session)
  session.update(correctField(session.editorProps(), local.id, '¥629.00'))
  session.update(setFieldVisibility(session.editorProps(), local.id, 'full'))
  await session.preview()
  fields = [price]
  await session.recognize()
  await assert.rejects(session.preview(), /EMPTY_CARD/)
  session.update(changeMode(session.editorProps(), 'original'))
  assert.deepEqual(basicRules.resolve(session.editorProps()).extraMasks, price.occurrences.map(o => o.rect))
  enterCard(session)
  await assert.rejects(session.preview(), /EMPTY_CARD/)
  session.update(setFieldVisibility(session.editorProps(), price.id, 'full'))
  assert.deepEqual(basicRules.resolve(session.editorProps()).rows.map(row => [row.text, row.corrected]), [[price.value, false]])
  session.close()
})

test('整图重试时，同位置异价和异位置同价都不继承局部限制，旧全文与修正均撤回', async () => {
  for (const visibility of ['price_band', 'full']) {
    let fields = []
    const session = regionSession(async () => fields, () => [word('¥649.00', 4, 4)], 'recommend')
    await session.recognize()
    await setMasks(session, [area])
    const [local] = session.editorProps().fields
    enterCard(session)
    session.update(correctField(session.editorProps(), local.id, '¥629.00'))
    session.update(setFieldVisibility(session.editorProps(), local.id, visibility))
    await session.preview()

    // 仅修正值与框内的新实付金额相同，原识别值只与远处的单价相同。
    fields = orderPrices('¥629.00')
    await session.recognize()
    const props = session.editorProps()
    assert.equal(props.maskOcr.matchedExisting, 0)
    assert.ok(fields.every(f => !props.edits.cardLimits?.has(f.id)))
    assert.ok(props.edits.choices.every(c => c.visibility === 'hidden' && c.correctedValue === undefined))
    await assert.rejects(session.preview(), /EMPTY_CARD/)
    session.update(changeMode(props, 'original'))
    assert.ok(basicRules.resolve(session.editorProps()).extraMasks.every(rect => rect.y === area.y))
    session.close()
  }
})

test('整图标价与不含货币符号的普通文字只在同位置去重', async () => {
  for (const value of ['实付¥649.00', '实付RMB649.00']) {
    const prices = extractFields([[word(value, 100, 120)]], source)
    const session = regionSession(async () => prices, () => [word('649.00', 4, 4)])
    await session.recognize()
    await setMasks(session, [area])
    assert.deepEqual(session.editorProps().fields.map(f => f.kind), ['price'])
    await setMasks(session, [{ ...area, y: 300 }])
    assert.deepEqual(session.editorProps().fields.map(f => f.kind), ['price', 'other'])
    assert.equal(session.editorProps().maskOcr.matchedExisting, 0)
    session.close()
  }
})

test('整图商品与单价共框时精确数字不能穿透晒单推荐，局部识别合并后仍拦截', async () => {
  const fields = extractFields([[word('商品名称：示例耳机 649.00 实付¥649.00', 100, 120)]], source)
  const session = regionSession(async () => fields, () => [word('商品名称：示例耳机 649.00', 4, 4)])
  await session.recognize()
  session.update(changeMode(session.editorProps(), 'card'))
  const data = { ...session.editorProps(), purpose: 'public_post' }
  const edits = applyCardPurpose(data, new Set())
  assert.deepEqual(basicRules.resolve({ ...data, edits }).rows.map(row => row.text), ['约 500–1000 元'])
  await setMasks(session, [area])
  const merged = session.editorProps()
  assert.equal(merged.fields[0].occurrences[0].sourceMaskId, area.id)
  const choices = setFieldVisibility(merged, fields[0].id, 'full')
  assert.equal(reviewCardFields(merged.fields, choices).get(fields[0].id).issue, 'PROTECTED_VALUE')
  session.close()
})

test('局部普通文字不能夹带同位置的隐藏金额，同时允许其他位置的同值数字', async () => {
  const prices = extractFields([[word('实付¥649.00', 100, 120)]], source)
  const session = regionSession(async () => prices, () => [word('备注 649.00', 4, 4)])
  await session.recognize()
  await setMasks(session, [area])
  session.update(changeMode(session.editorProps(), 'card'))
  session.update(setFieldVisibility(session.editorProps(), prices[0].id, 'hidden'))
  const id = session.editorProps().fields[1].id
  session.update(setFieldVisibility(session.editorProps(), id, 'full'))
  const { fields, edits } = session.editorProps()
  assert.equal(reviewCardFields(fields, edits).get(id).issue, 'PROTECTED_VALUE')
  await assert.rejects(session.preview(), /REVIEW_FIELD/)
  for (const value of ['649.00', '款式2 649.00', '备注 ６ ４９.００', '款式2 6 49.00 1件', '备注 649.00，1件', '备注 649, 1件']) {
    session.update(correctField(session.editorProps(), id, value))
    session.update(setFieldVisibility(session.editorProps(), id, 'full'))
    await assert.rejects(session.preview(), /REVIEW_FIELD/)
  }
  await setMasks(session, [{ ...area, y: 300 }])
  assert.equal(session.editorProps().fields.length, 2)
  session.update(setFieldVisibility(session.editorProps(), id, 'full'))
  assert.equal(basicRules.resolve(session.editorProps()).rows[0].text, '备注 649.00')
  session.close()
})

test('同值地址合并后任一来源的低置信度均要求核对，删除局部框只撤回该框证据', async () => {
  const chars = (x, y, low) => Array.from('测试市示例路88号',
    (ch, i) => word(ch, x + i * 16, y, 15, low && i === 6 ? 5 : 95))
  for (const localFirst of [true, false]) {
    for (const baseLow of [true, false]) {
      const base = extractFields([chars(104, 124, baseLow)], source)
      const session = regionSession(async () => base, () => chars(8, 8, !baseLow))
      if (!localFirst) await session.recognize()
      await setMasks(session, [area])
      if (localFirst) await session.recognize()
      const props = session.editorProps()
      assert.equal(props.fields.length, 1)
      assert.equal(props.fields[0].needsTextReview, true)
      assert.equal(Boolean(base[0].needsTextReview), baseLow)
      session.update(changeMode(props, 'card'))
      const { id, value } = base[0]
      session.update(setFieldVisibility(session.editorProps(), id, 'full'))
      await assert.rejects(session.preview(), /REVIEW_FIELD/)
      session.update(correctField(session.editorProps(), id, value))
      session.update(setFieldVisibility(session.editorProps(), id, 'full'))
      await session.preview()
      await setMasks(session, [])
      assert.equal(Boolean(session.editorProps().fields[0].needsTextReview), baseLow)
      session.close()
    }
  }
})

test('重叠框仍拦截，删除或移开任一框后剩余手机号关联自动恢复', async () => {
  const second = { ...area, id: 'manual-b', x: 92, width: 200 }
  const phone = '13800000268'
  for (const first of [area, second]) {
    const base = extractFields([[word(phone, 100, 120)]], source)
    const session = regionSession(async () => base, rect => rect.y > 200 ? [] : [word(phone, 100 - rect.x, 4)])
    await session.recognize()
    await setMasks(session, [first])
    await setMasks(session, [area, second])
    session.update(changeMode(session.editorProps(), 'card'))
    session.update(setFieldVisibility(session.editorProps(), base[0].id, 'last_four'))
    assert.equal(session.editorProps().maskOcr.matchedExisting, 2)
    await assert.rejects(session.preview(), /REVIEW_FIELD/)
    await setMasks(session, first === area ? [second] : [{ ...area, y: 300 }, second])
    const props = session.editorProps()
    assert.equal(props.maskOcr.matchedExisting, 1)
    assert.equal(props.fields[0].occurrences[0].sourceMaskId, second.id)
    assert.equal(basicRules.resolve(props).rows[0].text, '*******0268')
    session.close()
  }
})

test('卡片中删除或移走唯一的手机号来源框，立即撤回全文与修正，往返后可重新授权整图原文', async () => {
  const phone = '13800000268'
  for (const masks of [[], [{ ...area, y: 300 }]]) {
    const [base] = extractFields([[word(phone, 100, 120)]], source)
    const session = regionSession(async () => [base], rect => rect.y > 200 ? [] : [word(phone, 4, 4)])
    await session.recognize()
    await setMasks(session, [area])
    enterCard(session)
    assert.equal(session.editorProps().fields[0].occurrences[0].sourceMaskId, area.id)
    const value = masks.length ? '13900001234' : phone
    if (value !== phone) session.update(correctField(session.editorProps(), base.id, value))
    session.update(setFieldVisibility(session.editorProps(), base.id, 'full'))
    assert.equal(basicRules.resolve(session.editorProps()).rows[0].text, value)
    const shown = await session.preview()

    session.update({ ...session.editorProps().edits, masks })
    assert.throws(() => session.confirm(shown), /STALE_PREVIEW/)
    const current = session.editorProps()
    assert.equal(current.fields[0].occurrences[0].sourceMaskId, undefined)
    assert.ok(current.edits.choices.every(c => c.visibility === 'hidden' && c.correctedValue === undefined))
    await assert.rejects(session.preview(), /EMPTY_CARD/)
    session.update(changeMode(session.editorProps(), 'original'))
    enterCard(session)
    await assert.rejects(session.preview(), /EMPTY_CARD/)
    session.update(setFieldVisibility(session.editorProps(), base.id, 'full'))
    assert.deepEqual(basicRules.resolve(session.editorProps()).rows, [
      { label: '手机号', text: phone, corrected: false },
    ])
    await session.preview()
    session.close()
  }
})

test('重试整图识别时重新匹配已去重的局部字段，整图漏识别时恢复局部候选', async () => {
  let found = true
  const phone = '13800000268'
  const session = regionSession(async () => found ? extractFields([[word(phone, 100, 120)]], source) : [],
    () => [word(phone, 4, 4)])
  await session.recognize()
  await setMasks(session, [area])
  for (found of [true, false, true]) {
    await session.recognize()
    const props = session.editorProps()
    assert.deepEqual(props.edits.masks, [area], '来源框已覆盖全部旧位置，不应重复添加阻止重新授权的遮挡框')
    assert.equal(props.fields.length, 1)
    assert.equal(props.fields[0].occurrences[0].sourceMaskId, area.id)
    assert.equal(props.maskOcr.matchedExisting, Number(found))
    assert.equal(props.maskOcr.extracted, Number(!found))
    assert.deepEqual(props.edits.choices, [])
    session.update(changeMode(props, 'card'))
    session.update(setFieldVisibility(session.editorProps(), props.fields[0].id, 'last_four'))
    await session.preview()
  }
  session.close()
})

test('同一来源的卡片选择不受远处无字框影响，移走来源框后必须重新授权', async () => {
  const phone = '13800000268'
  const base = extractFields([[word(phone, 100, 120)]], source)
  const session = regionSession(async () => base, rect => rect.y > 200 ? [] : [word(phone, 4, 4)])
  await session.recognize()
  await setMasks(session, [area])
  enterCard(session)
  session.update(setFieldVisibility(session.editorProps(), base[0].id, 'last_four'))
  session.update(changeMode(session.editorProps(), 'original'))
  const unrelated = { ...area, id: 'manual-b', y: 300 }
  await setMasks(session, [area, unrelated])
  enterCard(session)
  assert.deepEqual(basicRules.resolve(session.editorProps()).rows.map(r => r.text), ['*******0268'])
  const previous = await session.preview()
  session.update(changeMode(session.editorProps(), 'original'))
  await setMasks(session, [{ ...area, y: 420 }, unrelated])
  enterCard(session)
  assert.throws(() => session.confirm(previous), /STALE_PREVIEW/)
  await assert.rejects(session.preview(), /EMPTY_CARD/)
  session.close()
})

test('卡片全文被手动框拦截时，迟到的局部识别不能自动将冲突转为有效授权', async () => {
  const phone = '13800000268'
  const [base] = extractFields([[word(phone, 100, 120)]], source)
  const local = Promise.withResolvers()
  const updated = Promise.withResolvers()
  const session = createSession(source, 'recommend', {
    ...services, rules: basicRules,
    recognizer: { recognize: async () => [base], recognizeRegion: () => local.promise },
    onAsyncUpdate: updated.resolve,
  })
  await session.recognize()
  session.update({ ...session.editorProps().edits, masks: [area] })
  enterCard(session)
  session.update(setFieldVisibility(session.editorProps(), base.id, 'full'))
  await assert.rejects(session.preview(), /REVIEW_FIELD/)
  local.resolve(extractRegionFields([[word(phone, 4, 4)]], area, area, source, area.id))
  await updated.promise
  const props = session.editorProps()
  assert.equal(props.fields[0].occurrences[0].sourceMaskId, area.id)
  assert.ok(!props.edits.choices.some(c => c.fieldId === base.id && c.visibility !== 'hidden'))
  await assert.rejects(session.preview(), /EMPTY_CARD/)
  session.update(changeMode(props, 'original'))
  enterCard(session)
  await assert.rejects(session.preview(), /EMPTY_CARD/)
  session.update(setFieldVisibility(session.editorProps(), base.id, 'last_four'))
  assert.deepEqual(basicRules.resolve(session.editorProps()).rows.map(r => r.text), ['*******0268'])
  session.close()
})

test('局部商品名称在位置重叠时拦截隐藏金额，且不拦截其他位置的局部普通或商品全文', async () => {
  const prices = extractFields([[word('实付¥649.00', 100, 120)]], source)
  const session = regionSession(async () => prices, () => [word('商品名称：示例耳机 649.00', 4, 4, 170)])
  await session.recognize()
  await setMasks(session, [area])
  session.update(changeMode(session.editorProps(), 'card'))
  session.update(setFieldVisibility(session.editorProps(), prices[0].id, 'hidden'))
  const product = session.editorProps().fields.find(field => field.kind === 'product')
  assert.ok(product)
  session.update(setFieldVisibility(session.editorProps(), product.id, 'full'))
  const { fields, edits } = session.editorProps()
  assert.equal(reviewCardFields(fields, edits).get(product.id).issue, 'PROTECTED_VALUE')
  await assert.rejects(session.preview(), /REVIEW_FIELD/)
  // 人工修正为不含价格标签的同值数字时，只要仍与价格位置重叠也必须拦截
  session.update(correctField(session.editorProps(), product.id, '示例耳机 649.00'))
  session.update(setFieldVisibility(session.editorProps(), product.id, 'full'))
  await assert.rejects(session.preview(), /REVIEW_FIELD/)
  session.close()
})

test('局部商品名称与价格位置分离时允许保留同值的商品型号数字', async () => {
  const prices = extractFields([[word('实付¥649.00', 100, 120)]], source)
  const separateArea = { ...area, y: 300 }
  const session = regionSession(async () => prices, () => [word('商品名称：示例耳机 649.00', 4, 4, 170)])
  await session.recognize()
  await setMasks(session, [separateArea])
  session.update(changeMode(session.editorProps(), 'card'))
  session.update(setFieldVisibility(session.editorProps(), prices[0].id, 'hidden'))
  const product = session.editorProps().fields.find(field => field.kind === 'product')
  assert.ok(product)
  session.update(setFieldVisibility(session.editorProps(), product.id, 'full'))
  const preview = await session.preview()
  assert.ok(preview.file.size > 0)
  assert.deepEqual(basicRules.resolve(session.editorProps()).rows, [
    { label: '商品名称', text: '示例耳机649.00', corrected: false },
  ])
  session.close()
})
