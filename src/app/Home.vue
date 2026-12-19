<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { ArrowLeft, ArrowRight, CircleAlert, ImagePlus, LoaderCircle, Pencil, Plus, RotateCcw, SlidersHorizontal, Sparkles, Trash2, X } from '@lucide/vue'
import type { CustomPurposeTemplate, FieldKind, Purpose, SourceImage } from '../contracts/index.ts'
import { readImage } from './index.ts'
import {
  BUILTIN_PURPOSES, describeCustomTemplate, usePurposeTemplates,
} from './purposeTemplates.ts'
import { fileSize, ImagePicker, PurposeTemplateDialog, sampleOrder, Workspace } from './ui/index.ts'

interface Selection {
  source: SourceImage
  sample: boolean
}

type Stage = 'pick' | 'purpose' | 'edit'

const stage = ref<Stage>('pick')
const current = shallowRef<Selection>()
const pending = shallowRef<Selection>()
const pendingReset = ref(false)
const selectedPurpose = ref<Purpose>('public_post')
const selectedCustomTemplate = shallowRef<CustomPurposeTemplate>()
const replaceDialog = ref<HTMLDialogElement>()
const resolveLeave = shallowRef<(confirmed: boolean) => void>()
const version = ref(0)
const dirty = ref(false)
const loading = ref(false)
const showLoading = ref(false)
let loadingTimer: number | undefined
const rendering = ref(false)
const error = ref('')
let disposed = false

const previewUrl = ref('')
watch([stage, current], ([currentStage, next], _, onCleanup) => {
  previewUrl.value = ''
  if (currentStage !== 'purpose' || !next) return
  const url = URL.createObjectURL(next.source.file)
  previewUrl.value = url
  onCleanup(() => URL.revokeObjectURL(url))
})

const { templates, saveTemplate, deleteTemplate } = usePurposeTemplates()
const templateDialogOpen = ref(false)
const editingTemplate = shallowRef<CustomPurposeTemplate>()

function applyImage(next: Selection, nextStage: Stage) {
  if (selectedPurpose.value === 'custom' && selectedCustomTemplate.value) {
    const live = templates.value.find(item => item.id === selectedCustomTemplate.value?.id)
    if (live) {
      selectedCustomTemplate.value = live
    } else {
      selectedPurpose.value = 'public_post'
      selectedCustomTemplate.value = undefined
    }
  }
  current.value = next
  stage.value = nextStage
  version.value++
  dirty.value = false
}

function onWorkspacePurposeChange(purpose: Purpose, customTemplate: CustomPurposeTemplate | undefined) {
  selectedPurpose.value = purpose
  selectedCustomTemplate.value = purpose === 'custom' ? customTemplate : undefined
}

function resetToPicker() {
  current.value = undefined
  stage.value = 'pick'
  dirty.value = false
  error.value = ''
}

function requestResetToPicker() {
  if (stage.value === 'edit' && dirty.value) {
    pendingReset.value = true
    replaceDialog.value?.showModal()
    return
  }
  resetToPicker()
}

function chooseBuiltinPurpose(purpose: Purpose) {
  selectedPurpose.value = purpose
  selectedCustomTemplate.value = undefined
  stage.value = 'edit'
  version.value++
  dirty.value = false
}

function chooseCustomTemplate(template: CustomPurposeTemplate) {
  selectedPurpose.value = 'custom'
  selectedCustomTemplate.value = template
  stage.value = 'edit'
  version.value++
  dirty.value = false
}

function openCreateTemplate() {
  editingTemplate.value = undefined
  templateDialogOpen.value = true
}

function openEditTemplate(template: CustomPurposeTemplate) {
  editingTemplate.value = template
  templateDialogOpen.value = true
}

function onSaveTemplate(payload: { id?: string; name: string; hideKinds: FieldKind[] }) {
  const saved = saveTemplate(payload)
  const wasEditing = !!payload.id
  templateDialogOpen.value = false
  editingTemplate.value = undefined
  if (!wasEditing) {
    chooseCustomTemplate(saved)
  } else if (selectedCustomTemplate.value?.id === saved.id) {
    selectedCustomTemplate.value = saved
  }
}

function onRemoveTemplate(template: CustomPurposeTemplate) {
  deleteTemplate(template.id)
  if (selectedCustomTemplate.value?.id === template.id) {
    selectedCustomTemplate.value = undefined
  }
}

function decide(confirmed: boolean) {
  replaceDialog.value?.close()
  if (resolveLeave.value) {
    resolveLeave.value(confirmed)
    resolveLeave.value = undefined
    return
  }
  if (pendingReset.value) {
    pendingReset.value = false
    if (confirmed) resetToPicker()
    return
  }
  if (confirmed && pending.value) applyImage(pending.value, stage.value === 'edit' ? 'edit' : 'purpose')
  pending.value = undefined
}

