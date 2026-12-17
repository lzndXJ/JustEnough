<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { CircleAlert, FileImage, ImagePlus, LoaderCircle, RotateCcw, X } from '@lucide/vue'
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
const version = ref(0)
const dirty = ref(false)
const loading = ref(false)
const rendering = ref(false)
const error = ref('')
let disposed = false

function useImage(next: Selection) {
  current.value = next
  version.value++
  dirty.value = false
}

function replace(confirmed: boolean) {
  replaceDialog.value?.close()
  if (confirmed && pending.value) useImage(pending.value)
  pending.value = undefined
}

async function load(file?: File) {
  if (loading.value || rendering.value || pending.value) return
  const opener = document.activeElement
  loading.value = true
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
    loading.value = false
  }
  await nextTick()
  if (disposed) return
  if (opener instanceof HTMLButtonElement && document.activeElement === document.body) {
    opener.focus({ preventScroll: true })
  }
  if (pending.value) replaceDialog.value?.showModal()
}

onMounted(() => load())
onBeforeUnmount(() => { disposed = true })
</script>

<template>
  <section class="home" aria-label="截图处理">
    <div class="file-bar">
      <div class="file-info">
        <span class="file-symbol"><FileImage /></span>
        <div class="file-copy">
          <div class="file-name">
            <h1 :title="current?.source.file.name">{{ current?.source.file.name ?? '截图处理' }}</h1>
            <span v-if="current?.sample" class="badge">示例</span>
          </div>
          <p v-if="current" class="dimensions">
            {{ current.source.width }} × {{ current.source.height }} px <span>·</span> {{ fileSize(current.source.file) }}
          </p>
        </div>
      </div>
      <span v-if="current?.sample" class="import-tip">支持拖入或粘贴图片</span>
      <button v-if="current && !current.sample" class="btn subtle reset" aria-label="载入示例"
        :disabled="loading || rendering" @click="load()"><RotateCcw /><span>载入示例</span></button>
      <ImagePicker :label="current && !current.sample ? '更换图片' : '导入图片'" :loading="loading"
        :disabled="rendering" @select="load" @error="error = $event" />
    </div>
    <div v-if="error" class="alert" role="alert">
      <CircleAlert /><span>{{ error }}</span>
      <button class="icon" aria-label="关闭提示" @click="error = ''"><X /></button>
    </div>
    <div v-if="current" :inert="loading">
      <Workspace :key="version" :image="current.source" :sample="current.sample" @change="dirty = true"
        @downloaded="dirty = false" @rendering="rendering = $event" />
    </div>
    <div v-else class="empty" role="status">
      <template v-if="loading"><LoaderCircle class="spin" />正在载入示例订单…</template>
      <template v-else>
        <ImagePlus />拖入或粘贴一张 JPEG 或 PNG 图片
        <button class="btn secondary" @click="load()"><RotateCcw />重新载入示例</button>
      </template>
    </div>
  </section>
  <dialog class="dialog replace-dialog" ref="replaceDialog" aria-labelledby="replace-title"
    @cancel.prevent="replace(false)">
    <div class="dialog-head">
      <h2 id="replace-title">更换当前图片？</h2>
      <button class="icon" aria-label="取消换图" @click="replace(false)"><X /></button>
    </div>
    <p>更换为「{{ pending?.source.file.name }}」后，当前图片的遮挡和编辑记录将被清空。</p>
    <div class="dialog-actions">
      <button class="btn secondary" autofocus @click="replace(false)">保留当前编辑</button>
      <button class="btn primary" @click="replace(true)">确认更换</button>
    </div>
  </dialog>
</template>
