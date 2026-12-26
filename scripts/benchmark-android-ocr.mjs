// 宿主 JVM 与单线程 Chromium 使用同一批虚构订单。结果只含计数、耗时和环境信息。
import { spawn, execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { createInterface } from 'node:readline'
import { parseArgs, promisify } from 'node:util'
import { chromium, devices } from 'playwright-core'
import { createServer } from 'vite'
import { samples } from '../tests/android/benchmark-orders.mjs'

const { values } = parseArgs({ options: {
  cases: { type: 'string' }, repeat: { type: 'string', default: '1' }, threads: { type: 'string' },
  'native-only': { type: 'boolean' }, 'baseline-only': { type: 'boolean' },
} })
const classpath = process.env.NATIVE_OCR_CLASSPATH
const cmd = classpath ? 'java' : process.env.NATIVE_OCR_CMD
const cases = values.cases?.split(',') ?? Object.keys(samples)
const repeat = Number(values.repeat)
const native = !values['baseline-only'] && !!(cmd || values['native-only'] || values.threads)
const threads = native ? (values.threads ?? '3').split(',').map(Number) : []
if ((values['baseline-only'] && values.threads) || cases.some(key => !Object.hasOwn(samples, key)) ||
    !Number.isSafeInteger(repeat) || repeat < 1 ||
    threads.some(t => !Number.isSafeInteger(t) || t < 1 || t > 4) || (values['native-only'] && !native)) {
  throw new Error('请检查 --cases、--repeat、--threads 和引擎选择')
}
if (native && !cmd) throw new Error('请将 NATIVE_OCR_CLASSPATH 设为宿主 JVM 测试类及依赖的类路径')
if (!values['native-only']) threads.unshift(0)
const executablePath = [
  process.env.CHROMIUM_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(p => p && existsSync(p))
if (!executablePath) throw new Error('未找到 Chromium，请设置 CHROMIUM_PATH')

// 一次启动对应一个线程配置，直到该组最后一张图才关闭 stdin。输入是宽、高、字节数和原始编码字节。
function hostProcess(n) {
  const args = classpath ? ['-Xmx256m', '-XX:MaxDirectMemorySize=128m', '-cp', classpath,
    'com.justenough.gallery.ocr.OcrBenchmark'] : []
  const child = spawn(cmd, [...args, String(n)], { stdio: ['pipe', 'pipe', 'ignore'] })
  const finished = new Promise(resolve => {
    child.on('error', () => resolve(-1))
    child.on('close', resolve)
  })
  child.stdin.on('error', () => child.kill())
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  return {
    pid: child.pid,
    async run(width, height, bytes) {
      const header = Buffer.alloc(12)
      header.writeUInt32BE(width)
      header.writeUInt32BE(height, 4)
      header.writeUInt32BE(bytes.byteLength, 8)
      child.stdin.write(header)
      child.stdin.write(bytes)
      const timeout = setTimeout(() => child.kill(), 60_000)
      try {
        const line = await replies.next()
        if (line.done) throw new Error()
        return JSON.parse(line.value)
      } catch {
        throw new Error('原生基准未返回有效结果，请检查 JVM 测试程序和模型配置')
      } finally { clearTimeout(timeout) }
    },
    async close() {
      child.stdin.end()
      const timeout = setTimeout(() => child.kill(), 5000)
      try {
        if (await finished !== 0) throw new Error('原生基准未正常退出')
      } finally { clearTimeout(timeout) }
    },
  }
}

// 采样宿主进程驻留内存，包含运行时。无法读取时报告 null。Chromium 与 JVM 分别统计。
const exec = promisify(execFile)
async function rss(pids) {
  if (process.platform === 'win32' || !pids.length) return null
  try {
    const { stdout } = await exec('ps', ['-o', 'rss=', '-p', pids.join(',')])
    return Math.round(stdout.trim().split(/\s+/).reduce((s, n) => s + Number(n), 0) / 1024)
  } catch { return null }
}

async function trial(page, cdp, host, sample) {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
  const pids = host ? [host.pid] : processInfo.map(p => p.id)
  let peak = 0
  let busy = false
  const timer = setInterval(async () => {
    if (busy) return
    busy = true
    peak = Math.max(peak, (await rss(pids)) ?? 0)
    busy = false
  }, 200)
  try {
    const result = await page.evaluate(o => window.measure(o), { sample, host: !!host })
    const endRssMiB = await rss(pids)
    return { ...result, peakRssMiB: Math.max(peak, endRssMiB ?? 0) || null, endRssMiB }
  } finally { clearInterval(timer) }
}

const server = await createServer({
  server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, headers: {
    'Cross-Origin-Embedder-Policy': 'unsafe-none', 'Cross-Origin-Opener-Policy': 'unsafe-none', 'Cache-Control': 'no-store',
  } }, logLevel: 'silent',
})
const print = row => console.log(JSON.stringify(row))
let browser
try {
  await server.listen()
  const url = server.resolvedUrls.local[0]
  browser = await chromium.launch({ executablePath })
  const cdp = await browser.newBrowserCDPSession()
  print({ device: 'host', os: process.platform, cpu: cpus()[0]?.model, cores: cpus().length,
    ramMiB: Math.round(totalmem() / 1024 ** 2), chromium: browser.version() })
  for (const n of threads) {
    const page = await browser.newPage({ ...devices['Pixel 7'], serviceWorkers: 'block' })
    const host = n ? hostProcess(n) : null
    try {
      if (host) await page.exposeFunction('runHost', host.run)
      await page.route('**/*', route => route.request().url().startsWith(url) ? route.continue() : route.abort())
      await page.goto(url)
      await page.evaluate(async () => {
        window.measure = (await import('/tests/android/benchmark-browser.mjs')).measure
      })
      let first = true
      for (let i = 0; i < repeat; i++) for (const sample of cases) {
        const result = await trial(page, cdp, host, sample)
        print({ sample, size: samples[sample], run: i + 1, engine: host ? 'jvm' : 'wasm', first, ...result })
        // 完整跑完对照。出现遗漏、文本错误、遮挡不全或意外回退时，自动化任务应失败。
        const { metrics: m, quality: q } = result
        if (q.exact !== q.targets || q.rectCovered !== q.targets || q.pngCovered !== q.targets ||
            q.repeatMatched !== q.repeatTotal || m.fallback !== (sample === 'empty') ||
            (host && (m.threads !== n || m.reused !== !first))) process.exitCode = 1
        first = false
      }
    } finally {
      await page.close()
      await host?.close()
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
