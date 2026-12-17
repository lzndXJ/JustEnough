<script setup lang="ts">
import { ref } from 'vue'
import { CircleHelp, ShieldCheck, X } from '@lucide/vue'

const help = ref<HTMLDialogElement>()
</script>

<template>
  <header class="site-head">
    <div class="container header-inner">
      <RouterLink class="brand" to="/"><img src="/mark.svg" alt="" width="35" height="35">JustEnough</RouterLink>
      <nav aria-label="主导航">
        <RouterLink to="/">截图处理</RouterLink>
        <RouterLink to="/demo/after-sales">模拟售后</RouterLink>
      </nav>
      <div class="privacy"><ShieldCheck :size="17" />仅在本机处理</div>
      <button type="button" class="help" @click="help?.showModal()"><CircleHelp :size="18" />使用说明</button>
    </div>
  </header>
  <main class="container"><RouterView /></main>
  <dialog class="dialog help-dialog" ref="help" aria-labelledby="help-title">
    <div class="dialog-head">
      <h2 id="help-title">如何处理一张截图</h2>
      <button class="icon" aria-label="关闭说明" @click="help?.close()"><X /></button>
    </div>
    <ol>
      <li>使用虚构订单体验字段建议，或导入自己的 PNG、JPEG 图片。当前只有示例图带预设字段，暂未接入 OCR。</li>
      <li>选择用途后，勾选要遮挡的字段。也可以直接在图上拖动画框，点击撤销可退回上一步。</li>
      <li>检查预览文件，确认没有遗漏再下载。模拟售后页只把确认后的副本加入附件栏，由你另行提交。</li>
    </ol>
    <p>图片只在当前页面处理。更换图片、离开页面或刷新会清空本次编辑。</p>
  </dialog>
</template>
