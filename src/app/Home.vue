<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { CircleAlert, ImagePlus, LoaderCircle, RotateCcw, X } from '@lucide/vue'
import type { SourceImage } from '../contracts/index.ts'
import { readImage } from './index.ts'
import { fileSize, ImagePicker, sampleOrder, Workspace } from './ui/index.ts'

interface Selection {
  source: SourceImage
  sample: boolean
}

const current = shallowRef<Selection>()
const pending = shallowRef<Selection>()
const replaceDialog = ref<HTMLDialogElement>()
const resolveLeave = shallowRef<(confirmed: boolean) => void>()
const version = ref(0)
const dirty = ref(false)
const loading = ref(false)
const showLoading = ref(false)
let loadingTimer: number | undefined
const rendering = ref(false)
const error = ref('')
let disposed = false

function useImage(next: Selection) {
  current.value = next
  version.value++
  dirty.value = false
}

function decide(confirmed: boolean) {
  replaceDialog.value?.close()
  if (resolveLeave.value) {
    resolveLeave.value(confirmed)
    resolveLeave.value = undefined
    return
  }
  if (confirmed && pending.value) useImage(pending.value)
  pending.value = undefined
}

onBeforeRouteLeave(async () => {
  if (!dirty.value) return true
  if (pending.value || resolveLeave.value || loading.value || !replaceDialog.value) return false
  const decision = new Promise<boolean>(resolve => { resolveLeave.value = resolve })
  await nextTick()
  replaceDialog.value?.showModal()
  return decision
})

async function load(file?: File) {
  if (loading.value || rendering.value || pending.value || resolveLeave.value) return
  const opener = document.activeElement
  loading.value = true
  loadingTimer = window.setTimeout(() => { showLoading.value = true }, 180)
  error.value = ''
  try {
    const source = await readImage(file ?? await sampleOrder())
    if (disposed) return
    const next = { source, sample: !file }
    // 先验证新图片，读取失败或取消替换都不销毁旧会话。
    if (dirty.value) pending.value = next
    else useImage(next)
  } catch (cause) {
    error.value = file && cause instanceof Error ? cause.message : '示例订单加载失败，请重试或导入自己的图片。'
  } finally {
    window.clearTimeout(loadingTimer)
    showLoading.value = loading.value = false
  }
  await nextTick()
  if (disposed) return
  if (opener instanceof HTMLButtonElement && document.activeElement === document.body) {
    opener.focus({ preventScroll: true })
  }
  if (pending.value) replaceDialog.value?.showModal()
}

function warnBeforeLeaving(event: BeforeUnloadEvent) {
  if (dirty.value) {
    event.preventDefault()
    event.returnValue = true
  }
}
onMounted(() => {
  window.addEventListener('beforeunload', warnBeforeLeaving)
  void load()
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', warnBeforeLeaving)
  window.clearTimeout(loadingTimer)
  disposed = true
  resolveLeave.value?.(false)
})
</script>

<template>
  <section class="home" aria-label="截图处理">
    <div class="file-bar">
      <div class="file-info">
        <h1 :title="current && [current.source.file.name, current.source.width + ' × ' + current.source.height + ' px', fileSize(current.source.file)].join(' · ')">{{ current?.source.file.name ?? '截图处理' }}</h1>
        <p v-if="current && !current.sample" class="dimensions">
          <span>{{ current.source.width }} × {{ current.source.height }} px</span>
          <span class="sep" aria-hidden="true">/</span>
          <span>{{ fileSize(current.source.file) }}</span>
        </p>
      </div>
      <div class="file-actions">
        <button v-if="current && !current.sample" type="button" class="btn subtle reset" aria-label="载入示例" title="载入示例"
          :disabled="loading || rendering" @click="load()"><RotateCcw /></button>
        <ImagePicker :label="current && !current.sample ? '更换图片' : '选择图片'" :loading="showLoading"
          :disabled="rendering || loading" @select="load" @error="error = $event" />
      </div>
    </div>
    <div v-if="error" class="alert" role="alert">
      <CircleAlert /><span>{{ error }}</span>
      <button type="button" class="icon" aria-label="关闭提示" @click="error = ''"><X /></button>
    </div>
    <div v-if="current" :inert="loading">
      <Workspace :key="version" :image="current.source" :sample="current.sample" @change="dirty = $event"
        @rendering="rendering = $event" />
    </div>
    <div v-else class="empty" role="status">
      <template v-if="showLoading"><LoaderCircle class="spin" />正在载入示例订单…</template>
      <template v-else-if="!loading">
        <ImagePlus />拖入或粘贴一张 JPEG 或 PNG 图片
        <button type="button" class="btn secondary" @click="load()"><RotateCcw />重新载入示例</button>
      </template>
    </div>
  </section>
  <dialog class="dialog replace-dialog" ref="replaceDialog" aria-labelledby="replace-title" aria-describedby="replace-description"
    @cancel.prevent="decide(false)">
    <div class="dialog-head">
      <h2 id="replace-title">{{ resolveLeave ? '离开截图处理页？' : '更换当前图片？' }}</h2>
      <button type="button" class="icon" :aria-label="resolveLeave ? '取消离开' : '取消换图'" @click="decide(false)"><X /></button>
    </div>
    <p id="replace-description">
      <template v-if="resolveLeave">当前修改还没有下载，离开后会清空编辑记录。</template>
      <template v-else>更换为「{{ pending?.source.file.name }}」后，当前图片的遮挡和编辑记录将被清空。</template>
    </p>
    <div class="dialog-actions">
      <button type="button" class="btn primary" autofocus @click="decide(false)">继续编辑</button>
      <button type="button" class="btn secondary discard" @click="decide(true)">{{ resolveLeave ? '放弃并离开' : '确认更换' }}</button>
    </div>
  </dialog>
</template>
