<script setup lang="ts">
import { ref, watchEffect } from 'vue'
import { CircleHelp, Moon, Sun, X } from '@lucide/vue'
import Home from './Home.vue'
import { androidPort } from './android.ts'

const android = androidPort()
const help = ref<HTMLDialogElement>()
const dark = ref(false)

// WebKit 可能把未处理的退格键当作页面后退。编辑器仍能用它删除选区。
function preventBackNavigation(event: KeyboardEvent) {
  const target = event.target
  if (!(target instanceof HTMLElement) || target.closest('input,textarea,select,[contenteditable]')) return
  if (target.closest('dialog[open], .workspace')) event.preventDefault()
}

watchEffect(() => {
  document.documentElement.dataset.theme = dark.value ? 'dark' : 'light'
  const background = getComputedStyle(document.documentElement).getPropertyValue('--page').trim()
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background)
})
</script>

<template>
  <a href="#content" class="skip">跳到主要内容</a>
  <div class="brand-backdrop" aria-hidden="true">
    <div class="brand-wm-stack">
      <span class="brand-wm-echo is-upper">JustEnough</span>
      <span class="brand-wm-echo is-main">JustEnough</span>
      <span class="brand-wm-echo is-lower">JustEnough</span>
    </div>
  </div>
  <header class="site-head">
    <div class="container header-inner">
      <span class="brand">JustEnough</span>
      <div class="utilities">
        <button type="button" class="help icon" aria-label="使用说明" title="使用说明" @click="help?.showModal()">
          <CircleHelp />
        </button>
        <button type="button" class="icon" :aria-label="dark ? '切换浅色模式' : '切换深色模式'" @click="dark = !dark">
          <Sun v-if="dark" /><Moon v-else />
        </button>
      </div>
    </div>
  </header>
  <main class="container" id="content" tabindex="-1" @keydown.backspace="preventBackNavigation"><Home /></main>
  <dialog class="dialog help-dialog" ref="help" @keydown.backspace.prevent aria-labelledby="help-title">
    <div class="dialog-head">
      <h2 id="help-title">使用说明</h2>
      <button type="button" class="icon" aria-label="关闭说明" @click="help?.close()"><X /></button>
    </div>
    <ol class="steps">
      <li>
        <div>
          <h3>导入图片</h3>
          <p>{{ android ? '从相册选图，或在相册分享一张 JPEG 或 PNG 给 JustEnough。' : '选择、拖入或粘贴一张 JPEG 或 PNG。' }}上限 15 MB、长边 12,000 像素、总计 1,200 万像素。</p>
        </div>
      </li>
      <li>
        <div>
          <h3>遮挡隐私信息</h3>
          <p>选「框选」后拖动添加遮挡框。点选后可移动、缩放或删除。手机可双指缩放图片。</p>
          <p>绿框内的内容在编辑时可见，预览和导出时会遮黑。切换分享用途会自动更新勾选，手动添加的遮挡会保留。请检查遗漏并用「框选」补充。</p>
          <p>Ctrl / ⌘ + Z 撤销，加 Shift 重做，也可用 Ctrl + Y。框选模式下聚焦画布按回车可添加遮挡框。方向键移动，加 Shift 调整大小，Esc 取消选中。</p>
        </div>
      </li>
      <li>
        <div>
          <h3>核对并确认副本</h3>
          <p>切换模式会保留两边的编辑，清空撤销和重做记录。卡片中手动隐藏或部分展示的字段会在原图中整项遮挡。卡片全文展示不会解除原图遮挡。</p>
          <p v-if="android">按住对比可查看原图。核对预览后，点「保存副本」存到相册的 JustEnough 文件夹，或点「确认并分享」选择接收应用。直接分享不会自动保存。</p>
          <p v-else>按住对比可查看原图。核对预览中的遮挡范围或信息卡内容后，确认下载 PNG 副本。</p>
        </div>
      </li>
    </ol>
    <p class="note">图片在本机处理。换图、离开或刷新会清空本次编辑。</p>
  </dialog>
</template>
