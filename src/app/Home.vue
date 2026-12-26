<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ArrowRight, CircleAlert, ImagePlus, LoaderCircle, Pencil, Plus, ReceiptText, RotateCcw, Share2, ShieldCheck, Trash2, X } from '@lucide/vue'
import type { CustomPurposeTemplate, FieldKind, Purpose, SourceImage } from '../contracts/index.ts'
import { readImage } from './index.ts'
import { androidPort, connectAndroid, type AndroidBridge } from './android.ts'
import { prepareAndroidOcr } from './androidOcr.ts'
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
const version = ref(0)
const dirty = ref(false)
const loading = ref(false)
const showLoading = ref(false)
let loadingTimer: number | undefined
const rendering = ref(false)
const error = ref('')
const port = androidPort()
const android = shallowRef<AndroidBridge>()
const importing = ref(false)
const delivering = ref(false)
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
  if (port && !next.sample && nextStage === 'purpose') prepareAndroidOcr('warmup')
  version.value++
  dirty.value = false
}

function onWorkspacePurposeChange(purpose: Purpose, customTemplate: CustomPurposeTemplate | undefined) {
  selectedPurpose.value = purpose
  selectedCustomTemplate.value = purpose === 'custom' ? customTemplate : undefined
}

function resetToPicker() {
  if (port && !current.value?.sample && stage.value === 'purpose') prepareAndroidOcr('release')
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
  if (pendingReset.value) {
    pendingReset.value = false
    if (confirmed) resetToPicker()
    return
  }
  if (confirmed && pending.value) applyImage(pending.value, stage.value === 'edit' ? 'edit' : 'purpose')
  pending.value = undefined
}

