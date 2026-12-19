// 构建 Microsoft Edge（Manifest V3）本地加载扩展包至 dist-extension/。
import { cp, mkdir, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const outDir = resolve(root, 'dist-extension')

// 1. 同步本地 OCR 静态资产（Tesseract + PaddleOCR Worker + ORT WASM）
execFileSync(process.execPath, [resolve(root, 'src/ocr/prepare-assets.mjs')], {
  cwd: root,
  stdio: 'inherit',
})

// 2. 清空旧扩展产物目录
await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })

// 3. 构建扩展 HTML 页面（编辑器独立页、工具栏 Popup、内置兜底测试页）
await build({
  root,
  configFile: false,
  base: './',
  publicDir: false,
  plugins: [vue()],
  build: {
    outDir,
    emptyOutDir: false,
    target: 'es2022',
    rollupOptions: {
      input: {
        editor: resolve(root, 'extension/editor/index.html'),
        popup: resolve(root, 'extension/popup/index.html'),
        demo: resolve(root, 'extension/demo/index.html'),
      },
    },
  },
})

// 4. 构建 Content Script 单文件 IIFE（MV3 静态内容脚本不直接支持顶层 ES import）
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

// 5. 构建 Background Service Worker（MV3 支持 type: "module" 单文件 ESM）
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

// 6. 拷贝 manifest.json、图标、品牌标识与本地 OCR 运行时资源
await cp(resolve(root, 'extension/manifest.json'), resolve(outDir, 'manifest.json'))
await cp(resolve(root, 'extension/icons'), resolve(outDir, 'icons'), { recursive: true })
await cp(resolve(root, 'public/mark.svg'), resolve(outDir, 'mark.svg'))
await cp(resolve(root, 'public/ocr-runtime'), resolve(outDir, 'ocr-runtime'), { recursive: true })

console.log('\n[JustEnough Edge 扩展] 构建完成：' + outDir)
