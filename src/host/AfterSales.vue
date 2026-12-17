<script setup lang="ts">
import { ref, shallowRef, nextTick, onBeforeUnmount } from 'vue'
import { Check, ImagePlus, Paperclip, X, ShoppingBag, CircleCheck } from '@lucide/vue'
import { createJustEnough, type OpenResult } from './index.ts'
import { readImage } from '../app/index.ts'
import { sampleOrder } from '../app/sample.ts'
import Workspace from '../app/Workspace.vue'
import type { ConfirmedFile, SourceImage } from '../contracts/index.ts'

const source = shallowRef<SourceImage>()
const attachment = shallowRef<ConfirmedFile>()
const thumbnail = ref('')
const dialog = ref<HTMLDialogElement>()
const sample = ref(false)
const picker = ref<HTMLInputElement>()
const status = ref('')
const description = ref('耳机左侧偶尔没有声音，申请售后检测。')
const loading = ref(false)
const submitted = ref(false)
let settle: ((result: OpenResult) => void) | undefined
let disposed = false

const justEnough = createJustEnough(async ({ image }) => {
  try {
    const checked = await readImage(image)
    if (disposed) return { status: 'cancelled' }
    source.value = checked
  } catch {
    return { status: 'error', code: 'INVALID_IMAGE', message: '图片读取失败' }
  }
  return new Promise<OpenResult>(resolve => {
    settle = resolve
    void nextTick(() => dialog.value?.showModal())
  })
})

function finish(result: OpenResult) {
  dialog.value?.close()
  source.value = undefined
  settle?.(result)
  settle = undefined
}

function remove() {
  if (thumbnail.value) URL.revokeObjectURL(thumbnail.value)
  thumbnail.value = ''
  attachment.value = undefined
  submitted.value = false
}

async function add(localFile?: File) {
  if (loading.value) return
  loading.value = true
  status.value = ''
  sample.value = !localFile
  try {
    const result = await justEnough.open({
      image: localFile ?? await sampleOrder(), suggestedPurpose: 'customer_support',
    })
    if (disposed) return
    if (result.status === 'confirmed') {
      remove()
      attachment.value = result.file
      thumbnail.value = URL.createObjectURL(result.file)
    } else if (result.status === 'error') status.value = result.message
  } catch {
    status.value = '无法打开图片，请重试。'
  } finally {
    loading.value = false
  }
}

function choose() {
  const file = picker.value?.files?.[0]
  if (file) void add(file)
  if (picker.value) picker.value.value = ''
}

onBeforeUnmount(() => {
  disposed = true
  finish({ status: 'cancelled' })
  remove()
})
</script>

<template>
  <section class="service">
    <div class="service-heading">
      <ShoppingBag />
      <h1>申请售后服务</h1>
      <span class="badge">本地模拟</span>
    </div>
    <p class="muted">H7 无线降噪耳机 · 订单 JE202612081036</p>
    <label for="reason">问题描述</label>
    <textarea id="reason" v-model="description" rows="3" @input="submitted = false"></textarea>
    <h2>凭证附件</h2>
    <p class="muted">先处理截图，再将确认后的副本加入附件。模拟提交不会发送数据。</p>
    <div class="attachment" v-if="attachment">
      <img :src="thumbnail" alt="已确认的副本" />
      <span><Check />{{ attachment.name }}</span>
      <button class="icon" aria-label="移除附件" @click="remove"><X /></button>
    </div>
    <input hidden type="file" accept="image/jpeg,image/png" ref="picker" @change="choose" />
    <div class="attachment-actions">
      <button class="btn secondary" :disabled="loading" @click="picker?.click()">
        <ImagePlus />{{ attachment ? '替换图片' : '添加图片' }}
      </button>
      <button class="btn subtle" :disabled="loading" @click="add()"><Paperclip />使用示例订单</button>
    </div>
    <p v-if="status" class="feedback error" role="alert">{{ status }}</p>
    <button class="btn primary action" :disabled="!attachment || !description.trim() || submitted" @click="submitted = true">
      <CircleCheck v-if="submitted" />{{ submitted ? '已完成模拟提交' : '模拟提交申请' }}
    </button>
  </section>
  <dialog class="dialog embedded" ref="dialog" aria-label="处理售后凭证" @cancel.prevent="finish({ status: 'cancelled' })">
    <div class="dialog-head">
      <h2>处理售后凭证</h2>
      <button class="icon" aria-label="取消处理" @click="finish({ status: 'cancelled' })"><X /></button>
    </div>
    <Workspace v-if="source" :image="source" :sample="sample" embedded initial-purpose="customer_support"
      @attach="file => finish({ status: 'confirmed', file })" />
  </dialog>
</template>
