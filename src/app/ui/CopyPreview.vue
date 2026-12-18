<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowLeft, Check, Download, Maximize, X, ZoomIn } from '@lucide/vue'
import { fileSize } from './fileSize.ts'
import type { PreviewGuidance } from '../previewGuidance.ts'

const props = defineProps<{
  file: File
  mode: 'download' | 'attach' | 'review'
  guidance?: PreviewGuidance
}>()
const emit = defineEmits<{ cancel: []; confirm: []; error: []; locate: [fieldId: string] }>()
const kept = computed(() => props.guidance?.retained.map(field => field.label).join('、'))
const dialog = ref<HTMLDialogElement>()
const stage = ref<HTMLDivElement>()
const url = ref('')
const zoomed = ref(false)
const dimensions = ref('')
const fit = ref<'tall' | 'wide' | 'normal'>('normal')
const loading = ref(false)
let loadingTimer: number | undefined

function ready(event: Event) {
  const image = event.target as HTMLImageElement
  const { naturalWidth: width, naturalHeight: height } = image
  window.clearTimeout(loadingTimer)
  loading.value = false
  if (!width || !height) return emit('error')
  dimensions.value = width + ' × ' + height + ' px'
  // 极长和极宽的截图按短边适配，长边可滚动，避免文字被缩成一条细线。
  fit.value = height > width * 2 ? 'tall' : width > height * 2.5 ? 'wide' : 'normal'
}

async function toggleZoom() {
  const viewport = stage.value
  if (!viewport) return
  // 切换原始大小时，继续核对长图的同一段。
  const x = viewport.scrollLeft / Math.max(1, viewport.scrollWidth - viewport.clientWidth)
  const y = viewport.scrollTop / Math.max(1, viewport.scrollHeight - viewport.clientHeight)
  zoomed.value = !zoomed.value
  await nextTick()
  viewport.scrollTo(x * (viewport.scrollWidth - viewport.clientWidth), y * (viewport.scrollHeight - viewport.clientHeight))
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
    :aria-describedby="mode === 'review' ? undefined : 'preview-guidance'" @cancel.prevent="emit('cancel')">
    <div class="dialog-head">
      <h2 id="preview-title">{{ mode === 'review' ? '查看附件' : '预览处理结果' }}</h2>
      <button type="button" aria-label="关闭预览" class="icon" :autofocus="mode === 'review'" @click="emit('cancel')"><X /></button>
    </div>
    <div class="preview-stage" ref="stage" role="group" :class="[fit, { zoomed }]"
      :tabindex="zoomed || fit !== 'normal' ? 0 : undefined" aria-label="处理副本" :aria-busy="!dimensions">
      <img v-if="url" v-show="dimensions" :src="url" :alt="mode === 'review' ? '已添加的售后凭证' : '即将交付的处理副本'"
        draggable="false" @load="ready" @error="emit('error')" />
      <span v-if="loading" class="muted" role="status">正在载入副本…</span>
    </div>
    <div class="preview-details">
      <span>PNG · <template v-if="dimensions">{{ dimensions }} · </template>{{ fileSize(file) }}</span>
      <button type="button" :aria-pressed="zoomed" :disabled="!dimensions" @click="toggleZoom">
        <template v-if="zoomed"><Maximize />{{ fit === 'tall' ? '适应宽度' : fit === 'wide' ? '适应高度' : '适应窗口' }}</template>
        <template v-else><ZoomIn />原始大小</template>
      </button>
    </div>
    <template v-if="mode !== 'review'">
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
        <p v-if="guidance.review.length">请手动检查{{ guidance.review.map(field => field.label).join('、') }}。</p>
        <p v-if="guidance.covered.length">{{ guidance.covered.map(field => field.label).join('、') }}已被其他选框遮挡。</p>
        <p v-if="kept">已按你的选择保留{{ kept }}。</p>
        <p v-if="guidance.hint">{{ guidance.hint }}</p>
        <p v-else-if="!guidance.manualNotice && !guidance.pending.length && !kept && !guidance.review.length && !guidance.covered.length">
          请确认图片中没有其他需要隐藏的内容。
        </p>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn secondary" autofocus @click="emit('cancel')"><ArrowLeft />返回修改</button>
        <button type="button" class="btn primary" :disabled="!dimensions" @click="emit('confirm')">
          <template v-if="mode === 'attach'"><Check />确认并添加凭证</template>
          <template v-else><Download />确认并下载</template>
        </button>
      </div>
    </template>
  </dialog>
</template>
