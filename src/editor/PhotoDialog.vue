<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { Edits, Field, Rect, SourceImage } from '../contracts/index.ts'
import { photoAllowed } from '../rules/index.ts'

const props = defineProps<{ image: SourceImage; edits: Edits; fields: readonly Field[] }>()
const emit = defineEmits<{ close: []; change: [edits: Edits] }>()
const dialog = ref<HTMLDialogElement>()
const url = URL.createObjectURL(props.image.file)
const crop = ref<Rect | undefined>(props.edits.cardPhoto)
const valid = computed(() => crop.value && photoAllowed(crop.value, props.image, props.fields, props.edits))
const anchor = ref<{ x: number; y: number; id: number; previous: Rect | undefined }>()
function point(event: PointerEvent) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  return {
    x: Math.round(clamp((event.clientX - box.left) / box.width) * props.image.width),
    y: Math.round(clamp((event.clientY - box.top) / box.height) * props.image.height),
  }
}
function start(event: PointerEvent) {
  if (event.button !== 0 || anchor.value) return
  const el = event.currentTarget as HTMLElement
  el.setPointerCapture(event.pointerId)
  anchor.value = { ...point(event), id: event.pointerId, previous: valid.value ? crop.value : undefined }
  crop.value = undefined
}
function move(event: PointerEvent) {
  const a = anchor.value
  if (!a || a.id !== event.pointerId) return
  const b = point(event)
  crop.value = {
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y),
  }
  if (event.type === 'pointerup') anchor.value = undefined
}
function interrupt(event: PointerEvent) {
  if (anchor.value?.id !== event.pointerId) return
  crop.value = anchor.value.previous
  anchor.value = undefined
}
function confirm() {
  if (!valid.value || anchor.value) return
  emit('change', { ...props.edits, cardPhoto: crop.value })
  emit('close')
}
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => {
  dialog.value?.close()
  URL.revokeObjectURL(url)
})
</script>

<template>
  <dialog ref="dialog" class="dialog photo-dialog" aria-label="框选照片" @cancel.prevent="emit('close')">
    <h2>框选照片</h2>
    <p>在原图上拖动框选。请检查照片中的人脸、二维码和漏识别的文字，框内内容会原样分享。</p>
    <div class="crop-source" @pointerdown.prevent="start" @pointermove="move" @pointerup="move"
      @pointercancel="interrupt" @lostpointercapture="interrupt">
      <img :src="url" alt="用于框选照片的原图" draggable="false" />
      <div v-if="crop" class="selection" :class="{ invalid: !valid }" :style="{
        left: crop.x / image.width * 100 + '%', top: crop.y / image.height * 100 + '%',
        width: crop.width / image.width * 100 + '%', height: crop.height / image.height * 100 + '%',
      }" />
    </div>
    <p v-if="crop && !valid" role="alert">选区过小或与字段、遮挡框重叠，请重新框选。</p>
    <div class="dialog-actions">
      <button class="btn secondary" type="button" @click="emit('close')">取消</button>
      <button class="btn primary" type="button" :disabled="!valid || !!anchor" @click="confirm">使用选区</button>
    </div>
  </dialog>
</template>

<style scoped>
.photo-dialog { width:min(94vw,720px); }
.crop-source { position:relative; cursor:crosshair; touch-action:none; user-select:none;
  width:fit-content; max-width:100%; margin:16px auto; overflow:hidden; }
.crop-source img { display:block; max-width:100%; max-height:56dvh; pointer-events:none; }
.selection { position:absolute; pointer-events:none; box-shadow:0 0 0 2000px #0008; outline:2px solid #23c47b; }
.invalid { outline-color:#ef5347; }
</style>
