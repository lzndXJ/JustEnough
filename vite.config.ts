import { defineConfig, type ViteDevServer } from 'vite'
import vue from '@vitejs/plugin-vue'

// 本地页面和同源 Worker 可使用多线程 WASM。其他部署未开启跨源隔离时仍可单线程运行。
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

// Vite 静态资源命中 ETag 时会在应用 headers 前返回 304。
// 提前写入隔离策略，避免 WebKit 在再次识别时拒绝加载缓存的 Worker。
function keepOcrHeaders({ middlewares }: Pick<ViteDevServer, 'middlewares'>) {
  middlewares.use('/ocr-runtime', (_req, res, next) => {
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value)
    next()
  })
}

export default defineConfig({
  plugins: [vue(), {
    name: 'ocr-worker-headers',
    configureServer: keepOcrHeaders,
    configurePreviewServer: keepOcrHeaders,
  }],
  build: { target: 'chrome90' },
  server: { host: '127.0.0.1', headers },
  preview: { host: '127.0.0.1', headers },
})
