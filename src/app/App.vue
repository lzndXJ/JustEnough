<script setup lang="ts">
import { ref, watchEffect } from 'vue'
import {
  CircleHelp, Headset, ImagePlus, Moon, Scan, ShieldCheck, SquareDashed, Sun, X,
} from '@lucide/vue'

const help = ref<HTMLDialogElement>()
const dark = ref(false)

watchEffect(() => {
  document.documentElement.dataset.theme = dark.value ? 'dark' : 'light'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark.value ? '#151620' : '#ffffff')
})
</script>

<template>
  <a href="#content" class="skip">跳到主要内容</a>
  <header class="site-head">
    <div class="container header-inner">
      <RouterLink class="brand" to="/"><img src="/mark.svg" alt="" width="36" height="36">JustEnough</RouterLink>
      <nav aria-label="主导航">
        <RouterLink to="/"><Scan />截图处理</RouterLink>
        <RouterLink to="/demo/after-sales"><Headset />模拟售后</RouterLink>
      </nav>
      <div class="utilities">
        <span class="privacy"><ShieldCheck />仅在本机处理</span>
        <button type="button" class="help" aria-label="使用说明" @click="help?.showModal()">
          <CircleHelp /><span>使用说明</span>
        </button>
        <button class="icon" :aria-label="dark ? '切换浅色模式' : '切换深色模式'" @click="dark = !dark">
          <Sun v-if="dark" /><Moon v-else />
        </button>
      </div>
    </div>
  </header>
  <main class="container" id="content" tabindex="-1"><RouterView /></main>
  <dialog class="dialog help-dialog" ref="help" aria-labelledby="help-title">
    <div class="dialog-head">
      <h2 id="help-title">如何处理一张截图</h2>
      <button class="icon" aria-label="关闭说明" @click="help?.close()"><X /></button>
    </div>
    <ol class="steps">
      <li>
        <ImagePlus />
        <div>
          <h3>导入图片</h3>
          <p>在截图处理页选择、拖入或粘贴一张 JPEG 或 PNG 图片。文件最大 15 MB，长边不超过 12,000 像素，总像素不超过 1,200 万。</p>
        </div>
      </li>
      <li>
        <SquareDashed />
        <div>
          <h3>遮挡隐私信息</h3>
          <p>在图上拖动，框住要隐藏的内容。只有示例订单带预设字段，可按分享用途勾选。导入自己的截图时需要手动画框。</p>
        </div>
      </li>
      <li>
        <ShieldCheck />
        <div>
          <h3>核对并确认副本</h3>
          <p>预览时检查有无遗漏，再下载 PNG 副本。在模拟售后页，确认后副本会加入附件栏，仍需单独提交申请。</p>
        </div>
      </li>
    </ol>
    <p class="note">图片不会上传。换图、离开页面或刷新后，本次编辑会清空。</p>
  </dialog>
</template>