onBeforeRouteLeave(async () => {
  if (stage.value !== 'edit' || !dirty.value) return true
  if (pending.value || pendingReset.value || resolveLeave.value || loading.value || !replaceDialog.value) return false
  const decision = new Promise<boolean>(resolve => { resolveLeave.value = resolve })
  await nextTick()
  replaceDialog.value?.showModal()
  return decision
})

async function load(file?: File) {
  if (loading.value || rendering.value || pending.value || pendingReset.value || resolveLeave.value) return
  const opener = document.activeElement
  loading.value = true
  loadingTimer = window.setTimeout(() => { showLoading.value = true }, 180)
  error.value = ''
  try {
    const source = await readImage(file ?? await sampleOrder())
    if (disposed) return
    const next = { source, sample: !file }
    // 先验证新图片，读取失败或取消替换都不销毁旧会话。
    if (stage.value === 'edit' && dirty.value) {
      pending.value = next
    } else if (stage.value === 'edit') {
      applyImage(next, 'edit')
    } else {
      applyImage(next, 'purpose')
    }
  } catch (cause) {
    error.value = file && cause instanceof Error ? cause.message : '示例订单加载失败，请重试或导入自己的图片。'
  } finally {
    window.clearTimeout(loadingTimer)
    showLoading.value = loading.value = false
  }
  await nextTick()
  if (disposed) return
  if (opener instanceof HTMLButtonElement && document.activeElement === document.body) {
    opener.focus({ preventScroll: true })
  }
  if (pending.value) replaceDialog.value?.showModal()
}

function warnBeforeLeaving(event: BeforeUnloadEvent) {
  if (stage.value === 'edit' && dirty.value) {
    event.preventDefault()
    event.returnValue = true
  }
}

onMounted(() => {
  window.addEventListener('beforeunload', warnBeforeLeaving)
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', warnBeforeLeaving)
  window.clearTimeout(loadingTimer)
  disposed = true
  resolveLeave.value?.(false)
})
</script>

