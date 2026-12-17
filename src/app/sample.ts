import { orderRows, rowTop } from '../ocr/index.ts'
import { encodePng } from '../output/index.ts'

// 示例图在浏览器内一次绘制，坐标与模拟识别器共用。没有外部图片请求。
function headphones(ctx: CanvasRenderingContext2D) {
  ctx.save()
  ctx.translate(82, 140)
  const backdrop = ctx.createLinearGradient(-52, -52, 52, 52)
  backdrop.addColorStop(0, '#ffe7c8')
  backdrop.addColorStop(1, '#f5af74')
  ctx.fillStyle = backdrop
  ctx.beginPath()
  ctx.roundRect(-54, -54, 108, 108, 12)
  ctx.fill()
  ctx.rotate(-0.3)
  ctx.lineCap = 'round'
  ctx.shadowColor = '#80380865'
  ctx.shadowBlur = 9
  ctx.shadowOffsetY = 6
  const band = ctx.createLinearGradient(-35, -30, 34, 21)
  band.addColorStop(0, '#161617')
  band.addColorStop(0.32, '#595550')
  band.addColorStop(0.7, '#171819')
  band.addColorStop(1, '#635246')
  ctx.lineWidth = 8
  ctx.strokeStyle = band
  ctx.beginPath()
  ctx.ellipse(0, 0, 33, 36, 0, -3.55, 0.42)
  ctx.stroke()
  ctx.lineWidth = 1.5
  ctx.strokeStyle = '#ffffff72'
  ctx.beginPath()
  ctx.ellipse(0, 0, 35, 38, 0, -2.91, -1.36)
  ctx.stroke()
  for (const side of [-1, 1]) {
    ctx.save()
    ctx.translate(27 * side, 16)
    ctx.rotate(0.34 * side)
    const pad = ctx.createLinearGradient(-13, -17, 12, 19)
    pad.addColorStop(0, '#161719')
    pad.addColorStop(0.28, '#474648')
    pad.addColorStop(0.55, '#17181a')
    pad.addColorStop(1, '#090a0c')
    ctx.fillStyle = pad
    ctx.beginPath()
    ctx.roundRect(-12, -20, 24, 40, 10)
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.fillStyle = '#616165'
    ctx.beginPath()
    ctx.roundRect(4 * side - 1, -17, 2, 34, 1)
    ctx.fill()
    ctx.restore()
  }
  ctx.restore()
}

export async function sampleOrder() {
  const canvas = document.createElement('canvas')
  canvas.width = 1000
  canvas.height = 984
  const ctx = canvas.getContext('2d')!
  ctx.scale(2, 2)
  function text(value: string, x: number, y: number, size = 16, color = '#252527', weight = 400) {
    ctx.fillStyle = color
    ctx.font = weight + ' ' + size + 'px "Segoe UI","Microsoft YaHei",sans-serif'
    ctx.fillText(value, x, y)
  }
  function line(y: number) {
    ctx.fillStyle = '#e6e6e6'
    ctx.fillRect(28, y, 444, 1)
  }
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, 500, 492)
  ctx.fillStyle = '#f6652a'
  ctx.beginPath()
  ctx.roundRect(28, 22, 27, 26, 7)
  ctx.fill()
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(41.5, 30, 6, 0, Math.PI)
  ctx.stroke()
  text('星河数码旗舰店', 66, 42, 18, '#212126', 700)
  text('交易成功', 404, 41, 16, '#d75621', 600)
  line(65)
  headphones(ctx)
  text('H7 无线降噪耳机', 158, 111, 21, '#17171c', 700)
  text('曜石黑  /  头戴式', 158, 141, 15, '#74767e')
  text('¥649.00', 158, 181, 23, '#17171c', 700)
  text('× 1', 444, 178, 16, '#74767e')
  line(217)
  orderRows.forEach(({ label, value }, index) => {
    const y = rowTop(index) + 21
    text(label, 28, y, 16, '#73757b')
    text(value, 164, y, 16, '#282a30', 500)
  })
  text('下单时间', 28, 455, 16, '#73757b')
  text('2026-12-08  10:36:24', 164, 455, 16)
  return encodePng(canvas, '示例订单.png')
}
