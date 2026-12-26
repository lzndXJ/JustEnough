import { createSession, readImage } from '../../src/app/index.ts'
import { createAndroidRecognizer } from '../../src/app/androidOcr.ts'
import { acceptSuggestions } from '../../src/editor/index.ts'
import { basicRules } from '../../src/rules/index.ts'
import { renderAndVerify } from '../../src/output/index.ts'
import { localRecognizer } from '../../src/ocr/index.ts'
import { imageTiles } from '../../src/ocr/tiles.ts'
import { drawOrder } from './benchmark-orders.mjs'

const normalize = value => value.normalize('NFKC').replace(/\s/g, '')
const round = Math.round

// 每个敏感区域与同类型的独立候选一对一配对，防止用同一个框解释多次出现的金额。
function evaluate(fields, truth, copy) {
  const surface = document.createElement('canvas')
  surface.width = copy.width
  surface.height = copy.height
  const ctx = surface.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(copy, 0, 0)
  const candidates = fields.filter(f => f.kind !== 'product').flatMap(f => f.occurrences.map(o => ({ f, r: o.rect })))
  const groups = new Map()
  const stats = {
    targets: truth.length, candidates: candidates.length, matched: 0, exact: 0, rectCovered: 0, pngCovered: 0,
    repeatTotal: 0, repeatMatched: 0, ink: 0, hiddenInk: 0, iouSum: 0, missed: [], incorrect: [], exposed: [],
    review: fields.filter(f => f.needsTextReview).length,
  }
  for (const { x, y, dx, dy, ink, kind, value } of truth) {
    let index = -1
    let iou = 0
    for (const [i, { f, r }] of candidates.entries()) {
      if (f.kind !== kind || !r) continue
      const ix = Math.max(0, Math.min(r.x + r.width, x + dx) - Math.max(r.x, x))
      const iy = Math.max(0, Math.min(r.y + r.height, y + dy) - Math.max(r.y, y))
      const score = ix * iy / (dx * dy + r.width * r.height - ix * iy)
      if (score > iou) { iou = score; index = i }
    }
    const match = index < 0 ? null : candidates.splice(index, 1)[0]
    const correct = match && normalize(match.f.value) === normalize(value)
    if (match) {
      stats.matched++
      stats.iouSum += iou
      if (correct) stats.exact++
      else stats.incorrect.push(kind)
      const { r } = match
      if (r.x <= x && r.y <= y && r.x + r.width >= x + dx && r.y + r.height >= y + dy) stats.rectCovered++
    } else stats.missed.push(kind)
    const data = ctx.getImageData(x, y, dx, dy).data
    const hidden = ink.filter(i => !data[i] && !data[i + 1] && !data[i + 2] && data[i + 3] === 255).length
    stats.ink += ink.length
    stats.hiddenInk += hidden
    if (hidden === ink.length) stats.pngCovered++
    else stats.exposed.push(kind)
    if (!groups.has(value)) groups.set(value, [])
    groups.get(value).push(correct && hidden === ink.length ? match.f.id : null)
  }
  for (const ids of groups.values()) if (ids.length > 1) {
    stats.repeatTotal++
    if (ids[0] && ids.every(id => id === ids[0])) stats.repeatMatched++
  }
  // 固定手动框 + 框外背景，避免整图误遮或空图没有输出也通过。
  if (ctx.getImageData(2, 2, 1, 1).data[0] !== 0 || ctx.getImageData(30, 2, 1, 1).data[0] === 0) {
    throw new Error('遮挡像素核对失败')
  }
  surface.width = surface.height = 0
  stats.iouSum = +stats.iouSum.toFixed(3)
  stats.unmatched = candidates.map(({ f }) => f.kind)
  return stats
}

async function check(session, truth) {
  const { edits, suggestions, fields, recognition } = session.editorProps()
  if (recognition !== 'ready') throw new Error('基准识别未完成，请检查引擎、模型和性能指标配置')
  const accepted = acceptSuggestions(edits, suggestions, fields)
  session.update({ ...accepted, masks: [...accepted.masks, { id: 'check', x: 0, y: 0, width: 8, height: 8 }] })
  const shown = await session.preview()
  const confirmed = session.confirm(shown)
  if (confirmed !== shown.file) throw new Error('预览文件被替换')
  const copy = await createImageBitmap(confirmed)
  try { return evaluate(fields, truth, copy) } finally { copy.close() }
}

