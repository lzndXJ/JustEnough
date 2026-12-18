import { createSession, readImage } from '../src/app/index.ts'
import { localRecognizer } from '../src/ocr/index.ts'
import { encodePng, renderAndVerify } from '../src/output/index.ts'
import { basicRules, changeMode, correctField, setFieldVisibility } from '../src/rules/index.ts'

const status = document.querySelector('#status')!
const input = document.querySelector<HTMLCanvasElement>('#input')!
const output = document.querySelector<HTMLCanvasElement>('#output')!

async function check() {
  const ctx = input.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, input.width, input.height)
  ctx.fillStyle = '#303133'
  ctx.font = '32px "Microsoft YaHei", sans-serif'
  const rows = [
    '我的订单', '收件人：陈晓华', '联系电话：139 0000 3742', '配送地址：上海市嘉定区虚构路 56 号 207 室',
    '订单编号：AB202610126789', '备用电话 13900003742', '订单金额 ¥638.00', '2026-12-17 11:12:30',
  ] as const
  const y = (row: number) => 64 + row * 86
  rows.forEach((row, i) => ctx.fillText(row, 48, y(i)))

  const image = await readImage(await encodePng(input, '虚构订单.png'))
  const session = createSession(image, 'public_post', {
    recognizer: localRecognizer, rules: basicRules, renderAndVerify,
  })
  window.addEventListener('pagehide', session.close, { once: true })
  try {
    await session.recognize()
    const state = session.editorProps()
    if (state.recognition !== 'ready') return '识别器没有启动成功，请检查本地语言包。'
    const phone = state.fields.find(f => f.kind === 'phone' && f.value === '13900003742')
    if (phone?.occurrences.length !== 2) return '未正确识别并关联两处号码。'
    if (!state.suggestions.some(s => s.fieldId === phone.id && s.action === 'hide')) {
      return '号码定位不可靠，需要手动核对。'
    }
    if (state.edits.choices.length || state.edits.masks.length) return '采纳建议前，原图应保持不变。'
    session.update({ ...state.edits, choices: [{ fieldId: phone.id, visibility: 'hidden' }] })
    const shown = await session.preview()
    const copy = session.confirm(shown)
    if (copy !== shown.file || copy === image.file) return '确认结果与预览文件不一致。'
    const bitmap = await createImageBitmap(copy)
    const result = output.getContext('2d', { willReadFrequently: true })!
    result.drawImage(bitmap, 0, 0)
    bitmap.close()

    // 根据绘制时的排版独立核对首末数字，避免只检查识别器自己给出的坐标。
    for (const [row, prefix] of [[2, '联系电话：'], [5, '备用电话 ']] as const) {
      const left = Math.ceil(48 + ctx.measureText(prefix).width + 6)
      const right = Math.floor(48 + ctx.measureText(rows[row]).width - 6)
      const pixels = result.getImageData(left, y(row) - 12, right - left, 1).data
      if (pixels.some((n, i) => n !== (i % 4 === 3 ? 255 : 0))) return '部分号码没有被完整遮挡。'
    }
    // 单独检查交给信息卡渲染器的数据，不依赖信息卡界面或成图功能。
    session.update(changeMode(session.editorProps(), 'card'))
    session.update(setFieldVisibility(session.editorProps(), phone.id, 'last_four'))
    const content = basicRules.resolve(session.editorProps())
    if (content.mode !== 'card' || content.rows.length !== 1 || content.rows[0]?.text !== '*******3742') {
      return '信息卡没有按授权仅保留手机号后四位。'
    }
    session.update(correctField(session.editorProps(), phone.id, '13900003743'))
    if (session.editorProps().edits.choices.some(choice => choice.visibility !== 'hidden')) {
      return '修正内容后仍保留旧的展示授权。'
    }
    return '通过。两处手机号均已遮挡，确认副本与预览一致。信息卡只显示后四位，修正后需要重新授权。'
  } finally {
    window.removeEventListener('pagehide', session.close)
    session.close()
  }
}

check().then(message => { status.textContent = message })
  .catch(() => { status.textContent = '自测未完成，请检查本地资源和浏览器支持。' })
