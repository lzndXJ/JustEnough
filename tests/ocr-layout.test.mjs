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

test('分栏的姓名和点分手机仍可关联，同列小区地址保留核对要求', () => {
  const fields = extract(word('小林', 20, 20, 60), word('138.0000.0268', 90, 20, 210),
    word('杭州市示例区春天小区', 20, 70, 360))
  assert.deepEqual(fields.map(f => f.kind), ['recipient', 'phone', 'address'])
  assert.equal(fields[2].needsTextReview, true)
  const [address, phone] = extract(word('杭州市示例区春天小区138.0000.0268', 20, 20, 620))
  assert.equal(address.value, '杭州市示例区春天小区')
  assert.equal(address.needsTextReview, true)
  assert.equal(phone.value, '13800000268')
  assert.ok(!phone.needsTextReview)
  assert.deepEqual(getFieldMasks(address), getFieldMasks(phone))
})

test('金额和座机跨检测框时仍分离字段，保留实际数字位置', () => {
  for (const [heading, value] of [
    ['单价【元】', '649.00'], ['单价（元）：', 'RMB649.00'], ['商品名称：无线耳机 单价（元）：', '649.00'],
  ]) {
    const fields = extract(word(heading, 20, 20, 440), word(value, 480, 20, 200))
    const price = fields.find(f => f.kind === 'price')
    assert.equal(price?.value, value)
    assert.deepEqual(price.labels, ['单价'])
    assert.ok(getFieldMasks(price)[0].x > 460)
    if (heading.startsWith('商品')) assert.equal(fields[0].value, '无线耳机')
  }
  assert.equal(extract(word('座机', 20, 20), word('0571-88881234', 180, 20, 220))[0].value, '057188881234')
})

test('地址紧邻价格时优先识别门牌，不能当作待确认的商品名', () => {
  const fields = extract(word('杭州市示例路88号', 30, 60, 230), word('¥649.00', 340, 60))
  assert.deepEqual(fields.map(f => f.kind), ['address', 'price'])
  assert.ok(getFieldMasks(fields[0])[0].x < 30)
  for (const suffix of ['¥649.00', '单价（元）：649.00']) {
    const shared = extract(word('杭州市示例路88号' + suffix, 20, 20, 360), word('×1', 390, 60, 35))
    assert.deepEqual(shared.map(f => f.kind), ['address', 'price'])
    assert.equal(shared[0].value, '杭州市示例路88号')
    assert.deepEqual(getFieldMasks(shared[0]), getFieldMasks(shared[1]))
    const title = extract(word('无线蓝牙耳机' + suffix, 20, 20, 360), word('×1', 390, 60, 35))
    assert.deepEqual(title.map(f => f.kind), ['product', 'price'])
    assert.equal(title[0].value, '无线蓝牙耳机')
    assert.equal(title[0].needsTextReview, true)
  }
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

test('同排按钮和旁栏不打断本列地址续行，遮挡只覆盖三行地址', () => {
  const fields = extract(word('收货地址：上海市浦东新区张江高科', 20, 20, 440),
    word('复制', 760, 20), word('>', 920, 24, 30), word('12号楼', 740, 43),
    word('科苑路88号', 35, 60, 200), word('¥89.00', 800, 60), word('401室', 35, 100),
    word('备注', 35, 140), word('9栋', 35, 180))
  const address = fields.find(f => f.kind === 'address')
  assert.equal(address.value, '上海市浦东新区张江高科科苑路88号401室')
  const masks = getFieldMasks(address)
  assert.deepEqual(masks.map(r => r.y), [15, 55, 95])
  assert.ok(masks.every(r => r.x + r.width < 500))
  assert.equal(fields.find(f => f.kind === 'price').value, '¥89.00')
})

test('同列地址跨过旁栏仍会提示模糊门牌，不接入过远或异栏门牌', () => {
  const first = word('收货地址：上海市浦东新区张江高科', 20, 20, 420)
  const side = word('复制', 730, 20)
  const [unclear] = extract(first, side, word('A-306', 20, 60))
  assert.equal(getFieldMasks(unclear), null)
  const [normal] = extract(first, side, word('8栋101室', 730, 60), word('2号楼', 20, 220))
  assert.equal(normal.value, '上海市浦东新区张江高科')
  assert.equal(getFieldMasks(normal).length, 1)
})

test('打码电话前的模糊姓名能参考本列上方地址，旁栏地址不作为姓名证据', () => {
  const items = [{ ...word('小林', 30, 60, 55), confidence: 20 }, word('138****0268', 95, 60, 200)]
  const address = word('收货地址：上海市科苑路88号', 30, 20, 360)
  const fields = extract(address, word('复制', 760, 20), ...items)
  assert.equal(fields.find(f => f.kind === 'recipient')?.positionOnly, 'name')
  assert.equal(extract(word(address.text, 650, 20, 360), ...items).some(f => f.kind === 'recipient'), false)
})

test('手机号旁的完整无标签地址优先使用强规则，但保留低分证据', () => {
  const address = word('广东省深圳市南山区科技园南路88号', 20, 20, 450)
  for (const uncertain of [false, true]) {
    const fields = extract({ ...address, uncertain }, word('138****0268', 20, 60, 200))
    const result = fields.find(f => f.kind === 'address')
    assert.equal(result.value, address.text)
    assert.equal(Boolean(result.needsTextReview), uncertain)
  }
})

test('分片还原夹紧四边和浮点尾差，拒绝非有限数及画布外退化框', () => {
  const size = { width: 1470, height: 1000 }
  const raster = { width: 613, height: 500 }
  const [{ restore }] = imageTiles(size)
  const phone = word('13800000268', 0, 4, 613)
  const restored = restore(phone, raster)
  assert.equal(restored[0].bbox.x1, 1470)
  assert.ok(getFieldMasks(extractFields([restored], size)[0]))
  const full = restore({ ...phone, bbox: { x0: -0.5, y0: -1, x1: 614, y1: 501 } }, raster)
  assert.deepEqual(full[0].bbox, { x0: 0, y0: 0, x1: 1470, y1: 1000 })
  for (const bbox of [{ x0: 614 }, { x1: -1 }, { x0: 613 }, { y0: 34 }, { y1: NaN }, { x1: Infinity }]) {
    assert.deepEqual(restore({ ...phone, bbox: { ...phone.bbox, ...bbox } }, raster), [])
  }
  assert.deepEqual(restore(phone, { width: 0, height: 10 }), [])
})
