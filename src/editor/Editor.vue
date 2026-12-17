<script setup lang="ts">
import { computed, ref, shallowRef, onUnmounted, watch } from 'vue'
import { ArrowRight, Check, Eye, EyeOff, Hash, MapPin, Phone, Redo2, ScanLine, SquareDashed, Undo2, User } from '@lucide/vue'
import type { Edits, Field, MaskRegion, Rect } from '../contracts/index.ts'
import type { EditorEmits, EditorProps } from './index.ts'

const props = defineProps<EditorProps>()
const emit = defineEmits<EditorEmits>()
const source = URL.createObjectURL(props.image.file)
const comparing = ref(false)
const stage = ref<HTMLDivElement>()
const draft = shallowRef<Rect>()
const undo = shallowRef<Edits[]>([])
const redo = shallowRef<Edits[]>([])
const fields = {
  recipient: { icon: User, label: '收件人' }, phone: { icon: Phone, label: '手机号码' },
  address: { icon: MapPin, label: '收货地址' }, order_id: { icon: Hash, label: '订单编号' },
}
function info(field: Field) {
  return fields[field.kind as keyof typeof fields] ?? { icon: ScanLine, label: '其他字段' }
}

const hidden = computed(() => new Set(props.edits.choices
  .filter(choice => choice.visibility === 'hidden').map(choice => choice.fieldId)))
const suggested = computed(() => new Set(props.suggestions
  .filter(item => item.action === 'hide').map(item => item.fieldId)))
const remaining = computed(() => [...suggested.value].filter(id => !hidden.value.has(id)))
const masks = computed(() => [
  ...props.edits.masks,
  ...props.fields.filter(f => hidden.value.has(f.id))
    .flatMap(f => f.occurrences.flatMap(o => o.rect ? [o.rect] : [])),
])
const outlines = computed(() => props.fields.filter(f => remaining.value.includes(f.id))
  .flatMap(f => f.occurrences.flatMap(o => o.rect ? [o.rect] : [])))

function commit(next: Edits) {
  undo.value = [...undo.value.slice(-49), props.edits]
  redo.value = []
  comparing.value = false
  emit('update:edits', next)
}

function step(direction: 'undo' | 'redo') {
  const [from, to] = direction === 'undo' ? [undo, redo] : [redo, undo]
  const last = from.value.at(-1)
  if (!last) return
  from.value = from.value.slice(0, -1)
  to.value = [...to.value, props.edits]
  comparing.value = false
  emit('update:edits', last)
}

function select(ids: string[], hide: boolean) {
  const rest = props.edits.choices.filter(choice => !ids.includes(choice.fieldId))
  commit({
    ...props.edits,
    choices: [...rest, ...ids.map(fieldId => ({ fieldId, visibility: hide ? 'hidden' as const : 'full' as const }))],
  })
}

function location(rect: Rect) {
  const { width, height } = props.image
  return { left: rect.x / width * 100 + '%', top: rect.y / height * 100 + '%',
    width: rect.width / width * 100 + '%', height: rect.height / height * 100 + '%' }
}

let origin: { x: number; y: number; pointer: number } | undefined
let maskId = 0
function position(event: PointerEvent) {
  const area = stage.value!.getBoundingClientRect()
  const { width, height } = props.image
  return {
    x: Math.min(width, Math.max(0, Math.round((event.clientX - area.left) / area.width * width))),
    y: Math.min(height, Math.max(0, Math.round((event.clientY - area.top) / area.height * height))),
  }
}

function start(event: PointerEvent) {
  if (event.button !== 0 || comparing.value || origin || !event.isPrimary) return
  stage.value!.setPointerCapture(event.pointerId)
  origin = { ...position(event), pointer: event.pointerId }
}

function move(event: PointerEvent) {
  if (!origin || origin.pointer !== event.pointerId) return
  const point = position(event)
  draft.value = {
    x: Math.min(origin.x, point.x), y: Math.min(origin.y, point.y),
    width: Math.abs(origin.x - point.x), height: Math.abs(origin.y - point.y),
  }
}

