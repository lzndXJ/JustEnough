<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowLeft, Check, Download, Maximize, X, ZoomIn } from '@lucide/vue'
import { fileSize } from './fileSize.ts'
import type { PreviewGuidance } from '../previewGuidance.ts'
import type { AndroidAction } from '../android.ts'
import AndroidActions from './AndroidActions.vue'

const props = defineProps<{
  file: File
  mode: 'download' | 'attach' | 'android'
  guidance?: PreviewGuidance
}>()
const emit = defineEmits<{ cancel: []; confirm: [action?: AndroidAction]; error: []; locate: [fieldId: string] }>()
const kept = computed(() => props.guidance?.retained.map(field => field.label).join('、'))
const dialog = ref<HTMLDialogElement>()
const stage = ref<HTMLDivElement>()
const url = ref('')
const zoomed = ref(false)
const dimensions = ref('')
const loading = ref(false)
let loadingTimer: number | undefined

function ready(event: Event) {
  const image = event.target as HTMLImageElement
  const { naturalWidth: width, naturalHeight: height } = image
  window.clearTimeout(loadingTimer)
  loading.value = false
  if (!width || !height) return emit('error')
  dimensions.value = width + ' × ' + height + ' px'
}

async function toggleZoom() {
  const viewport = stage.value
  if (!viewport) return
  zoomed.value = !zoomed.value
  await nextTick()
  viewport.scrollTo(0, 0)
  if (zoomed.value) viewport.focus({ preventScroll: true })
}

onMounted(() => {
  try {
    // 直接展示已校验文件，不在预览组件重新绘图或编码。
    url.value = URL.createObjectURL(props.file)
    dialog.value?.showModal()
    loadingTimer = window.setTimeout(() => { loading.value = true }, 180)
  } catch {
    emit('error')
  }
})
onBeforeUnmount(() => {
  window.clearTimeout(loadingTimer)
  dialog.value?.close()
  if (url.value) URL.revokeObjectURL(url.value)
})
</script>

<template>
  <dialog class="dialog preview-dialog" ref="dialog" aria-labelledby="preview-title"
    :aria-describedby="guidance ? 'preview-guidance' : undefined" @cancel.prevent="emit('cancel')">
    <div class="dialog-head">
      <h2 id="preview-title">预览处理结果</h2>
      <button type="button" class="preview-zoom" :disabled="!dimensions" @click="toggleZoom">
        <template v-if="zoomed"><Maximize />适应窗口</template>
        <template v-else><ZoomIn />原始大小</template>
      </button>
      <button type="button" aria-label="关闭预览" class="icon" @click="emit('cancel')"><X /></button>
    </div>
    <div class="preview-stage" ref="stage" role="group" :class="{ zoomed }"
      :tabindex="zoomed ? 0 : undefined" aria-label="处理副本" :aria-busy="!dimensions">
      <img v-if="url" v-show="dimensions" :src="url" alt="即将交付的处理副本"
        :title="'PNG · ' + dimensions + ' · ' + fileSize(file)" draggable="false" @load="ready" @error="emit('error')" />
      <span v-if="loading" class="muted" role="status">正在载入副本…</span>
    </div>
    <div v-if="guidance" class="note" id="preview-guidance" role="status"
      :class="{ caution: guidance.pending.length || guidance.manualNotice || guidance.review.length }">
      <p v-if="guidance.manualNotice">{{ guidance.manualNotice }}</p>
      <p v-if="guidance.pending.length" class="pending-fields">
        <template v-for="(field, index) in guidance.pending" :key="field.id">
          <span v-if="index">、</span>
          <button v-if="field.canLocate" type="button" :title="'返回编辑并定位' + field.label"
            @click="emit('locate', field.id)">{{ field.label }}</button>
          <span v-else>{{ field.label }}</span>
        </template>仍可见。
      </p>
      <p v-if="guidance.review.length">请核对{{ guidance.review.map(field => field.label).join('、') }}的遮挡范围。</p>
      <p v-if="guidance.covered.length">{{ guidance.covered.map(field => field.label).join('、') }}已被其他框遮挡。</p>
      <p v-if="kept">已保留{{ kept }}。</p>
      <p v-if="guidance.hint && !guidance.pending.length && !guidance.review.length">{{ guidance.hint }}</p>
    </div>
    <div class="dialog-actions">
      <button v-if="mode === 'android'" class="icon" aria-label="返回修改" type="button" autofocus @click="emit('cancel')"><ArrowLeft /></button>
      <button v-else type="button" class="btn secondary" autofocus @click="emit('cancel')"><ArrowLeft />返回修改</button>
      <AndroidActions v-if="mode === 'android'" :disabled="!dimensions" @confirm="emit('confirm', $event)" />
      <button v-else type="button" class="btn primary" :disabled="!dimensions" @click="emit('confirm')">
        <template v-if="mode === 'attach'"><Check />确认并填入网页</template>
        <template v-else><Download />确认并下载</template>
      </button>
    </div>
  </dialog>
</template>
