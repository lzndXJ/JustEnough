import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 本地页面和同源 Worker 可使用多线程 WASM。其他部署未开启跨源隔离时仍可单线程运行。
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

export default defineConfig({
  plugins: [vue()],
  build: { target: 'chrome90' },
  server: { host: '127.0.0.1', headers },
  preview: { host: '127.0.0.1', headers },
})
