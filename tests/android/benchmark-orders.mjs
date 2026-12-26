// 只在内存里画虚构订单。标注从排版与实际字形得到，不依赖 OCR 预测框。
export const samples = {
  small: [720, 1280], order: [1080, 2400], dense: [1080, 2400], long: [1080, 4800],
  extraLong: [1080, 10800], photo: [2976, 3968], landscape: [2700, 1400], empty: [720, 1280],
}

export async function drawOrder(sample) {
  const [width, height] = samples[sample]
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const scale = width / (sample === 'landscape' ? 2160 : 1080)
  ctx.scale(scale, scale)
  const w = width / scale
  const h = height / scale
  ctx.fillStyle = '#eee'
  ctx.fillRect(0, 0, w, h)
  ctx.fillStyle = 'white'
  ctx.fillRect(18, 20, w - 36, h - 50)
  const rows = [
    ['订单详情'], ['收件人 林晓然', '13900003742'], ['收货地址 上海市嘉定区示例路28号306室'],
    ['蓝牙耳机官方旗舰店'], ['无线降噪耳机 银色', '¥649.00'], ['颜色分类 浅灰色', '数量 1'],
    ['商品金额', '¥649.00'], ['配送方式', '普通快递'], ['运费', '¥0.00'], ['优惠金额', '¥0.00'],
    ['实付金额', '¥649.00'], ['订单编号 202605260123456789'], ['下单时间 2026-05-26 12:34:56'],
    ['支付方式', '在线支付'], ['查看物流', '申请售后'], ['联系卖家', '再次购买'],
  ]
  const items = { dense: 9, long: 17, extraLong: 50 }[sample] || 0
  for (let i = 0; i < items; i++) rows.splice(5, 0, ['同款配件 第' + (i + 1) + '件', '¥19.00'], ['产品规格 白色', '数量 1'])
  if (sample === 'long') rows.splice(15, 2, rows[16], rows[15])
  const truth = []
  function draw(text, anchor, baseline, right = false) {
    if (!text) return
    const label = ['收件人 ', '收货地址 ', '订单编号 ', '下单时间 '].find(s => text.startsWith(s))
    const kind = label ? { '收件人 ': 'recipient', '收货地址 ': 'address', '订单编号 ': 'order_id', '下单时间 ': 'date' }[label]
      : text.startsWith('¥') ? 'price' : /^1\d{10}$/.test(text) ? 'phone' : undefined
    const left = anchor - (right ? ctx.measureText(text).width : 0)
    ctx.fillStyle = sample === 'dense' && kind === 'order_id' ? '#979797' : '#202020'
    ctx.fillText(text, left, baseline)
    if (!kind) return
    const value = text.slice(label?.length ?? 0)
    const m = ctx.measureText(value)
    const start = left + ctx.measureText(label ?? '').width
    const x = Math.floor((start - m.actualBoundingBoxLeft) * scale)
    const y = Math.floor((baseline - m.actualBoundingBoxAscent) * scale)
    const dx = Math.ceil((start + m.actualBoundingBoxRight) * scale) - x
    const dy = Math.ceil((baseline + m.actualBoundingBoxDescent) * scale) - y
    const pixels = ctx.getImageData(x, y, dx, dy).data
    const ink = []
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 255) ink.push(i)
    if (!ink.length || x < 0 || y < 0 || x + dx > width || y + dy > height) throw new Error('无效的虚构订单排版')
    truth.push({ kind, value, x, y, dx, dy, ink })
  }
  ctx.font = (sample === 'dense' ? 32 : 39) + 'px sans-serif'
  if (sample === 'empty') draw('欢迎使用', 90, 150)
  else rows.forEach(([a, b], i) => {
    const column = sample === 'landscape' && i >= 8 ? 1080 : 0
    const lines = sample === 'landscape' ? 8 : rows.length
    let y = 86 + (i % lines) * (h - 175) / (lines - 1)
    // 分片交界正好穿过这一行的商品与金额，要求只出现一次且完整遮住。
    if (sample === 'long' && i === 16) y = 1614
    draw(a, column + 48, y)
    draw(b, column + 1020, y, true)
  })
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92))
  canvas.width = canvas.height = 0
  return { file: new File([blob], 'fixture.jpg', { type: blob.type }), truth }
}
