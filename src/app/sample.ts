import { orderRows, rowTop, sampleProduct } from '../ocr/index.ts'
import { encodePng } from '../output/index.ts'
import headphones from './ui/headphones.webp'

// 图片随应用打包。只有虚构订单会走这条路径，外部图片不使用示例字段。
export async function sampleOrder() {
  const product = new Image()
  product.src = headphones
  await product.decode()
  const canvas = document.createElement('canvas')
  canvas.width = 1000
  canvas.height = 984
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('NO_CANVAS')
  ctx.scale(2, 2)

  const ink = '#191d2b'
  const muted = '#6b7080'
  const orange = '#db530d'
  const text = (value: string, x: number, y: number, size = 16, color = ink, weight = 400, maxWidth?: number) => {
    ctx.fillStyle = color
    ctx.font = weight + ' ' + size + 'px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillText(value, x, y, maxWidth)
  }
  const line = (y: number) => {
    ctx.fillStyle = '#e7e9ef'
    ctx.fillRect(28, y, 444, 1)
  }

  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, 500, 492)
  ctx.fillStyle = '#ff7029'
  ctx.beginPath()
  ctx.roundRect(28, 21, 28, 28, 6)
  ctx.fill()
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = 2
  ctx.stroke(new Path2D('M35 32h14l1 11H34Z M39 34v-4a3 3 0 0 1 6 0v4'))
  text('星河数码旗舰店', 66, 42, 18, ink, 650)
  text('交易成功', 408, 41, 16, orange, 550)
  line(67)

  ctx.save()
  ctx.beginPath()
  ctx.roundRect(28, 87, 110, 110, 12)
  ctx.clip()
  ctx.drawImage(product, 28, 87, 110, 110)
  ctx.restore()
  text(sampleProduct, 158, 112, 21, ink, 650)
  text('曜石黑  /  头戴式', 158, 141, 15, muted)
  text('¥', 158, 186, 17, ink, 600)
  text('649.00', 172, 186, 25, ink, 650)
  text('× 1', 445, 184, 15, muted)
  line(217)

  orderRows.forEach(({ label, value, width }, index) => {
    const y = rowTop(index) + 21
    text(label, 28, y, 16, muted)
    // 示例遮挡框从 x = 158 开始。给文字左右各留 6 像素，避免字体差异使末字露出。
    text(value, 164, y, 16, ink, 500, width - 12)
  })
  text('下单时间', 28, 455, 16, muted)
  text('2026-12-08  10:36:24', 164, 455)
  return encodePng(canvas, '示例订单.png')
}
