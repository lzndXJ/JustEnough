<script setup lang="ts">
import { ImageDown, Share2 } from '@lucide/vue'
import type { AndroidAction } from '../android.ts'

defineProps<{ disabled: boolean }>()
const emit = defineEmits<{ confirm: [action: AndroidAction] }>()
</script>

<template>
  <div class="android-actions" role="group" aria-label="确认交付 PNG 副本">
    <button class="btn action secondary" type="button" :disabled="disabled" @click="emit('confirm', 'save')">
      <ImageDown />保存副本
    </button>
    <button class="btn action primary" type="button" :disabled="disabled" @click="emit('confirm', 'share')">
      <Share2 />确认并分享
    </button>
  </div>
</template>

<style scoped>
.android-actions {
  display: grid;
  grid-template-columns: 1fr 1.15fr;
  gap: 8px;
  flex: 1;
  min-width: 0;
  container-type: inline-size;
}
.android-actions .action { padding-inline: 4px; gap: 5px; min-height: 48px; }
@container (max-width: 234px) {
  .android-actions svg { display: none; }
}
@container (max-width: 172px) {
  .android-actions .action { font-size: 0.78rem; white-space: normal; }
}
</style>
