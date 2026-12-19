import assert from 'node:assert/strict'
import test from 'node:test'
import { createSession } from '../src/app/index.ts'
import { extractRegionFields } from '../src/ocr/index.ts'
import { basicRules, changeMode, setFieldVisibility } from '../src/rules/index.ts'
import { source } from './fixtures.ts'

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
