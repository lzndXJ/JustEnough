// 手动执行。只把图片交给本机无头浏览器，不输出路径、OCR 正文、字段值或异常正文。
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const directory = process.argv[2] || 'figures'
const files = (await readdir(directory)).filter(name => /\.(?:jpe?g|png)$/i.test(name)).sort()
if (!files.length) throw new Error('未找到 JPEG 或 PNG 文件')
const executablePath = process.env.CHROMIUM_PATH || [
  chromium.executablePath(),
  process.env['ProgramFiles(x86)'] + '/Microsoft/Edge/Application/msedge.exe',
  process.env.ProgramFiles + '/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync)
if (!executablePath || !existsSync(executablePath)) {
  throw new Error('未找到 Chromium、Chrome 或 Edge。请设置 CHROMIUM_PATH 或运行 npx playwright-core install chromium。')
}
const server = await createServer({ logLevel: 'silent', server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } })
let browser
try {
  await server.listen()
  const url = server.resolvedUrls.local[0]
  browser = await chromium.launch({ executablePath })
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.route('**/*', route => {
    const request = route.request()
    return request.url().startsWith(url) && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort()
  })
  await page.goto(url)
  for (const [index, name] of files.entries()) {
    const buffer = await readFile(join(directory, name))
    const results = await page.evaluate(async base64 => {
      const { readImage } = await import('/src/app/readImage.ts')
      const { tesseractRecognizer } = await import('/src/ocr/local.ts')
      const { paddleWords } = await import('/src/ocr/paddle.ts')
      const { layoutLines } = await import('/src/ocr/layout.ts')
      const { extractFields } = await import('/src/ocr/index.ts')
      const { getFieldMasks } = await import('/src/rules/index.ts')
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
      const png = bytes[0] === 137
      const image = await readImage(new File([bytes], png ? 'input.png' : 'input.jpg',
        { type: png ? 'image/png' : 'image/jpeg' }))
      const signal = new AbortController().signal
      const engines = {
        Tesseract: () => tesseractRecognizer.recognize(image, signal),
        PaddleOCR: async () => extractFields(layoutLines(await paddleWords(image, signal)), image),
      }
      const rows = []
      for (const [engine, run] of Object.entries(engines)) {
        const start = performance.now()
        try {
          const fields = await run()
          const located = fields.filter(f => getFieldMasks(f))
          rows.push({ engine, ms: Math.round(performance.now() - start), candidates: fields.length,
            located: located.length, types: [...new Set(located.map(f => f.kind))].sort().join(',') })
        } catch {
          rows.push({ engine, failed: true })
        }
      }
      return rows
    }, buffer.toString('base64')).catch(() => [{ failed: true }])
    for (const row of results) {
      console.log({ image: index + 1, ...row })
      if (row.failed) process.exitCode = 1
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
