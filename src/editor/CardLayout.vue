<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown, ChevronUp, GripVertical, Pencil } from '@lucide/vue'
import type { Edits, Field } from '../contracts/index.ts'
import { type CardLayoutItem, moveCardField, reorderCardField, resetCardOrder } from './card.ts'
import { fieldLabel, setFieldVisibility } from './fields.ts'

const props = defineProps<{ rows: readonly CardLayoutItem[]; fields: readonly Field[]; edits: Edits }>()
const emit = defineEmits<{ change: [edits: Edits]; edit: [id: string] }>()
const included = computed(() => props.rows.filter(row => row.included).length)
const dragging = ref<string>()
const target = ref<string>()

function startDrag(event: DragEvent, id: string) {
  if (!event.dataTransfer) return
  dragging.value = id
  event.dataTransfer.effectAllowed = 'move'
  // 拖动数据中不写入字段标识、原文或修正值。
  event.dataTransfer.setData('application/x-justenough-row', 'move')
}

function endDrag() {
  dragging.value = target.value = undefined
}

function drop(id: string) {
  const from = dragging.value
  endDrag()
  if (from !== undefined && from !== id) {
    emit('change', reorderCardField(props.fields, props.edits, from, id))
  }
}
</script>

<template>
  <section class="card-fields" aria-label="信息卡编排">
    <header class="info-card-head">
      <h2>展示范围与顺序</h2>
      <span class="badge muted" role="status">展示 {{ included }} / {{ rows.length }} 项</span>
      <button v-if="rows.length > 1" type="button" :disabled="!edits.cardOrder.length"
        @click="emit('change', resetCardOrder(edits))">默认排序</button>
    </header>
    <p class="muted level-tip">切换用途会重新勾选。勾选展示全文，点击卡片上的字段可调整粒度。</p>
    <ol v-if="rows.length" role="list">
      <li v-for="(row, index) in rows" :key="row.field.id" :data-card-field-id="row.field.id"
        :class="{ 'drag-over': target === row.field.id && dragging !== target }"
        :draggable="rows.length > 1" @dragstart="startDrag($event, row.field.id)"
        @dragover.prevent="target = dragging === undefined ? undefined : row.field.id"
        @drop.prevent="drop(row.field.id)" @dragend="endDrag">
        <GripVertical v-if="rows.length > 1" class="grip" aria-hidden="true" />
        <div class="card-row-body">
          <strong>{{ fieldLabel(row.field) }}</strong>
          <span v-if="row.corrected" class="muted">已修正</span>
          <p v-if="row.included" class="card-range">{{ row.visibilityLabel }}<span class="card-row-value">{{ row.text }}</span></p>
          <p v-else-if="row.blockedReason" class="muted">{{ row.visibilityLabel }}，未展示</p>
          <p v-else class="muted">未展示</p>
        </div>
        <div class="card-controls">
          <template v-if="rows.length > 1">
            <button type="button" class="icon" :aria-label="'上移' + fieldLabel(row.field)"
              :disabled="index === 0" @click="emit('change', moveCardField(fields, edits, row.field.id, 'up'))">
              <ChevronUp />
            </button>
            <button type="button" class="icon" :aria-label="'下移' + fieldLabel(row.field)"
              :disabled="index === rows.length - 1" @click="emit('change', moveCardField(fields, edits, row.field.id, 'down'))">
              <ChevronDown />
            </button>
          </template>
          <label class="permission" :title="row.authorized ? '取消展示' : '展示完整内容'">
            <input type="checkbox" :checked="row.authorized" :aria-label="'展示' + fieldLabel(row.field)"
              @change="emit('change', setFieldVisibility(edits, row.field, row.authorized ? 'hidden' : 'full'))" />
            展示
          </label>
          <button type="button" class="icon" title="编辑字段与展示粒度" :aria-label="'编辑' + fieldLabel(row.field)"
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
li { padding-block: 10px; border-top: 1px solid var(--line); gap: 6px; }
li[draggable="true"] { cursor: grab; }
.drag-over { background: var(--hover); box-shadow: inset 0 1px var(--ink); }
.grip { color: var(--muted); width: 14px; flex: none; }
.card-row-body { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.card-row-body strong { font-weight: 600; }
.card-row-body p, .card-row-body span { font-size: var(--text-label); }
.card-range { color: var(--body); }
.card-row-value { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.card-controls .icon { width: 32px; min-width: 32px; }
.card-controls .icon svg { width: 16px; height: 16px; }
@media (max-width: 980px) {
  .grip { display: none; }
  .card-fields { margin-top: 8px; }
  .info-card-head { gap: 5px; }
}
@media (max-width: 360px) {
  li { flex-wrap: wrap; }
  .card-row-body { min-width: 6em; }
}
</style>
