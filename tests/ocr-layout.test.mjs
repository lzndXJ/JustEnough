import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractFields } from '../src/ocr/index.ts'
import { layoutLines } from '../src/ocr/layout.ts'
import { imageTiles } from '../src/ocr/tiles.ts'
import { getFieldMasks, reviewCardFields } from '../src/rules/index.ts'

function word(text, x, y, width = 120) {
  return { text, confidence: 98, bbox: { x0: x, y0: y, x1: x + width, y1: y + 30 } }
}

function extract(...words) {
  return extractFields(layoutLines(words), { width: 1080, height: 2400 })
}

test('长图按文字中心归属分片，缩放后能还原跨缝框并保留异处重复', () => {
  for (const vertical of [true, false]) {
    const source = vertical ? { width: 1080, height: 9600 } : { width: 9600, height: 1080 }
    const tiles = imageTiles(source)
    assert.equal(tiles.length, 5)
    for (const pos of [1900, 1920, 1928, 3840, 5750]) {
      const original = word('虚构订单', vertical ? 80 : pos - 60, vertical ? pos - 15 : 80)
      const restored = tiles.flatMap(({ rect, restore }) => {
        const { x0, y0 } = original.bbox
        const cropped = word(original.text, (x0 - rect.x) * 2, (y0 - rect.y) * 2, 240)
        cropped.bbox.y1 += 30
        return restore(cropped, { width: rect.width * 2, height: rect.height * 2 })
      })
      assert.deepEqual(restored, [original])
    }
  }
})

test('乱序检测框按同排标签关联，复制按钮不进入编号，编号内部连续数字不拆成电话', () => {
  const fields = extract(word('¥68.50', 820, 172), word('订单编号', 40, 60),
    word('2026121380000026819复制', 560, 63, 480), word('实付金额', 40, 170))
  assert.deepEqual(fields.map(f => f.kind), ['order_id', 'price'])
  assert.equal(fields[0].value, '2026121380000026819')
  assert.equal(fields[0].needsTextReview, true)
  assert.ok(getFieldMasks(fields[0])[0].x > 540)
  assert.deepEqual(fields[1].labels, ['实付金额'])
})

test('同一框里的姓名与电话使用实测整框，客服热线不生成姓名', () => {
  const fields = extract(word('李小雨 138****0268', 80, 30, 400), word('客服热线 13900003742', 80, 130, 400))
  assert.deepEqual(fields.map(f => f.kind), ['recipient', 'phone', 'phone'])
  assert.deepEqual(getFieldMasks(fields[0]), getFieldMasks(fields[1]))
})

test('商品候选分离标价，邻栏优惠不建商品，推测字段核对前不得展示', () => {
  const fields = extract(word('无线蓝牙耳机 ¥129.00', 240, 20, 700), word('×1', 910, 72, 40),
    word('店铺优惠金额', 40, 180), word('¥10', 720, 180), word('202612081234567891', 460, 280))
  const product = fields.find(f => f.kind === 'product')
  assert.deepEqual(fields.filter(f => f.kind === 'product').map(f => f.value), ['无线蓝牙耳机'])
  assert.ok(fields.some(f => f.kind === 'price' && f.value === '¥129.00'))
  const order = fields.find(f => f.kind === 'order_id')
  const edits = { mode: 'card', masks: [], cardOrder: [], rejectedSuggestionIds: [],
    choices: [product, order].map(f => ({ fieldId: f.id, visibility: 'full' })) }
  for (const f of [product, order]) {
    assert.equal(f.needsTextReview, true)
    assert.equal(reviewCardFields(fields, edits).get(f.id).issue, 'TEXT_REVIEW')
  }
})

test('同列号码旁的无门牌地址只作待核对候选，不把同排另一栏拼入地址', () => {
  const fields = extract(word('测试市示例区春天小区', 20, 20, 350), word('¥29', 700, 20),
    word('138****0268', 20, 80, 200))
  const address = fields.find(f => f.kind === 'address')
  assert.equal(address.value, '测试市示例区春天小区')
  assert.equal(address.needsTextReview, true)
  assert.equal(getFieldMasks(address).length, 1)
})
