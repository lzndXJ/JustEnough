<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, shallowRef } from 'vue'
import { CircleAlert, CircleCheck, Eye, ImagePlus, Paperclip, ShieldCheck, Trash2, X } from '@lucide/vue'
import type { ConfirmedFile, SourceImage } from '../contracts/index.ts'
import { createJustEnough, type OpenResult } from './index.ts'
import { readImage } from '../app/index.ts'
import { CopyPreview, fileSize, headphones, ImagePicker, sampleOrder, Workspace } from '../app/ui/index.ts'

const source = shallowRef<SourceImage>()
const attachment = shallowRef<ConfirmedFile>()
const thumbnail = ref('')
const dialog = ref<HTMLDialogElement>()
const sample = ref(false)
const reviewing = ref(false)
const error = ref('')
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
  } catch (cause) {
    // 仅在本页显示读图提示，宿主接口仍返回统一的错误信息。
    if (cause instanceof Error) error.value = cause.message
    return { status: 'error', code: 'INVALID_IMAGE', message: '图片读取失败' }
  }
  try {
    await nextTick()
    if (disposed || !dialog.value) return { status: 'cancelled' }
    dialog.value.showModal()
    return await new Promise<OpenResult>(resolve => { settle = resolve })
  } finally {
    source.value = undefined
    settle = undefined
  }
})

function finish(result: OpenResult) {
  dialog.value?.close()
  settle?.(result)
}

function remove() {
  if (thumbnail.value) URL.revokeObjectURL(thumbnail.value)
  thumbnail.value = ''
  attachment.value = undefined
  submitted.value = false
  error.value = ''
}

async function add(localFile?: File) {
  if (loading.value) return
  const opener = document.activeElement
  loading.value = true
  error.value = ''
  sample.value = !localFile
  try {
    const result = await justEnough.open({
      image: localFile ?? await sampleOrder(), suggestedPurpose: 'customer_support',
    })
    if (disposed) return
    if (result.status === 'confirmed') {
      const url = URL.createObjectURL(result.file)
      remove()
      attachment.value = result.file
      thumbnail.value = url
    } else if (result.status === 'error' && !error.value) error.value = result.message
  } catch {
    error.value = '无法添加图片，请重试。'
  } finally {
    loading.value = false
    if (!disposed && opener instanceof HTMLButtonElement) {
      await nextTick()
      opener.focus({ preventScroll: true })
    }
  }
}

function submit() {
  if (attachment.value && description.value.trim() && !loading.value) submitted.value = true
}

function reviewError() {
  reviewing.value = false
  error.value = '无法查看副本，请重新添加图片。'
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
      <h1>申请售后服务</h1><span class="badge">本地模拟</span>
    </div>
    <div class="service-grid">
      <section class="order-card" aria-label="订单信息">
        <img :src="headphones" width="260" height="260" alt="曜石黑头戴式耳机" />
        <div>
          <h2>H7 无线降噪耳机</h2>
          <p class="muted">曜石黑 · 头戴式 · 1 件</p>
          <strong>¥649.00</strong>
        </div>
        <p class="order-id"><span>订单编号</span> JE202612081036</p>
      </section>
      <form class="service-form" @submit.prevent="submit">
        <label for="reason">问题描述</label>
        <textarea id="reason" v-model="description" rows="3" required placeholder="请描述遇到的问题和售后需求"
          @input="submitted = false"></textarea>
        <p v-if="!description.trim()" class="validation" role="status">请填写问题描述。</p>
        <h2>凭证附件</h2>
        <p class="muted">先遮挡截图里的隐私信息，确认后将副本加入附件。</p>
        <div class="attachment" :class="{ filled: attachment }">
          <div v-if="attachment" class="attached">
            <button type="button" class="thumbnail" aria-label="查看附件" @click="reviewing = true">
              <img :src="thumbnail" alt="" /><Eye />
            </button>
            <div class="attachment-name">
              <strong>{{ attachment.name }}</strong>
              <p class="muted">{{ fileSize(attachment) }} · 已确认副本</p>
            </div>
            <button type="button" class="icon remove" :disabled="loading" aria-label="移除附件" @click="remove">
              <Trash2 />
            </button>
          </div>
          <div v-else class="attachment-empty">
            <ImagePlus />
            <p>拖入或粘贴一张截图</p>
            <p class="muted">JPEG 或 PNG，最大 15 MB</p>
          </div>
          <div class="attachment-actions">
            <ImagePicker :label="attachment ? '替换图片' : '添加图片'" :loading="loading && !source"
              :disabled="loading" @select="add" @error="error = $event" />
            <button class="btn subtle" type="button" :disabled="loading" @click="add()">
              <Paperclip />使用示例订单
            </button>
          </div>
        </div>
        <div v-if="error" class="alert" role="alert">
          <CircleAlert /><span>{{ error }}</span>
          <button type="button" class="icon" aria-label="关闭提示" @click="error = ''"><X /></button>
        </div>
        <div class="submit-area">
          <p class="muted" role="status">
            <template v-if="submitted"><CircleCheck />模拟提交已完成，未发送任何数据。</template>
            <template v-else><ShieldCheck />仅在本机模拟，不会发送数据。</template>
          </p>
          <button type="submit" class="btn primary action" :disabled="!attachment || !description.trim() || submitted || loading">
            <CircleCheck v-if="submitted" />{{ submitted ? '已完成模拟提交' : '模拟提交申请' }}
          </button>
        </div>
      </form>
    </div>
  </section>
  <dialog class="dialog embedded" ref="dialog" aria-labelledby="edit-title" @cancel.prevent="finish({ status: 'cancelled' })">
    <div class="dialog-head">
      <h2 id="edit-title">处理售后凭证</h2>
      <button class="icon" aria-label="取消处理" @click="finish({ status: 'cancelled' })"><X /></button>
    </div>
    <Workspace v-if="source" :image="source" :sample="sample" embedded initial-purpose="customer_support"
      @attach="file => finish({ status: 'confirmed', file })" />
  </dialog>
  <CopyPreview v-if="reviewing && attachment" :file="attachment" mode="review"
    @cancel="reviewing = false" @error="reviewError" />
</template>