function reset() {
  draft.value = undefined
  origin = undefined
}

function finish(event: PointerEvent) {
  if (origin?.pointer !== event.pointerId) return
  move(event)
  const box = draft.value
  reset()
  if (!box?.width || !box.height) return
  const mask: MaskRegion = { ...box, id: 'manual-' + ++maskId }
  commit({ ...props.edits, masks: [...props.edits.masks, mask] })
}

watch(() => props.purpose, () => {
  reset()
  undo.value = []
  redo.value = []
  comparing.value = false
})
onUnmounted(() => URL.revokeObjectURL(source))
</script>

<template>
  <div class="workspace">
    <section class="board" aria-label="原图编辑">
      <div class="toolbar">
        <span class="tool"><SquareDashed />框选遮挡</span>
        <span class="divider"></span>
        <button class="icon" title="撤销" aria-label="撤销" :disabled="!undo.length" @click="step('undo')"><Undo2 /></button>
        <button class="icon" title="重做" aria-label="重做" :disabled="!redo.length" @click="step('redo')"><Redo2 /></button>
        <button class="compare" :aria-pressed="comparing" @click="comparing = !comparing">
          <EyeOff v-if="comparing" /><Eye v-else />{{ comparing ? '返回编辑' : '查看原图' }}
        </button>
      </div>
      <div class="canvas-area" role="group" aria-label="截图画布" :tabindex="sample ? undefined : 0">
        <div class="picture" ref="stage" :class="{ comparing, sample }"
          @pointerdown="start" @pointermove="move" @pointerup="finish" @pointercancel="reset" @lostpointercapture="reset">
          <img :src="source" alt="待处理的截图" draggable="false" />
          <template v-if="!comparing">
            <div v-for="(rect,i) in outlines" :key="'guide' + i" class="guide" :style="location(rect)"></div>
            <div v-for="(rect,i) in masks" :key="'mask' + i" class="mask" :style="location(rect)"></div>
            <div v-if="draft" class="mask draft" :style="location(draft)"></div>
          </template>
        </div>
        <p class="canvas-tip">{{ comparing ? '原图对比中，点击「返回编辑」继续' : '在图上拖动即可添加遮挡框' }}</p>
      </div>
    </section>
    <section class="panel" aria-label="遮挡设置">
      <slot name="purpose" />
      <div class="field-head">
        <h2>{{ sample ? '隐私字段' : '手动处理' }}</h2>
        <button v-if="remaining.length" class="apply" @click="select(remaining,true)">应用建议 ({{ remaining.length }})</button>
      </div>
      <template v-if="sample">
        <p class="muted">示例预设字段，勾选即可遮挡</p>
        <div class="options">
          <button v-for="field in props.fields" :key="field.id" class="option" role="checkbox"
            :aria-checked="hidden.has(field.id)" @click="select([field.id],!hidden.has(field.id))">
            <component :is="info(field).icon" />{{ info(field).label }}
            <span v-if="remaining.includes(field.id)" class="badge">建议</span>
            <span class="tick"><Check v-if="hidden.has(field.id)" /></span>
          </button>
        </div>
      </template>
      <div class="manual" v-else>
        <ScanLine />
        <p>本地识别尚未接入。请直接框选要隐藏的姓名、电话或其他内容。</p>
        <p class="muted">用途建议仅在示例图中提供。</p>
      </div>
      <div class="panel-end">
        <p v-if="message" role="status" class="feedback">{{ message }}</p>
        <p class="summary">已遮挡 <b>{{ masks.length }}</b> 处</p>
        <button class="btn primary action" :disabled="busy" @click="emit('preview')">
          {{ busy ? '正在生成…' : '预览处理结果' }}<ArrowRight />
        </button>
      </div>
    </section>
  </div>
</template>
