<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { checkCardText } from '../rules/index.ts'
import { X } from '@lucide/vue'
import type { Edits, Field, Visibility } from '../contracts/index.ts'
import { correctFieldValue, displayFieldText, fieldLabel, getFieldChoice, hasUnlocatedOccurrence, visibilityOptionsFor } from './fields.ts'

const props = defineProps<{ field: Field; fields: readonly Field[]; edits: Edits; reason: string | undefined }>()
const emit = defineEmits<{
  card: []
  pick: [id: string]
  close: []
  change: [edits: Edits]
  visibility: [value: Visibility]
}>()
const dialog = ref<HTMLDialogElement>()
const choice = computed(() => getFieldChoice(props.edits.choices, props.field.id))
const value = computed(() => displayFieldText(props.field, choice.value))
const unavailable = computed(() => props.edits.mode === 'original' && hasUnlocatedOccurrence(props.field))
const needsCheck = computed(() => props.edits.mode === 'card' && props.field.needsTextReview && choice.value?.correctedValue === undefined)
const draft = ref('')
const invalid = ref(false)
const options = computed(() => visibilityOptionsFor(props.field.kind, props.edits.mode))
const graded = computed(() => options.value.length === 4)
function requiresCheck(scope: Visibility) {
  return needsCheck.value && scope !== 'hidden' && scope !== 'city'
}

function example(scope: Visibility) {
  if (scope === 'hidden') return '不写入信息卡'
  if (requiresCheck(scope)) return '请先核对文字'
  if (scope === 'name_edges' && Array.from(value.value.text.trim()).length < 3) return '姓名过短'
  return checkCardText(props.field.kind, value.value.text, scope).text ?? '格式不匹配，请先修正'
}
watch(value, current => {
  draft.value = current.text
  invalid.value = false
}, { immediate: true })

function correct(text: string) {
  const next = correctFieldValue(props.edits, props.field, text)
  if (next === props.edits) {
    invalid.value = true
    return
  }
  emit('change', next)
  emit('close')
}

function choose(visibility: Visibility) {
  emit('visibility', visibility)
  emit('close')
}

onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>

<template>
  <dialog ref="dialog" class="dialog field-dialog" aria-labelledby="field-dialog-title" @cancel.prevent="emit('close')">
    <div class="dialog-head">
      <h2 id="field-dialog-title">编辑字段</h2>
      <button type="button" class="icon" aria-label="关闭编辑" @click="emit('close')"><X /></button>
    </div>
    <select :value="field.id" aria-label="选择字段" @change="emit('pick', ($event.target as HTMLSelectElement).value)">
      <option v-for="f in fields" :key="f.id" :value="f.id">{{ fieldLabel(f) }}</option>
    </select>
    <p v-if="unavailable" class="muted">至少一处文字无法准确定位，不能自动遮挡。请返回原图，选择「框选」，拖动框住每一处需要隐藏的内容。</p>
    <template v-else>
      <p v-if="graded" class="muted">展示粒度 · 选择后更新卡片，百分比表示展示详略。</p>
      <div class="visibility-pills" :class="{ graded }">
        <button v-for="(item, index) in options" :aria-label="item.label" :key="item.value" type="button"
          :aria-describedby="graded ? 'example-' + item.value : undefined"
          :aria-pressed="item.value === (choice?.visibility ?? (edits.mode === 'card' ? 'hidden' : undefined))"
          :disabled="draft !== value.text || requiresCheck(item.value) ||
            (item.value === 'name_edges' && !checkCardText(field.kind, value.text, item.value).text)"
          @click="choose(item.value)">
          <template v-if="graded">
            <span class="level">{{ ['隐藏', '33%', '66%', '100%'][index] }}</span>
            <span class="scope">{{ index ? item.label : '不分享' }}</span>
            <span :id="'example-' + item.value" class="example">{{ example(item.value) }}</span>
          </template>
          <template v-else>{{ item.label }}</template>
        </button>
      </div>
      <button v-if="edits.mode === 'original' && visibilityOptionsFor(field.kind, 'card').length > 2"
        type="button" class="to-card" :disabled="draft !== value.text" @click="emit('card')">
        去信息卡设置展示粒度 →
      </button>
      <p v-if="reason && edits.mode === 'original'" class="muted">{{ reason }}</p>
      <form @submit.prevent="correct(draft)">
        <p v-if="field.positionOnly">仅定位到疑似姓名区域。用于信息卡前，请手动填写并确认展示范围。</p>
        <p v-if="needsCheck">{{ field.kind === 'address' ? '请对照原图核对地址，再展示区县或全文。' : '请对照原图确认字段类型和文字，必要时先修正，再选择展示范围。' }}</p>
        <label>识别内容<input v-model="draft" autocomplete="off" @input="invalid = false" /></label>
        <p class="muted">修正后将重新隐藏该字段，原图文字不会改变。</p>
        <p v-if="invalid" role="alert">请输入有效内容。</p>
        <div class="dialog-actions">
          <button v-if="value.corrected && field.value" type="button" class="btn secondary" @click="correct(field.value)">还原识别值</button>
          <button type="submit" class="btn primary" :disabled="!draft.trim() || (!needsCheck && draft.trim() === value.text)">
            {{ needsCheck && draft.trim() === value.text ? '确认文字无误' : '保存修正' }}
          </button>
        </div>
      </form>
    </template>
  </dialog>
</template>

<style scoped>
.field-dialog :is(input, select) {
  width: 100%;
  min-height: 44px;
  border: 1px solid var(--edge);
  border-radius: var(--radius);
  padding-inline: 10px;
  color: var(--ink);
  background: var(--surface);
  font: inherit;
}
.field-dialog input, .field-dialog p { margin-top: 8px; }
.field-dialog p { font-size: var(--text-sm); }
.visibility-pills { display: flex; gap: 6px; margin: 12px 0 24px; flex-wrap: wrap; }
.visibility-pills button {
  flex: 1;
  min-height: 44px;
  padding: 6px;
  border: 1px solid var(--edge);
  border-radius: var(--radius);
  white-space: nowrap;
}
.visibility-pills button[aria-pressed="true"] { border-color: var(--ink); box-shadow: inset 0 0 0 1px var(--ink); }
.to-card { min-height: 44px; text-decoration: underline; text-underline-offset: 4px; }
.graded { display: grid; grid-template-columns: minmax(0, 1fr); }
.graded button {
  display: grid;
  grid-template-columns: 3.3em 6em minmax(0, 1fr);
  align-items: center;
  text-align: left;
  gap: 6px;
  padding: 10px;
  font-size: var(--text-sm);
  white-space: normal;
}
.graded button:hover:enabled, .graded button[aria-pressed="true"] { background: var(--hover); }
.level { font-weight: 650; font-variant-numeric: tabular-nums; }
.example { color: var(--body); text-align: right; overflow-wrap: anywhere; }
@media (max-width: 460px) {
  .graded button { grid-template-columns: 3.3em 1fr; }
  .example { grid-column: 2; text-align: left; }
}
</style>
