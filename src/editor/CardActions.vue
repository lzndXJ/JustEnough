<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { Edits, Field } from '../contracts/index.ts'
import { buildCardLayoutItems } from './card.ts'
import { useCardDrag } from './useCardDrag.ts'
import { fieldLabel, setFieldVisibility, visibilityOptionsFor } from './fields.ts'

const props = defineProps<{
  fields: readonly Field[]
  edits: Edits
  regions: readonly { top: number; height: number }[]
}>()
const emit = defineEmits<{ change: [edits: Edits]; edit: [id: string]; photo: [] }>()
const active = ref<number>()
const { events, dragClass, filterClick } = useCardDrag(props, apply, () => { active.value = undefined })
const bar = ref<HTMLElement>()
const targets = computed(() => {
  const rows = buildCardLayoutItems(props.fields, props.edits).filter(row => row.included)
  if (rows.length + Number(!!props.edits.cardPhoto) !== props.regions.length) return []
  return props.regions.map(({ top, height }, index) => ({
    top, height, row: rows[index - Number(!!props.edits.cardPhoto)],
  }))
})
const current = computed(() => targets.value[active.value ?? -1])
const options = computed(() => {
  const row = current.value?.row
  if (!row) return []
  const choices = visibilityOptionsFor(row.field.kind, 'card')
  return choices.map(({ value, label }, index) => {
    const next = setFieldVisibility(props.edits, row.field, value, props.fields)
    const result = buildCardLayoutItems(props.fields, next).find(item => item.field.id === row.field.id)
    return {
      next, label: choices.length === 4 ? ['隐藏', '33%', '66%', '100%'][index] : label,
      hint: value === 'hidden' ? '从卡片移除' : result?.included ? result.text : '请先核对字段',
      disabled: value !== 'hidden' && !result?.included,
      selected: row.visibility === value,
    }
  })
})
async function select(index: number) {
  active.value = active.value === index ? undefined : index
  await nextTick()
  bar.value?.scrollIntoView({ block: 'nearest' })
}
function leave(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) active.value = undefined
}
function apply(next: Edits) {
  active.value = undefined
  emit('change', next)
}
</script>

<template>
  <div class="targets" v-on="events" @click.capture="filterClick" @focusout="leave" @keydown.esc="active = undefined">
    <button v-for="({ top, height, row }, index) in targets" :key="index" type="button"
      class="target" :data-sort-id="row?.field.id" :class="dragClass(row?.field.id)" :style="{ top: top * 100 + '%', height: height * 100 + '%' }"
      :aria-label="row ? '调整' + fieldLabel(row.field) + '展示粒度' : '调整商品照片'"
      :aria-expanded="active === index" @click="($event.currentTarget as HTMLElement).focus({ preventScroll: true }); select(index)" />
    <div v-if="current" ref="bar" class="quick-bar" role="group" aria-label="快捷调整"
      :style="current.top > .5 ? { bottom: (1 - current.top) * 100 + '%' } : { top: (current.top + current.height) * 100 + '%' }"
      @mousedown.prevent>
      <template v-if="current.row">
        <button v-for="option in options" :key="option.label" type="button" :title="option.hint"
          :aria-pressed="option.selected" :disabled="option.disabled" @click="apply(option.next)">{{ option.label }}</button>
        <button type="button" @click="emit('edit', current.row.field.id)">更多</button>
      </template>
      <template v-else>
        <button type="button" @click="emit('photo')">重新框选</button>
        <button type="button" @click="apply({ ...edits, cardPhoto: undefined })">移除照片</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.target { position:absolute; left:5%; width:90%; border-radius:6px; background:transparent; cursor:pointer; }
.target[data-sort-id] { cursor: grab; -webkit-touch-callout: none; user-select: none; }
.target:hover, .target:focus-visible, .target[aria-expanded=true] {
  box-shadow:inset 0 0 0 2px #118553; background:rgb(17 133 83 / 6%);
}
.quick-bar { position:absolute; left:50%; transform:translateX(-50%); display:flex; width:max-content;
  max-width:100%; padding:4px; background:white; color:#222; border:1px solid #ddd;
  box-shadow:0 4px 16px #0002; border-radius:10px; }
.quick-bar button { flex:1 1 auto; min-width:0; padding:0 clamp(5px,1vw,14px); height:36px;
  border-radius:6px; font-size:13px; white-space:nowrap; color:inherit; }
.quick-bar button:hover { background:#eee; }
.quick-bar button[aria-pressed=true] { background:#20211e; color:white; }
</style>