<template>
  <section class="home" aria-label="截图处理">
    <div v-if="stage === 'edit' && current" class="file-bar">
      <div class="file-info">
        <h1 :title="[current.source.file.name, current.source.width + ' × ' + current.source.height + ' px', fileSize(current.source.file)].join(' · ')">
          {{ current.source.file.name }}
        </h1>
        <p v-if="!current.sample" class="dimensions">
          <span>{{ current.source.width }} × {{ current.source.height }} px</span>
          <span class="sep" aria-hidden="true">/</span>
          <span>{{ fileSize(current.source.file) }}</span>
        </p>
      </div>
      <div class="file-actions">
        <button type="button" class="btn subtle" :disabled="loading || rendering" @click="requestResetToPicker">
          <ArrowLeft />重新选图
        </button>
        <button v-if="!current.sample" type="button" class="btn subtle reset" aria-label="载入示例" title="载入示例"
          :disabled="loading || rendering" @click="load()"><RotateCcw /></button>
        <ImagePicker :label="current.sample ? '选择图片' : '更换图片'" :loading="showLoading"
          :disabled="rendering || loading" @select="load" @error="error = $event" />
      </div>
    </div>

    <div v-else-if="stage === 'purpose' && current" class="flow-head">
      <button type="button" class="btn subtle" :disabled="loading" @click="resetToPicker">
        <ArrowLeft />返回选图
      </button>
      <div class="file-actions">
        <ImagePicker label="更换图片" :loading="showLoading" :disabled="loading" @select="load" @error="error = $event" />
      </div>
    </div>

    <div v-if="error" class="alert" role="alert">
      <CircleAlert /><span>{{ error }}</span>
      <button type="button" class="icon" aria-label="关闭提示" @click="error = ''"><X /></button>
    </div>

    <div v-if="stage === 'pick'" class="picker-stage">
      <div class="picker-card">
        <div class="picker-icon" aria-hidden="true"><ImagePlus /></div>
        <h1>选择要处理的截图</h1>
        <p class="muted picker-desc">支持拖入、粘贴或选择一张 JPEG / PNG 图片（上限 15 MB）。所有识别与遮挡均在本机浏览器中完成，图片不会上传。</p>
        <div class="picker-actions">
          <ImagePicker label="选择本地图片" :loading="showLoading" :disabled="loading"
            @select="load" @error="error = $event" />
          <button type="button" class="btn primary sample-entry" :disabled="loading" @click="load()">
            <LoaderCircle v-if="showLoading" class="spin" /><Sparkles v-else />使用示例订单
          </button>
        </div>
        <p class="picker-tip">下一步：选择分享用途或自定义自动遮挡模板，随后进入微调编辑。</p>
      </div>
    </div>

    <div v-else-if="stage === 'purpose' && current" class="purpose-stage">
      <aside class="purpose-preview-card" aria-label="已选截图">
        <div class="purpose-thumb">
          <img v-if="previewUrl" :src="previewUrl" :alt="current.source.file.name" draggable="false" />
        </div>
        <div class="purpose-meta">
          <strong :title="current.source.file.name">{{ current.source.file.name }}</strong>
          <p class="muted">{{ current.source.width }} × {{ current.source.height }} px · {{ fileSize(current.source.file) }}</p>
        </div>
      </aside>
      <div class="purpose-picker-panel">
        <div class="purpose-stage-head">
          <h1>选择分享用途模板</h1>
          <p class="muted">选择以下任一模板后，系统将按对应规则自动识别并遮挡敏感信息，进入微调编辑界面。</p>
        </div>
        <div class="purpose-card-grid" role="group" aria-label="内置分享用途模板">
          <button v-for="item in BUILTIN_PURPOSES" :key="item.id" type="button" class="purpose-card"
            :data-purpose-option="item.id" @click="chooseBuiltinPurpose(item.id)">
            <div class="purpose-card-top">
              <strong>{{ item.label }}</strong>
              <span class="purpose-card-badge">{{ item.badge }}</span>
            </div>
            <p class="purpose-card-note">{{ item.note }}</p>
            <span class="purpose-card-enter">进入微调编辑<ArrowRight /></span>
          </button>
        </div>

        <section class="custom-templates-section" aria-label="自定义模板">
          <div class="custom-templates-head">
            <div>
              <h2><SlidersHorizontal />自定义自动遮挡模板</h2>
              <p class="muted">自由命名并指定需要自动识别并遮挡的信息类型，保存后可反复使用。</p>
            </div>
            <button type="button" class="btn secondary" @click="openCreateTemplate">
              <Plus />新建自定义模板
            </button>
          </div>
          <div v-if="templates.length" class="custom-template-grid">
            <div v-for="tpl in templates" :key="tpl.id" class="custom-template-card" :data-template-id="tpl.id">
              <button type="button" class="custom-template-trigger" @click="chooseCustomTemplate(tpl)">
                <div class="purpose-card-top">
                  <strong>{{ tpl.name }}</strong>
                  <span class="purpose-card-badge">自定义 · {{ tpl.hideKinds.length }} 项</span>
                </div>
                <p class="purpose-card-note">{{ describeCustomTemplate(tpl) }}</p>
                <span class="purpose-card-enter">使用此模板进入编辑<ArrowRight /></span>
              </button>
              <div class="custom-template-actions">
                <button type="button" class="icon" :aria-label="'编辑模板 ' + tpl.name" :title="'编辑模板 ' + tpl.name"
                  @click="openEditTemplate(tpl)"><Pencil /></button>
                <button type="button" class="icon danger" :aria-label="'删除模板 ' + tpl.name" :title="'删除模板 ' + tpl.name"
                  @click="onRemoveTemplate(tpl)"><Trash2 /></button>
              </div>
            </div>
          </div>
          <button v-else type="button" class="custom-template-empty" @click="openCreateTemplate">
            <Plus />
            <span>还没有自定义模板，点击创建一个专属自动遮挡模板</span>
          </button>
        </section>
      </div>
    </div>

    <div v-else-if="stage === 'edit' && current" :inert="loading">
      <Workspace :key="version" :image="current.source" :sample="current.sample"
        :initial-purpose="selectedPurpose" :initial-custom-template="selectedCustomTemplate"
        @change="dirty = $event" @rendering="rendering = $event" @purpose-change="onWorkspacePurposeChange" />
    </div>
  </section>

  <PurposeTemplateDialog v-if="templateDialogOpen" :editing="editingTemplate"
    :submit-label="editingTemplate ? '保存修改' : '保存并进入编辑'"
    @save="onSaveTemplate" @close="templateDialogOpen = false" />

  <dialog class="dialog replace-dialog" ref="replaceDialog" aria-labelledby="replace-title" aria-describedby="replace-description"
    @cancel.prevent="decide(false)">
    <div class="dialog-head">
      <h2 id="replace-title">{{ resolveLeave ? '离开截图处理页？' : pendingReset ? '返回重新选图？' : '更换当前图片？' }}</h2>
      <button type="button" class="icon" :aria-label="resolveLeave ? '取消离开' : '取消换图'" @click="decide(false)"><X /></button>
    </div>
    <p id="replace-description">
      <template v-if="resolveLeave">当前修改还没有下载，离开后会清空编辑记录。</template>
      <template v-else-if="pendingReset">当前修改还没有下载，返回选图后会清空当前图片的遮挡和编辑记录。</template>
      <template v-else>更换为「{{ pending?.source.file.name }}」后，当前图片的遮挡和编辑记录将被清空。</template>
    </p>
    <div class="dialog-actions">
      <button type="button" class="btn primary" autofocus @click="decide(false)">继续编辑</button>
      <button type="button" class="btn secondary discard" @click="decide(true)">
        {{ resolveLeave ? '放弃并离开' : pendingReset ? '确认返回' : '确认更换' }}
      </button>
    </div>
  </dialog>
</template>
