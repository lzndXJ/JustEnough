<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowLeft, Check, Download, Maximize, ScanEye, X, ZoomIn } from '@lucide/vue'
import { fileSize } from './fileSize.ts'

const props = defineProps<{ file: File; mode: 'download' | 'attach' | 'review' }>()
const emit = defineEmits<{ cancel: []; confirm: []; error: [] }>()
const dialog = ref<HTMLDialogElement>()
const url = ref('')
const zoomed = ref(false)
const dimensions = ref('')

function ready(event: Event) {
  const image = event.target as HTMLImageElement
  dimensions.value = image.naturalWidth + ' × ' + image.naturalHeight + ' px'
}

onMounted(() => {
  try {
    url.value = URL.createObjectURL(props.file)
    dialog.value?.showModal()
  } catch {
    emit('error')
  }
})
onBeforeUnmount(() => {
  dialog.value?.close()
  if (url.value) URL.revokeObjectURL(url.value)
})
</script>

<template>
  <dialog class="dialog preview-dialog" ref="dialog" aria-labelledby="preview-title" @cancel.prevent="emit('cancel')">
    <div class="dialog-head">
      <h2 id="preview-title">{{ mode === 'review' ? '查看附件' : '预览处理结果' }}</h2>
      <button aria-label="关闭预览" class="icon" @click="emit('cancel')"><X /></button>
    </div>
    <div class="preview-stage" role="group" :class="{ zoomed }" :tabindex="zoomed ? 0 : undefined" aria-label="处理副本">
      <img v-if="url" :src="url" alt="已生成的处理副本" @load="ready" @error="emit('error')" />
    </div>
    <div class="preview-details">
      <span>PNG · {{ dimensions }} · {{ fileSize(file) }}</span>
      <button :aria-pressed="zoomed" :disabled="!dimensions" @click="zoomed = !zoomed">
        <template v-if="zoomed"><Maximize />适应窗口</template>
        <template v-else><ZoomIn />原始大小</template>
      </button>
    </div>
    <template v-if="mode !== 'review'">
      <p class="note"><ScanEye />请核对姓名、电话、地址等是否漏遮。</p>
      <div class="dialog-actions">
        <button class="btn secondary" @click="emit('cancel')"><ArrowLeft />返回修改</button>
        <button class="btn primary" :disabled="!dimensions" @click="emit('confirm')">
          <template v-if="mode === 'attach'"><Check />确认使用副本</template>
          <template v-else><Download />确认并下载</template>
        </button>
      </div>
    </template>
  </dialog>
</template>
