<script setup lang="ts">
import { nextTick, onUnmounted, ref, shallowRef } from 'vue'
import { ArrowLeft, Check, Download, Headphones, Megaphone, PencilLine, Users, X } from '@lucide/vue'
import type { ConfirmedFile, Edits, Purpose, SourceImage } from '../contracts/index.ts'
import { Editor } from '../editor/index.ts'
import { sampleRecognizer } from '../ocr/index.ts'
import { basicRules } from '../rules/index.ts'
import { download, renderAndVerify, type Preview } from '../output/index.ts'
import { createSession } from './index.ts'

const props = defineProps<{
  image: SourceImage
  sample: boolean
  embedded?: boolean
  initialPurpose?: Purpose
}>()
const emit = defineEmits<{ attach: [file: ConfirmedFile] }>()
const purposes = [
  { id: 'public_post', label: '公开晒单', icon: Megaphone },
  { id: 'recommend', label: '推荐朋友', icon: Users },
  { id: 'customer_support', label: '联系客服', icon: Headphones },
  { id: 'custom', label: '自己选择', icon: PencilLine },
] as const
const session = createSession(props.image, props.initialPurpose ?? 'public_post', {
  rules: basicRules, renderAndVerify,
  ...(props.sample ? { recognizer: sampleRecognizer(props.image.file) } : {}),
})
const state = shallowRef(session.editorProps())
const message = ref('')
const busy = ref(false)
const modal = ref<HTMLDialogElement>()
const preview = shallowRef<Preview>()
const previewUrl = ref('')
let closed = false

function update(edits: Edits) {
  message.value = ''
  session.update(edits)
  state.value = session.editorProps()
}

function changePurpose(purpose: Purpose) {
  message.value = ''
  session.changePurpose(purpose)
  state.value = session.editorProps()
}

async function recognize() {
  const done = session.recognize()
  state.value = session.editorProps()
  await done
  if (closed) return
  state.value = session.editorProps()
  if (props.sample) {
    // 示例打开的是一个已编辑的样本。外部图片不会继承任何框选或识别结果。
    update({ ...state.value.edits, choices: [
      { fieldId: 'phone', visibility: 'hidden' },
      { fieldId: 'address', visibility: 'hidden' },
    ] })
  }
}

function clearPreview() {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
  preview.value = undefined
}

function back() {
  modal.value?.close()
  session.backToEdit()
  clearPreview()
}

async function showPreview() {
  if (busy.value) return
  message.value = ''
  busy.value = true
  try {
    const result = await session.preview()
    if (closed) return
    preview.value = result
    previewUrl.value = URL.createObjectURL(result.file)
    await nextTick()
    modal.value?.showModal()
  } catch (error) {
    message.value = error instanceof Error && error.message === 'EMPTY_MASKS'
      ? '请先在图上拖动画框，或勾选要遮挡的字段。' : '预览已失效或图片生成失败，请重新预览。'
  } finally {
    busy.value = false
  }
}

function confirm() {
  if (!preview.value) return
  try {
    const file = session.confirm(preview.value)
    modal.value?.close()
    clearPreview()
    if (props.embedded) emit('attach', file)
    else {
      download(file)
      message.value = '已发起下载，请在浏览器中查看。'
    }
  } catch {
    back()
    message.value = '文件已失效，请重新预览。'
  }
}

void recognize()
onUnmounted(() => {
  closed = true
  session.close()
  clearPreview()
})
</script>

<template>
  <Editor v-bind="state" :sample="sample" :busy="busy" :message="message" @update:edits="update" @preview="showPreview">
    <template #purpose>
      <h2>分享用途</h2>
      <div class="purposes" role="group" aria-label="分享用途">
        <button v-for="item in purposes" :key="item.id" :aria-pressed="state.purpose === item.id"
          @click="changePurpose(item.id)"><component :is="item.icon" />{{ item.label }}</button>
      </div>
    </template>
  </Editor>
  <dialog class="dialog preview-dialog" ref="modal" @cancel.prevent="back" aria-label="预览处理结果">
    <div class="dialog-head">
      <h2>预览处理结果</h2>
      <button aria-label="关闭预览" class="icon" @click="back"><X /></button>
    </div>
    <img v-if="previewUrl" :src="previewUrl" alt="即将交付的处理副本" />
    <p>请检查姓名、电话、地址等信息是否已完整遮挡。</p>
    <div class="dialog-actions">
      <button class="btn secondary" @click="back"><ArrowLeft />返回修改</button>
      <button class="btn primary" @click="confirm">
        <template v-if="embedded"><Check />确认使用副本</template>
        <template v-else><Download />确认并下载</template>
      </button>
    </div>
  </dialog>
</template>
