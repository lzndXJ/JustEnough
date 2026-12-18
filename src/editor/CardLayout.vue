<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown, ChevronUp, GripVertical, Pencil } from '@lucide/vue'
import type { Edits, Field } from '../contracts/index.ts'
import { type CardLayoutItem, moveCardField, reorderCardField, resetCardOrder } from './card.ts'
import { FIELD_KIND_LABELS, setFieldVisibility } from './fields.ts'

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
  <section class="card-layout" tabindex="0" aria-label="信息卡编排">
    <div class="card-sheet">
      <header class="info-card-head">
        <h2>字段顺序</h2>
        <span class="badge muted" role="status">展示 {{ included }} / {{ rows.length }} 项</span>
        <button v-if="rows.length > 1" type="button" :disabled="!edits.cardOrder.length"
          @click="emit('change', resetCardOrder(edits))">默认排序</button>
      </header>
      <ol v-if="rows.length" role="list">
        <li v-for="(row, index) in rows" :key="row.field.id" :data-card-field-id="row.field.id"
          :class="{ 'drag-over': target === row.field.id && dragging !== target }"
          :draggable="rows.length > 1" @dragstart="startDrag($event, row.field.id)"
          @dragover.prevent="target = dragging === undefined ? undefined : row.field.id"
          @drop.prevent="drop(row.field.id)" @dragend="endDrag">
          <GripVertical v-if="rows.length > 1" class="grip" aria-hidden="true" />
          <div class="card-row-body">
            <strong>{{ FIELD_KIND_LABELS[row.field.kind] }}</strong>
            <span v-if="row.corrected" class="muted">已修正</span>
            <p v-if="row.included" class="card-row-value">{{ row.text }}</p>
            <p v-else-if="row.blockedReason" class="muted">{{ row.visibilityLabel }}，未展示</p>
            <p v-else class="muted">未展示</p>
          </div>
          <div class="card-controls">
            <template v-if="rows.length > 1">
              <button type="button" class="icon" :aria-label="'上移' + FIELD_KIND_LABELS[row.field.kind]"
                :disabled="index === 0" @click="emit('change', moveCardField(fields, edits, row.field.id, 'up'))">
                <ChevronUp />
              </button>
              <button type="button" class="icon" :aria-label="'下移' + FIELD_KIND_LABELS[row.field.kind]"
                :disabled="index === rows.length - 1" @click="emit('change', moveCardField(fields, edits, row.field.id, 'down'))">
                <ChevronDown />
              </button>
            </template>
            <button type="button" class="permission" :title="row.authorized ? '撤回展示许可' : '允许展示完整内容'"
              @click="emit('change', setFieldVisibility(edits, row.field, row.authorized ? 'hidden' : 'full'))">
              {{ row.authorized ? '隐藏' : '允许展示' }}
            </button>
            <button type="button" class="icon" :aria-label="'在面板中编辑' + FIELD_KIND_LABELS[row.field.kind]"
              @click="emit('edit', row.field.id)"><Pencil /></button>
          </div>
        </li>
      </ol>
      <p v-else class="muted">没有可编排的字段。</p>
    </div>
  </section>
</template>

<style scoped>
.card-layout {
  position: absolute;
  inset: 0;
  padding: var(--pad);
  overflow: auto;
  outline-offset: -3px;
}
.card-sheet {
  max-width: 620px;
  margin-inline: auto;
  padding: 8px var(--pad) 12px;
  border-radius: var(--radius);
  box-shadow: var(--print-shadow);
  background: var(--surface);
}
.info-card-head, li, .card-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
}
.info-card-head { min-height: 52px; column-gap: 12px; }
.badge { font-variant-numeric: tabular-nums; }
.card-controls, .info-card-head button { margin-left: auto; }
.permission, .info-card-head button {
  min-height: 44px;
  font-size: var(--text-sm);
  font-weight: 500;
  white-space: nowrap;
}
.permission { min-width: 4.5em; }
button:focus-visible { outline-offset: -2px; }
button:not(.icon):hover:enabled { text-decoration: underline; text-underline-offset: 4px; }
ol { list-style: none; padding: 0; }
li { padding-block: 10px; border-top: 1px solid var(--line); column-gap: 10px; }
li[draggable="true"] { cursor: grab; }
.drag-over { background: var(--hover); box-shadow: inset 0 1px var(--ink); }
.grip { color: var(--muted); }
.card-row-body { flex: 1 1 8em; min-width: 0; overflow-wrap: anywhere; }
.card-row-body span { margin-left: 8px; }
.card-row-value { color: var(--body); }
.card-controls .icon svg { width: 16px; height: 16px; }
@container (max-width: 500px) {
  .card-layout { padding: 8px; }
  .card-sheet { padding: 2px 10px 4px; }
  .grip { display: none; }
  li { padding-block: 7px; column-gap: 4px; }
  .card-row-body { flex-basis: 5em; }
}
</style>