function observeWasm(metrics, start) {
  const Worker = window.Worker
  const decode = window.createImageBitmap
  metrics.decodeMs = 0
  window.createImageBitmap = async (...args) => {
    const start = performance.now()
    const bitmap = await decode(...args)
    metrics.decodeMs += round(performance.now() - start)
    return bitmap
  }
  let calls = 0
  window.Worker = class extends Worker {
    constructor(url, options) {
      super(url, options)
      if (String(url).endsWith('/worker.min.js')) metrics.fallback = true
      if (!String(url).endsWith('/paddle-worker.js')) return
      this.addEventListener('message', ({ data }) => {
        if (data.payload?.summary) metrics.initMs = round(performance.now() - start)
        const m = data.payload?.[0]?.metrics
        if (!m) return
        if (++calls > metrics.tiles) metrics.retryMs += round(m.totalMs)
        else {
          metrics.boxes += m.detectedBoxes
          metrics.detMs += round(m.detMs)
          metrics.recMs += round(m.recMs)
        }
      })
    }
  }
  return () => {
    window.Worker = Worker
    window.createImageBitmap = decode
  }
}

// 只替换设备端口。前端仍分块传输、校验响应并执行真实的字段提取与回退逻辑。
function hostPort() {
  let request, bytes, offset
  const reply = data => queueMicrotask(() => port.onmessage?.({ data: JSON.stringify(data) }))
  const port = {
    onmessage: null,
    postMessage(message) {
      if (typeof message === 'string') {
        request = JSON.parse(message)
        if (request.type === 'cancel') return
        if (request.type !== 'start') throw new Error('基准收到意外消息')
        bytes = new Uint8Array(request.size)
        offset = 0
      } else {
        const header = new DataView(message)
        if (header.getInt32(0) !== request.id || header.getInt32(4) !== offset) throw new Error('分块偏移不一致')
        bytes.set(new Uint8Array(message, 8), offset)
        offset += message.byteLength - 8
      }
      const { id, width, height, size } = request
      if (offset < size) return reply({ type: 'ack', id, binary: true, offset })
      window.runHost(width, height, bytes).then(
        ({ words, metrics }) => reply({ type: 'result', id, width, height, words, metrics, debug: true }),
        () => reply({ type: 'error', id, code: 'HOST_FAILED' }),
      )
    },
  }
  return port
}

async function hostFields(image, signal, metrics) {
  let stats, fields
  const debug = console.debug
  console.debug = (title, payload) => {
    if (title === 'JustEnough OCR') stats = JSON.parse(payload)
  }
  try {
    fields = await createAndroidRecognizer(hostPort(), () => {}).recognize(image, signal)
  } finally { console.debug = debug }
  for (const key of ['fileReadMs', 'readMs', 'decodeMs', 'loadMs', 'initMs', 'preprocessMs', 'detMs', 'recMs',
    'retryMs', 'mergeMs', 'nativeMs', 'tiles', 'boxes', 'threads']) {
    if (!Number.isFinite(stats?.[key])) throw new Error('缺少原生性能指标 ' + key)
    metrics[key] = round(stats[key])
  }
  metrics.reused = stats.reused === true
  metrics.fallback = stats.fallback === true
  // 此项是 Playwright + 标准输入输出的测试开销，不能代表 Android WebMessage 的通信耗时。
  metrics.harnessMs = round(stats.bridgeMs)
  metrics.extractMs = round(stats.extractMs ?? 0)
  metrics.tesseractMs = round(stats.tesseractMs ?? 0)
  return fields
}

export async function measure({ sample, host }) {
  if (crossOriginIsolated) throw new Error('基线要求关闭跨源隔离')
  const { file, truth } = await drawOrder(sample)
  const start = performance.now()
  const image = await readImage(file)
  const before = performance.now()
  const metrics = {
    threads: 1, inputMs: round(before - start), initMs: 0, detMs: 0, recMs: 0,
    retryMs: 0, tiles: imageTiles(image).length, boxes: 0, fallback: false,
  }
  // 只比较整图 OCR，不对用来校验颜色的空白手动框发起局部 OCR。
  const recognizer = {
    recognize: host ? (image, signal) => hostFields(image, signal, metrics) : localRecognizer.recognize,
  }
  const session = createSession(image, 'public_post', { rules: basicRules, recognizer, renderAndVerify })
  try {
    const restore = host ? undefined : observeWasm(metrics, before)
    try { await session.recognize() } finally { restore?.() }
    metrics.totalMs = round(performance.now() - start)
    if (!host && !metrics.initMs) throw new Error('未执行 WebView Paddle 基线')
    return { metrics, quality: await check(session, truth) }
  } finally { session.close() }
}
