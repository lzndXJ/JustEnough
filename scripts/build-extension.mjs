// 构建 Microsoft Edge（Manifest V3）本地加载扩展包至 dist-extension/。
import { cp, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import { copyTesseractAssets } from '../src/ocr/tesseract-assets.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const outDir = resolve(root, 'dist-extension')

// 1. 从锁定依赖直接准备扩展使用的识别资源
await rm(outDir, { recursive: true, force: true })
await copyTesseractAssets(resolve(outDir, 'ocr-runtime'))

// 2. 构建扩展 HTML 页面（编辑器独立页、工具栏 Popup）
await build({
  root,
  configFile: false,
  mode: 'extension',
  base: './',
  publicDir: false,
  plugins: [vue()],
  build: {
    outDir,
    emptyOutDir: false,
    target: 'es2022',
    rollupOptions: {
      // 扩展模式会裁掉 Paddle 分支。禁止 Vite 在裁剪前额外生成 SDK 的 Worker 和 WASM。
      external: ['@paddleocr/paddleocr-js'],
      input: {
        editor: resolve(root, 'extension/editor/index.html'),
        popup: resolve(root, 'extension/popup/index.html'),
      },
    },
  },
})

// 3. 构建 Content Script 单文件 IIFE（MV3 静态内容脚本不直接支持顶层 ES import）
const contentEntries = [
  { name: 'JustEnoughIntercept', entry: 'extension/content/intercept.ts', fileName: 'content/intercept.js' },
  { name: 'JustEnoughDetachedHook', entry: 'extension/content/detached-hook.ts', fileName: 'content/detached-hook.js' },
]

for (const item of contentEntries) {
  await build({
    root,
    configFile: false,
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: false,
      target: 'es2022',
      lib: {
        entry: resolve(root, item.entry),
        name: item.name,
        formats: ['iife'],
        fileName: () => item.fileName,
      },
      rollupOptions: {
        output: {
          extend: true,
        },
      },
    },
  })
}

// 4. 构建 Background Service Worker（MV3 支持 type: "module" 单文件 ESM）
await build({
  root,
  configFile: false,
  publicDir: false,
  build: {
    outDir,
    emptyOutDir: false,
    target: 'es2022',
    lib: {
      entry: resolve(root, 'extension/background.ts'),
      formats: ['es'],
      fileName: () => 'background.js',
    },
  },
})

// 5. 拷贝 manifest.json、图标与品牌标识
await cp(resolve(root, 'extension/manifest.json'), resolve(outDir, 'manifest.json'))
await cp(resolve(root, 'extension/icons'), resolve(outDir, 'icons'), { recursive: true })
await cp(resolve(root, 'public/mark.svg'), resolve(outDir, 'mark.svg'))

console.log('\n[JustEnough Edge 扩展] 构建完成：' + outDir)
