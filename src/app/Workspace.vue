<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, shallowRef } from 'vue'
import { Check, Expand, Headphones, Megaphone, Minimize, PencilLine, Users } from '@lucide/vue'
import type { ConfirmedFile, Edits, Purpose, SourceImage } from '../contracts/index.ts'
import { Editor } from '../editor/index.ts'
import { sampleRecognizer } from '../ocr/index.ts'
import { basicRules } from '../rules/index.ts'
import { download, renderAndVerify, type Preview } from '../output/index.ts'
import { createSession } from './index.ts'
import CopyPreview from './ui/CopyPreview.vue'

const props = defineProps<{
  image: SourceImage
  sample: boolean
  embedded?: boolean
  initialPurpose?: Purpose
}>()
const emit = defineEmits<{
  attach: [file: ConfirmedFile]
  change: []
  downloaded: []
  rendering: [active: boolean]
}>()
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
const preview = shallowRef<Preview>()
const tall = props.image.height > 1.6 * props.image.width
const wide = props.image.width > 2.3 * props.image.height
const expanded = ref(tall || wide)
let closed = false

function changed() {
  message.value = ''
  state.value = session.editorProps()
  emit('change')
}

function update(edits: Edits) {
  session.update(edits)
  changed()
}

function changePurpose(purpose: Purpose) {
  if (purpose === state.value.purpose) return
  session.changePurpose(purpose)
  changed()
}

async function recognize() {
  const done = session.recognize()
  state.value = session.editorProps()
  await done
  if (closed) return
  state.value = session.editorProps()
  if (props.sample && state.value.recognition === 'ready') {
    // 只有虚构样例预设两处遮挡，不计为用户尚未保存的编辑。
    session.update({ ...state.value.edits, choices: [
      { fieldId: 'phone', visibility: 'hidden' },
      { fieldId: 'address', visibility: 'hidden' },
    ] })
    state.value = session.editorProps()
  }
}

function back() {
  session.backToEdit()
  preview.value = undefined
}

function previewError() {
  back()
  message.value = '无法显示副本，编辑已保留。请重新预览。'
}

async function showPreview() {
  if (busy.value || preview.value) return
  const opener = document.activeElement
  let result: Preview | undefined
  message.value = ''
  busy.value = true
  emit('rendering', true)
  try {
    result = await session.preview()
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (code === 'EMPTY_MASKS') {
      message.value = props.sample ? '请先勾选字段或在图上画框。' : '请先在图上拖动，框住要隐藏的内容。'
    } else if (code === 'STALE_PREVIEW') {
      message.value = '编辑内容已更改，请重新预览。'
    } else {
      message.value = '副本生成或校验失败，编辑已保留。请重新预览。'
    }
  } finally {
    busy.value = false
    if (!closed) emit('rendering', false)
  }
  // 生成期间按钮会被禁用。先恢复触发点，再打开原生弹窗，关闭时才能返回原处。
  await nextTick()
  if (closed) return
  if (opener instanceof HTMLButtonElement && document.activeElement === document.body) {
    opener.focus({ preventScroll: true })
  }
  preview.value = result
}

function confirm() {
  if (!preview.value) return
  let file: ConfirmedFile
  try {
    file = session.confirm(preview.value)
  } catch {
    back()
    message.value = '文件已失效，请重新预览。'
    return
  }
  preview.value = undefined
  if (props.embedded) {
    emit('attach', file)
    return
  }
  try {
    download(file)
    message.value = '已发起下载，请在浏览器中查看。'
    emit('downloaded')
  } catch {
    message.value = '下载未能启动，请检查浏览器下载设置后重新预览。'
  }
}

void recognize()
onBeforeUnmount(() => {
  closed = true
  session.close()
})
</script>

<template>
  <div v-if="tall || wide" class="view-bar">
    <span v-if="!expanded">展开图片可分段查看和遮挡</span>
    <span v-else>{{ tall ? '在图片两侧上下滑动' : '在图片上下方左右滑动' }}，在图内框选</span>
    <button type="button" @click="expanded = !expanded">
      <template v-if="expanded"><Minimize />查看全图</template>
      <template v-else><Expand />展开图片</template>
    </button>
  </div>
  <Editor v-bind="state" :sample="sample" :busy="busy" :message="message"
    :class="{ 'tall-view': expanded && tall, 'wide-view': expanded && wide }"
    @update:edits="update" @preview="showPreview">
    <template #purpose>
      <h2>分享用途</h2>
      <div class="purposes" role="group" aria-label="分享用途">
        <button v-for="item in purposes" :key="item.id" :aria-pressed="state.purpose === item.id"
          @click="changePurpose(item.id)">
          <component :is="item.icon" />{{ item.label }}
          <span class="purpose-mark" v-if="state.purpose === item.id"><Check /></span>
        </button>
      </div>
    </template>
  </Editor>
  <CopyPreview v-if="preview" :file="preview.file" :mode="embedded ? 'attach' : 'download'"
    @cancel="back" @confirm="confirm" @error="previewError" />
</template>