async function load(file?: File) {
  if (loading.value || rendering.value || importing.value || delivering.value || pending.value || pendingReset.value) return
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

function androidBack() {
  const dialog = document.activeElement?.closest('dialog[open]')
    ?? [...document.querySelectorAll('dialog[open]')].at(-1)
  if (dialog instanceof HTMLDialogElement) {
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close()
  } else if (loading.value || rendering.value || delivering.value) {
    return true
  } else if (stage.value === 'pick') return false
  else requestResetToPicker()
  return true
}

onMounted(() => {
  if (port) android.value = connectAndroid(port, {
    canImport: () => !loading.value && !rendering.value && !delivering.value && !document.querySelector('dialog[open]'),
    importing: active => { importing.value = active },
    load: file => { void load(file) },
    error: notice => { error.value = notice },
    back: androidBack,
  })
  window.addEventListener('beforeunload', warnBeforeLeaving)
})
onBeforeUnmount(() => {
  android.value?.close()
  window.removeEventListener('beforeunload', warnBeforeLeaving)
  window.clearTimeout(loadingTimer)
  disposed = true
})
</script>

<template>
  <div v-if="importing || delivering" class="android-progress" role="status">
    <LoaderCircle class="spin" />{{ importing ? '正在读取相册图片…' : '正在核对并交付副本…' }}
  </div>
  <section class="home" aria-label="截图处理" :inert="importing || delivering">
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
      <div class="picker-card" :class="{ 'gallery-picker': port }">
        <div class="picker-icon" aria-hidden="true"><ShieldCheck v-if="port" /><ImagePlus v-else /></div>
        <h1>{{ port ? '相册隐私遮挡' : '拖入或粘贴截图' }}</h1>
        <p v-if="port" class="muted">在本机遮挡敏感信息，原图保持不变。</p>
        <div class="picker-actions">
          <ImagePicker primary :label="port ? '从相册选择图片' : '选择本地图片'" :loading="showLoading" :disabled="loading"
            @select="load" @error="error = $event" />
          <button type="button" class="btn secondary sample-entry" :disabled="loading" @click="load()">
            <LoaderCircle v-if="showLoading" class="spin" /><ReceiptText v-else />使用示例订单
          </button>
        </div>
        <div v-if="port" class="gallery-tip">
          <Share2 aria-hidden="true" />
          <p>也可以在系统相册点「分享」，选择 JustEnough。核对遮挡后，再分享或保存副本。</p>
        </div>
      </div>
    </div>

    <div v-else-if="stage === 'purpose' && current" class="purpose-stage">
      <aside class="purpose-thumb" aria-label="已选截图">
        <img v-if="previewUrl" :src="previewUrl" :alt="current.source.file.name" :title="current.source.file.name" draggable="false" />
      </aside>
      <div class="purpose-picker-panel">
        <h1>选择分享用途</h1>
        <div class="purpose-card-grid" role="group" aria-label="内置分享用途模板">
          <button v-for="item in BUILTIN_PURPOSES" :key="item.id" type="button" class="purpose-card"
            :data-purpose-option="item.id" @click="chooseBuiltinPurpose(item.id)">
            <div class="purpose-card-top">
              <strong>{{ item.label }}</strong>
              <ArrowRight aria-hidden="true" />
            </div>
            <p class="purpose-card-note">{{ item.note }}</p>
          </button>
        </div>

        <section class="custom-templates-section" aria-label="自定义模板">
          <div class="custom-templates-head">
            <h2 v-if="templates.length">我的模板</h2>
            <button type="button" class="btn secondary" @click="openCreateTemplate">
              <Plus />新建自定义模板
            </button>
          </div>
          <div v-if="templates.length" class="custom-template-grid">
            <div v-for="tpl in templates" :key="tpl.id" class="custom-template-card" :data-template-id="tpl.id">
              <button type="button" class="custom-template-trigger" @click="chooseCustomTemplate(tpl)">
                <div class="purpose-card-top">
                  <strong>{{ tpl.name }}</strong>
                  <ArrowRight aria-hidden="true" />
                </div>
                <p class="purpose-card-note">{{ describeCustomTemplate(tpl) }}</p>
              </button>
              <div class="custom-template-actions">
                <button type="button" class="icon" :aria-label="'编辑模板 ' + tpl.name" :title="'编辑模板 ' + tpl.name"
                  @click="openEditTemplate(tpl)"><Pencil /></button>
                <button type="button" class="icon danger" :aria-label="'删除模板 ' + tpl.name" :title="'删除模板 ' + tpl.name"
                  @click="onRemoveTemplate(tpl)"><Trash2 /></button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>

    <div v-else-if="stage === 'edit' && current" :inert="loading">
      <Workspace :key="version" :image="current.source" :sample="current.sample"
        :android="android" @delivering="delivering = $event"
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
      <h2 id="replace-title">{{ pendingReset ? '返回重新选图？' : '更换当前图片？' }}</h2>
      <button type="button" class="icon" aria-label="取消换图" @click="decide(false)"><X /></button>
    </div>
    <p id="replace-description">
      <template v-if="pendingReset">当前修改还没有{{ port ? '保存' : '下载' }}，返回选图后会清空当前图片的遮挡和编辑记录。</template>
      <template v-else>更换为「{{ pending?.source.file.name }}」后，当前图片的遮挡和编辑记录将被清空。</template>
    </p>
    <div class="dialog-actions">
      <button type="button" class="btn primary" autofocus @click="decide(false)">继续编辑</button>
      <button type="button" class="btn secondary discard" @click="decide(true)">
        {{ pendingReset ? '确认返回' : '确认更换' }}
      </button>
    </div>
  </dialog>
</template>

<style scoped>
.gallery-picker { border-style: solid; gap: 10px; padding: 32px 20px 20px; }
.gallery-picker .picker-actions { display: grid; width: min(100%, 320px); gap: 8px; }
.gallery-tip {
  display: flex;
  gap: 12px;
  text-align: left;
  border-top: 1px solid var(--line);
  padding-top: 16px;
  margin-top: 10px;
  color: var(--body);
  font-size: var(--text-sm);
  line-height: 1.7;
}
.gallery-tip svg { margin-top: 3px; }
.android-progress {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: var(--page);
}
</style>
