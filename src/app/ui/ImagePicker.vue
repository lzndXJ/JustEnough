<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ImagePlus, LoaderCircle, Upload } from '@lucide/vue'

const props = defineProps<{ loading: boolean; label: string; disabled?: boolean; primary?: boolean }>()
const emit = defineEmits<{ select: [file: File]; error: [message: string] }>()
const picker = ref<HTMLInputElement>()
const dragging = ref(false)

function available() {
  return !props.loading && !props.disabled && !document.querySelector('dialog[open]')
}

function select(files: FileList | null) {
  if (!available() || !files?.length) return
  if (files.length === 1 && files[0]) emit('select', files[0])
  else emit('error', '一次只能处理一张图片，请重新选择。')
}

function choose() {
  if (!picker.value) return
  select(picker.value.files)
  picker.value.value = ''
}

function dragOver(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  dragging.value = available()
  event.dataTransfer.dropEffect = dragging.value ? 'copy' : 'none'
}

function leave(event: DragEvent) {
  if (!event.relatedTarget) dragging.value = false
}

function drop(event: DragEvent) {
  dragging.value = false
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  select(event.dataTransfer.files)
}

function paste(event: ClipboardEvent) {
  if (!event.clipboardData?.files.length || !available()) return
  if (event.target instanceof HTMLElement && event.target.closest('input:not([type=radio]),textarea,[contenteditable]')) return
  event.preventDefault()
  select(event.clipboardData.files)
}

onMounted(() => {
  window.addEventListener('dragover', dragOver)
  window.addEventListener('dragleave', leave)
  window.addEventListener('drop', drop)
  window.addEventListener('paste', paste)
})
onBeforeUnmount(() => {
  window.removeEventListener('dragover', dragOver)
  window.removeEventListener('dragleave', leave)
  window.removeEventListener('drop', drop)
  window.removeEventListener('paste', paste)
})
</script>

<template>
  <input hidden type="file" accept="image/jpeg,image/png" ref="picker" @change="choose" />
  <button type="button" class="btn import" :class="primary ? 'primary' : 'secondary'" title="JPEG 或 PNG，最大 15 MB"
    :disabled="loading || disabled" @click="picker?.click()">
    <LoaderCircle class="spin" v-if="loading" /><Upload v-else />
    {{ loading ? '读取中…' : label }}
  </button>
  <div v-if="dragging" class="drop" role="status">
    <ImagePlus />松开以导入图片
    <span>JPEG 或 PNG，最大 15 MB</span>
  </div>
</template>
