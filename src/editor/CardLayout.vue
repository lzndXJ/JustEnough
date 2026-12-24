<script setup lang="ts">
import { computed } from 'vue'
import { Pencil } from '@lucide/vue'
import type { Edits, Field } from '../contracts/index.ts'
import { type CardLayoutItem, moveCardField, resetCardOrder } from './card.ts'
import { useCardDrag } from './useCardDrag.ts'
import { fieldLabel, setFieldVisibility } from './fields.ts'

const props = defineProps<{ rows: readonly CardLayoutItem[]; fields: readonly Field[]; edits: Edits }>()
const emit = defineEmits<{ change: [edits: Edits]; edit: [id: string] }>()
const included = computed(() => props.rows.filter(row => row.included).length)
// 冲突项可以取消勾选，但不计入授权和成图。
const checked = (row: CardLayoutItem) => row.authorized || !!row.blockedReason
const { events, dragClass } = useCardDrag(props, next => emit('change', next))
</script>

<template>
  <section class="card-fields" aria-label="信息卡编排">
    <header class="info-card-head">
      <h2>展示范围与顺序</h2>
      <span class="badge muted" role="status">展示 {{ included }} / {{ rows.length }} 项</span>
      <button v-if="rows.length > 1" type="button" :disabled="!edits.cardOrder.length"
        @click="emit('change', resetCardOrder(edits))">默认排序</button>
    </header>
    <p class="muted level-tip">勾选展示全文，点铅笔修正文字或调整展示范围。拖动可排序。</p>
    <ol v-if="rows.length" role="list" v-on="events">
      <li v-for="row in rows" :key="row.field.id" :data-card-field-id="row.field.id"
        :data-sort-id="row.field.id" :class="dragClass(row.field.id)">
        <label class="permission" :title="checked(row) ? '取消展示' : '展示完整内容'">
          <input type="checkbox" :checked="checked(row)" :aria-label="'展示' + fieldLabel(row.field)"
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            @keydown.alt.up.prevent="emit('change', moveCardField(fields, edits, row.field.id, 'up'))"
            @keydown.alt.down.prevent="emit('change', moveCardField(fields, edits, row.field.id, 'down'))"
            @change="emit('change', setFieldVisibility(edits, row.field, checked(row) ? 'hidden' : 'full', fields))" />
        </label>
        <div class="card-row-body">
          <strong>{{ fieldLabel(row.field) }}</strong>
          <span v-if="row.corrected" class="muted">已修正</span>
          <p v-if="row.included" class="card-range">{{ row.visibilityLabel }}<span class="card-row-value">{{ row.text }}</span></p>
          <p v-else-if="row.blockedReason" class="muted">{{ row.visibilityLabel }}，未展示</p>
          <p v-else class="muted">未展示</p>
        </div>
        <div class="card-controls">
          <button type="button" class="icon" title="修正文字或调整展示范围" :aria-label="'编辑' + fieldLabel(row.field)"
            @click="emit('edit', row.field.id)"><Pencil /></button>
        </div>
      </li>
    </ol>
    <p v-else class="muted">没有可编排的字段。</p>
  </section>
</template>

<style scoped>
.level-tip { margin-bottom: 8px; font-size: var(--text-label); }
.card-fields { margin-top: var(--space-4); min-width: 0; }
.info-card-head, li, .card-controls { display: flex; align-items: center; }
.info-card-head { min-height: 52px; gap: 8px; flex-wrap: wrap; }
.badge { font-size: var(--text-label); }
.card-controls, .info-card-head button { margin-left: auto; }
.permission, .info-card-head button {
  min-height: 44px;
  font-size: var(--text-sm);
  font-weight: 500;
  white-space: nowrap;
}
.permission { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; padding-inline: 4px; }
.permission input { width: 17px; height: 17px; margin: 0; accent-color: var(--ink); cursor: pointer; }
button:focus-visible { outline-offset: -2px; }
button:not(.icon):hover:enabled { text-decoration: underline; text-underline-offset: 4px; }
ol { list-style: none; padding: 0; }
li { padding-block: 8px; gap: 6px; min-height: 48px; }
li { user-select: none; -webkit-touch-callout: none; border-radius: var(--radius); padding-inline: 6px; }
li:not(:only-child) { cursor: grab; }
li:hover, li:focus-within { background: var(--hover); }
.card-row-body { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.card-row-body strong { font-weight: 500; }
@media (hover: hover) and (pointer: fine) {
  li:not(:hover, :focus-within) .icon { opacity: 0; }
}
.card-row-body p, .card-row-body span { font-size: var(--text-label); }
.card-range { color: var(--body); }
.card-row-value { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.card-controls .icon { width: 32px; min-width: 32px; }
.card-controls .icon svg { width: 16px; height: 16px; }
@media (max-width: 980px) {

  .card-fields { margin-top: 8px; }
  .info-card-head { gap: 5px; }
}
@media (max-width: 360px) {
  li { flex-wrap: wrap; }
  .card-row-body { min-width: 6em; }
}
</style>
