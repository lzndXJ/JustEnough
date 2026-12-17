<script setup lang="ts">
import { onMounted, shallowRef, ref } from 'vue'
import { Upload, FileImage, RotateCcw } from '@lucide/vue'
import { readImage } from './index.ts'
import { sampleOrder } from './sample.ts'
import type { SourceImage } from '../contracts/index.ts'
import Workspace from './Workspace.vue'

const image = shallowRef<SourceImage>()
const isSample = ref(false)
const loading = ref(false)
const dragging = ref(false)
const error = ref('')
const picker = ref<HTMLInputElement>()
const version = ref(0)
let request = 0

async function load(file?: File) {
  const current = ++request
  loading.value = true
  error.value = ''
  try {
    const source = await readImage(file ?? await sampleOrder())
    if (current === request) {
      image.value = source
      isSample.value = !file
      version.value++
    }
  } catch (cause) {
    if (current === request) error.value = cause instanceof Error ? cause.message : '图片加载失败。'
  } finally {
    if (current === request) loading.value = false
  }
}

function choose() {
  const file = picker.value?.files?.[0]
  if (file) void load(file)
  if (picker.value) picker.value.value = ''
}

function drop(event: DragEvent) {
  dragging.value = false
  const files = event.dataTransfer?.files
  if (files?.length === 1 && files[0]) void load(files[0])
  else error.value = '一次只能处理一张图片。'
}

onMounted(() => load())
</script>

<template>
  <section class="home" aria-label="截图处理" @dragover.prevent="dragging = true"
    @dragleave.self="dragging = false" @drop.prevent="drop">
    <div class="file-bar">
      <div class="file-info">
        <FileImage :size="21" />
        <h1>{{ image?.file.name ?? '选择图片' }}</h1>
        <span v-if="isSample" class="badge">示例</span>
        <span class="dimensions" v-if="image">{{ image.width }} × {{ image.height }}</span>
      </div>
      <input hidden type="file" accept="image/jpeg,image/png" ref="picker" @change="choose" />
      <button class="btn subtle" v-if="!isSample && image" @click="load()"><RotateCcw />载入示例</button>
      <button class="btn secondary" :disabled="loading" @click="picker?.click()"><Upload />导入图片</button>
    </div>
    <p class="feedback error" role="alert" v-if="error">{{ error }}</p>
    <Workspace v-if="image" :key="version" :image="image" :sample="isSample" />
    <div class="drop" v-if="dragging" @dragleave.prevent="dragging = false">松开以替换图片</div>
  </section>
</template>
