<script setup lang="ts">
import { ref } from 'vue'
import { Download, ExternalLink, ShieldCheck } from '@lucide/vue'
import { sampleOrder } from '../../src/app/sample.ts'

const downloading = ref(false)
const tip = ref('')

async function downloadSample() {
  downloading.value = true
  tip.value = ''
  try {
    const file = await sampleOrder()
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    link.download = 'justenough-fictional-order.png'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 15_000)
    tip.value = '已下载虚构订单测试图（无任何真实个人隐私），可在演示页或目标网页选图测试。'
  } finally {
    downloading.value = false
  }
}

function openUrl(url: string) {
  window.open(url, '_blank', 'noopener')
}
</script>

<template>
  <main class="guide">
    <header class="hero">
      <ShieldCheck class="hero-icon" />
      <div>
        <h1>JustEnough Edge 本地演示指南</h1>
        <p>所有图片识别与遮挡处理均在 Edge 扩展隔离源本地完成，不抓包、不触碰网站后端接口。</p>
      </div>
    </header>

    <section class="panel">
      <h2>1. 准备虚构演示截图（强烈建议）</h2>
      <p>演示时切勿上传真实个人订单或登录态敏感截图。点击下方按钮可直接导出内置虚构订单 PNG 用于现场演示：</p>
      <div class="actions">
        <button type="button" class="btn primary" :disabled="downloading" @click="downloadSample">
          <Download class="btn-icon" />下载虚构订单测试图
        </button>
      </div>
      <p v-if="tip" class="tip" role="status">{{ tip }}</p>
    </section>

    <section class="panel">
      <h2>2. 在本地兜底演示页或目标网站验证拦截</h2>
      <p>在仓库目录运行 <code>npm run dev</code> 后，可打开以下本地页面直接体验三种常见上传框的自动拦截与 PNG 回填（<code>127.0.0.1</code> 已默认加入白名单）：</p>
      <div class="actions">
        <button type="button" class="btn secondary" @click="openUrl('http://127.0.0.1:5173/edge-demo.html')">
          <ExternalLink class="btn-icon" />打开多场景上传测试页
        </button>
        <button type="button" class="btn secondary" @click="openUrl('http://127.0.0.1:5173/demo/after-sales')">
          <ExternalLink class="btn-icon" />打开内置模拟售后页
        </button>
      </div>
      <p class="note">如需在任意第三方网站演示，请打开该网页后点击 Edge 工具栏中的 JustEnough 图标，一键点击「在此站点启用拦截」即可生效，无需刷新。</p>
    </section>

    <section class="panel">
      <h2>3. 演示边界提醒</h2>
      <ul>
        <li>仅适用于 PC 桌面端 Microsoft Edge（Chromium 120+），移动端原生 App 不支持浏览器扩展注入。</li>
        <li>若个别网站设置严格 <code>frame-src</code> CSP 阻断页内浮层，插件会自动切换为独立扩展弹窗窗口，确保流程可继续。</li>
        <li>取消或关闭弹窗时，原图不会填入上传框；仅当用户预览并确认后，才会将脱敏 PNG 副本写回。</li>
      </ul>
    </section>
  </main>
</template>

<style>
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Inter", "Microsoft YaHei", "PingFang SC", sans-serif;
  background: #f8f8f8;
  color: #161616;
  line-height: 1.6;
}
.guide { max-width: 780px; margin: 32px auto; padding: 0 20px 40px; display: flex; flex-direction: column; gap: 18px; }
.hero { display: flex; align-items: center; gap: 14px; }
.hero-icon { width: 36px; height: 36px; color: #16a34a; flex-shrink: 0; }
.hero h1 { margin: 0; font-size: 22px; }
.hero p { margin: 4px 0 0; color: #575757; font-size: 14px; }
.panel {
  background: #fff; border: 1px solid #e5e5e5; border-radius: 12px; padding: 20px;
}
.panel h2 { margin: 0 0 8px; font-size: 16px; }
.panel p, .panel li { font-size: 14px; color: #404040; }
.panel ul { margin: 8px 0 0; padding-left: 20px; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
.btn {
  display: inline-flex; align-items: center; gap: 6px; padding: 9px 14px;
  border-radius: 8px; font-size: 13px; font-weight: 500; cursor: pointer; border: 1px solid transparent;
}
.btn.primary { background: #161616; color: #fff; }
.btn.secondary { background: #f4f4f5; color: #161616; border-color: #d4d4d8; }
.btn-icon { width: 15px; height: 15px; }
.tip { margin-top: 10px; color: #15803d; font-weight: 500; }
.note { margin-top: 12px; font-size: 13px; color: #666; }
code { background: #f0f0f0; padding: 2px 6px; border-radius: 4px; font-size: 12px; }
</style>
