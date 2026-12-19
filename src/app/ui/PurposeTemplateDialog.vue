<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Check, X } from '@lucide/vue'
import type { CustomPurposeTemplate, FieldKind } from '../../contracts/index.ts'
import { DEFAULT_CUSTOM_HIDE_KINDS, TEMPLATE_FIELD_OPTIONS } from '../purposeTemplates.ts'

const props = defineProps<{
  editing?: CustomPurposeTemplate | undefined
  submitLabel?: string | undefined
}>()
const emit = defineEmits<{
  save: [payload: { id?: string; name: string; hideKinds: FieldKind[] }]
  close: []
}>()

const dialog = ref<HTMLDialogElement>()
const nameInput = ref<HTMLInputElement>()
const name = ref(props.editing?.name ?? '')
const selectedKinds = ref<FieldKind[]>(
  props.editing ? [...props.editing.hideKinds] : [...DEFAULT_CUSTOM_HIDE_KINDS],
)
const error = ref('')

const isEditing = computed(() => !!props.editing)
const canSubmit = computed(() => name.value.trim().length > 0 && selectedKinds.value.length > 0)

function isChecked(kind: FieldKind) {
  return selectedKinds.value.includes(kind)
}

function toggleKind(kind: FieldKind) {
  error.value = ''
  if (isChecked(kind)) {
    selectedKinds.value = selectedKinds.value.filter(item => item !== kind)
  } else {
    selectedKinds.value = [...selectedKinds.value, kind]
  }
}

function submit() {
  const trimmed = name.value.trim()
  if (!trimmed) {
    error.value = '请先输入模板名称。'
    nameInput.value?.focus()
    return
  }
  if (!selectedKinds.value.length) {
    error.value = '请至少选择一项需要自动识别并遮挡的信息。'
    return
  }
  emit('save', {
    ...(props.editing ? { id: props.editing.id } : {}),
    name: trimmed,
    hideKinds: [...selectedKinds.value],
  })
}

onMounted(() => {
  dialog.value?.showModal()
  nameInput.value?.focus()
})
onBeforeUnmount(() => dialog.value?.close())
</script>

<template>
  <dialog ref="dialog" class="dialog template-dialog" aria-labelledby="template-dialog-title"
    @cancel.prevent="emit('close')">
    <div class="dialog-head">
      <h2 id="template-dialog-title">{{ isEditing ? '编辑自定义模板' : '新建自定义模板' }}</h2>
      <button type="button" class="icon" aria-label="关闭模板编辑" @click="emit('close')"><X /></button>
    </div>
    <form class="template-form" @submit.prevent="submit">
      <div class="template-field">
        <label for="template-name">模板名称</label>
        <input id="template-name" ref="nameInput" v-model="name" type="text" maxlength="24" autocomplete="off"
          placeholder="例如：发朋友圈、报销存档" @input="error = ''" />
      </div>
      <fieldset class="template-kinds">
        <legend>自动识别并遮挡以下信息</legend>
        <p class="muted">进入微调编辑后，系统会自动识别并勾选下列已选信息，其余信息默认保留。</p>
        <div class="template-kind-grid">
          <button v-for="item in TEMPLATE_FIELD_OPTIONS" :key="item.kind" type="button" role="checkbox"
            class="template-kind-option" :aria-checked="isChecked(item.kind)"
            :class="{ checked: isChecked(item.kind) }" @click="toggleKind(item.kind)">
            <span class="tick" aria-hidden="true"><Check v-if="isChecked(item.kind)" /></span>
            <span class="template-kind-copy">
              <strong>{{ item.label }}</strong>
              <span>{{ item.hint }}</span>
            </span>
          </button>
        </div>
      </fieldset>
      <p v-if="error" class="template-error" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" class="btn secondary" @click="emit('close')">取消</button>
        <button type="submit" class="btn primary" :disabled="!canSubmit">
          {{ submitLabel ?? (isEditing ? '保存修改' : '保存并应用') }}
        </button>
      </div>
    </form>
  </dialog>
</template>
