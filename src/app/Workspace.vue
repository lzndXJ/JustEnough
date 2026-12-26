<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Check, ChevronDown, Download, LoaderCircle, Pencil, Plus, Trash2 } from '@lucide/vue'
import type { ConfirmedFile, CustomPurposeTemplate, Edits, FieldKind, Purpose, SourceImage } from '../contracts/index.ts'
import { Editor, acceptSuggestions, clearInvalidOriginalChoices, editsEqual, fieldRows, manualReviewNotice } from '../editor/index.ts'
import { localRecognizer, sampleRecognizer } from '../ocr/index.ts'
import { applyCardPurpose, basicRules, changeMode } from '../rules/index.ts'
import { CardActions } from '../editor/index.ts'
import { photoAllowed, samplePhoto } from '../rules/index.ts'
import { cardRegions, download, renderAndVerify, type Preview } from '../output/index.ts'
import { createSession, photoIssue } from './index.ts'
import { cardGuidance, previewGuidance } from './previewGuidance.ts'
import {
  BUILTIN_PURPOSES, describeCustomTemplate, purposeOptionKey, resolvePurposeOptionKey, usePurposeTemplates,
} from './purposeTemplates.ts'
import CopyPreview from './ui/CopyPreview.vue'
import AndroidActions from './ui/AndroidActions.vue'
import type { AndroidAction, AndroidBridge } from './android.ts'
import { androidOcrPort, createAndroidRecognizer } from './androidOcr.ts'
import PurposeTemplateDialog from './ui/PurposeTemplateDialog.vue'

const props = defineProps<{
  image: SourceImage
  sample: boolean
  embedded?: boolean
  android?: AndroidBridge | undefined
  initialPurpose?: Purpose
  initialCustomTemplate?: CustomPurposeTemplate | undefined
}>()
const emit = defineEmits<{
  attach: [file: ConfirmedFile]
  change: [dirty: boolean]
  rendering: [active: boolean]
  delivering: [active: boolean]
  purposeChange: [purpose: Purpose, customTemplate: CustomPurposeTemplate | undefined]
}>()

const { templates, saveTemplate, deleteTemplate } = usePurposeTemplates()
const templateDialogOpen = ref(false)
const editingTemplate = shallowRef<CustomPurposeTemplate>()

const nativePort = props.android && !props.sample ? androidOcrPort() : undefined
const recognitionStage = ref('')
const cancelled = ref(false)
const retryDialog = ref<HTMLDialogElement>()
let recognitionRequest = 0
const wholeRecognizer = nativePort
  ? createAndroidRecognizer(nativePort, label => { recognitionStage.value = label })
  : localRecognizer
const session = createSession(
  props.image,
  props.initialPurpose ?? 'public_post',
  {
    rules: basicRules,
    renderAndVerify,
    recognizer: props.sample ? sampleRecognizer(props.image.file) : wholeRecognizer,
    regionRecognizer: localRecognizer,
    onAsyncUpdate({ invalidated }) {
      if (closed) return
      if (invalidated) discardPreview('遮挡区识别结果已更新，请核对后重新预览。')
      state.value = session.editorProps()
    },
  },
  props.initialCustomTemplate,
)
const state = shallowRef(session.editorProps())
const recognizing = computed(() => state.value.recognition === 'loading')
const recognitionStatus = computed(() => {
  if (recognizing.value) return recognitionStage.value
  if (cancelled.value) return '已取消识别，可手动框选'
  if (state.value.recognition !== 'ready') return '识别失败，请手动核对并框选'
  return state.value.fields.some(field => !field.sourceMaskId) ? '识别完成，请核对遮挡范围' : '未识别到字段，请手动框选'
})
let saved = state.value.edits
const message = ref('')
const busy = ref(false)
let delivering = false
const preview = shallowRef<Preview>()
const card = computed(() => state.value.edits.mode === 'card')
const cardNote = computed(() => cardGuidance(state.value))
const photoNotice = computed(() => {
  switch (photoIssue(state.value)) {
    case 'PHOTO_PENDING': return '正在检查整张图片，识别完成后才能生成含照片的信息卡。'
    case 'PHOTO_UNAVAILABLE': return '整图识别失败，照片可能包含隐私信息。请移除照片后继续。'
    case 'INVALID_PHOTO': return '照片与字段或遮挡框重叠，请移除照片或重新框选。'
  }
})
const cardUrl = ref('')
const cardImage = ref<HTMLImageElement>()
const cardReady = ref(false)
watch(preview, (shown, _, cleanup) => {
  cardReady.value = false
  cardUrl.value = ''
  if (!shown || !card.value) return
  try {
    const url = URL.createObjectURL(shown.file)
    cardUrl.value = url
    cleanup(() => URL.revokeObjectURL(url))
  } catch {
    previewError()
  }
})

const editor = ref<InstanceType<typeof Editor>>()
const switchDialog = ref<HTMLDialogElement>()
const modeChange = ref<Edits['mode']>()
// 原图自动保护与手动遮挡分开处理。确认前后共用经过冲突检查的同一份推荐。
const cardEntry = computed(() => {
  if (modeChange.value !== 'card') return
  const context = state.value
  const next = applyCardPurpose({ ...context, edits: changeMode(context, 'card') }, new Set())
  return { next, count: next.choices.filter(c => c.visibility !== 'hidden').length }
})
const purposeButton = ref<HTMLButtonElement>()
let editedInMode = false
const expanded = ref(!props.embedded)
const purposeSelect = ref<HTMLSelectElement>()
const purposeGroup = ref<HTMLFieldSetElement>()
const delayed = ref(false)
let generation = 0
let timer: number | undefined

const purposeKey = computed({
  get: () => purposeOptionKey(state.value.purpose, state.value.customTemplate),
  set: (value: string) => {
    const resolved = resolvePurposeOptionKey(value, templates.value)
    changePurpose(resolved.purpose, resolved.customTemplate)
  },
})

const currentPurposeMeta = computed(() => {
  if (state.value.purpose === 'custom' && state.value.customTemplate) {
    const tpl = state.value.customTemplate
    return {
      label: tpl.name,
      note: describeCustomTemplate(tpl),
      cardNote: '按自定义模板展示未遮挡的安全信息。',
    }
  }
  return BUILTIN_PURPOSES.find(item => item.id === state.value.purpose)!
})

const guidance = computed(() => previewGuidance(
  state.value, fieldRows(state.value), props.sample, manualReviewNotice(state.value.fields),
))
let closed = false

function changed() {
  // 会话已撤销旧文件，界面同步丢弃旧图片及仍在生成的请求。
  if (card.value) {
    generation++
    preview.value = undefined
    if (busy.value) finishRendering()
  }
  message.value = ''
  const next = session.editorProps()
  if (recognizing.value && next.recognition === 'unavailable') cancelled.value = true
  state.value = next
  // 用途切换可能重建相同的自动勾选。仅在编辑内容确实不同于初始或已下载副本时提醒。
  emit('change', !editsEqual(state.value.edits, saved))
}

function applyEdits(edits: Edits) {
  // 撤销到起点仍有重做记录，下载后也可能有历史，不能只比较 saved。
  editedInMode = edits.mode === state.value.edits.mode
  if (!editedInMode && edits.mode === 'card' && props.sample && !state.value.edits.cardDraft
    && edits.choices.some(c => c.fieldId === 'product' && c.visibility === 'full')
    && photoAllowed(samplePhoto, props.image, state.value.fields, edits)) {
    edits = { ...edits, cardPhoto: samplePhoto }
  }
  session.update(edits)
  changed()
}

async function update(edits: Edits) {
  if (modeChange.value) return
  if (edits.mode !== state.value.edits.mode && (edits.mode === 'card' || editedInMode)) {
    modeChange.value = edits.mode
    await nextTick()
    switchDialog.value?.showModal()
    return
  }
  applyEdits(edits)
}

async function decideMode(confirmed: boolean) {
  // 弹窗停留期间识别结果可能已更新，不能提交打开时的旧快照。
  const next = confirmed && (cardEntry.value?.next ?? clearInvalidOriginalChoices(
    changeMode(state.value, 'original'), state.value.fields,
  ))
  switchDialog.value?.close()
  modeChange.value = undefined
  if (!next) return
  applyEdits(next)
  await nextTick()
  if (next.mode === 'original') editor.value?.focusPreview()
  else focusPurpose()
}

function focusPurpose() {
  const control = purposeSelect.value
  const target = control?.offsetWidth ? control : purposeButton.value ?? purposeGroup.value?.querySelector<HTMLInputElement>('input:checked')
  target?.focus({ preventScroll: true })
}

async function expandPurpose() {
  expanded.value = true
  await nextTick()
  focusPurpose()
}

function applyOriginalSuggestions() {
  const { edits, fields, suggestions } = session.editorProps()
  if (edits.mode !== 'original') return
  const selected = new Set(edits.choices.map(choice => choice.fieldId))
  const next = acceptSuggestions(edits, suggestions.filter(item => !selected.has(item.fieldId)), fields)
  if (next !== edits) session.update({
    ...next, choices: next.choices.map(c => selected.has(c.fieldId) ? c : { ...c, automatic: true }),
  })
}

function sameTemplate(a?: CustomPurposeTemplate, b?: CustomPurposeTemplate) {
  if (a === b) return true
  if (!a || !b) return false
  return a.id === b.id && a.name === b.name && a.hideKinds.length === b.hideKinds.length
    && a.hideKinds.every((kind, idx) => kind === b.hideKinds[idx])
}

function changePurpose(purpose: Purpose, customTemplate?: CustomPurposeTemplate) {
  const nextTemplate = purpose === 'custom' ? customTemplate : undefined
  if (purpose === state.value.purpose && sameTemplate(state.value.customTemplate, nextTemplate)) return
  const edits = state.value.edits
  if (edits.mode === 'original') {
    // 只撤掉上个用途的自动勾选。手动隐藏、修正值和独立画框继续保留。
    const choices = edits.choices.filter(choice => !choice.automatic &&
      (choice.visibility === 'hidden' || choice.correctedValue !== undefined))
    session.update({ ...edits, choices })
  }
  session.changePurpose(purpose, nextTemplate)
  if (edits.mode === 'card') session.update(applyCardPurpose(session.editorProps(), new Set()))
  else applyOriginalSuggestions()
  editedInMode = false
  changed()
  emit('purposeChange', state.value.purpose, state.value.customTemplate)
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
  const savedTemplate = saveTemplate(payload)
  const wasCurrent = state.value.customTemplate?.id === savedTemplate.id
  templateDialogOpen.value = false
  editingTemplate.value = undefined
  if (!payload.id || wasCurrent) {
    changePurpose('custom', savedTemplate)
  }
}

function onDeleteTemplate(template: CustomPurposeTemplate) {
  const wasCurrent = state.value.customTemplate?.id === template.id
  deleteTemplate(template.id)
  if (wasCurrent) changePurpose('public_post')
}

async function recognize() {
  if (nativePort && document.hidden) {
    cancelled.value = true
    return
  }
  const request = ++recognitionRequest
  cancelled.value = false
  const done = session.recognize()
  state.value = session.editorProps()
  await done
  if (closed || request !== recognitionRequest) return
  state.value = session.editorProps()
  if (state.value.recognition !== 'ready') return
  discardPreview('识别结果已更新，请核对后重新预览。')
  // 用户可能已通过局部字段进入信息卡。整图结果只更新证据，不重新授予展示许可。
  if (card.value) return
  const unedited = editsEqual(state.value.edits, saved)
  applyOriginalSuggestions()
  state.value = session.editorProps()
  if (unedited) saved = state.value.edits
}

function cancelRecognition() {
  recognitionRequest++
  session.cancelRecognition()
  discardPreview('已取消识别，请核对后重新预览。')
  cancelled.value = true
  state.value = session.editorProps()
}

function retryRecognition() {
  retryDialog.value?.close()
  discardPreview('旧预览已失效，请核对结果后重新预览。')
  void recognize()
}

function discardPreview(notice: string) {
  if (!preview.value && !busy.value) return
  generation++
  back()
  if (busy.value) finishRendering()
  message.value = notice
}

function back() {
  session.backToEdit()
  preview.value = undefined
}

async function locate(id: string) {
  back()
  await nextTick()
  editor.value?.locate(id)
}

function finishRendering() {
  window.clearTimeout(timer)
  delayed.value = busy.value = false
  emit('rendering', false)
}

function cancelPreview() {
  generation++
  back()
  finishRendering()
  message.value = '已取消生成，编辑已保留。'
  void nextTick(() => editor.value?.focusPreview())
}

function previewError() {
  back()
  message.value = '无法显示副本，编辑已保留。请重新预览。'
}

// 快速改选时，旧图的加载或错误事件可能在新预览生成后才到达。
function cardImageResult(event: Event) {
  if (!card.value || !preview.value || event.currentTarget !== cardImage.value) return
  if (event.type === 'error') previewError()
  else cardReady.value = true
}

async function showPreview(keepMessage = false) {
  if (delivering || busy.value || preview.value || photoNotice.value) return
  const request = ++generation
  let result: Preview | undefined
  if (!keepMessage) message.value = ''
  busy.value = true
  emit('rendering', true)
  timer = window.setTimeout(() => {
    delayed.value = true
    if (!card.value && document.activeElement === document.body) void nextTick(() => editor.value?.focusPreview())
  }, 200)
  try {
    result = await session.preview()
  } catch (error) {
    if (closed || request !== generation) return
    const code = error instanceof Error ? error.message : ''
    if (code === 'EMPTY_MASKS') {
      message.value = props.sample ? '请先勾选字段或在图上画框。' : '请先在图上拖动，框住要隐藏的内容。'
    } else if (code === 'INVALID_PHOTO') {
      message.value = '照片与受保护区域重叠，请移除或重新框选。'
    } else if (code === 'CARD_TOO_LARGE') {
      message.value = '信息卡过长，请减少展示项或缩短修正内容后重新预览。'
    } else if (code === 'DIGEST_UNAVAILABLE') {
      message.value = '浏览器无法校验文件摘要，请通过本机地址或 HTTPS 打开页面。'
    } else if (['REVIEW_FIELD', 'INVALID_FIELD_VALUE', 'UNSUPPORTED_VISIBILITY', 'INVALID_CARD'].includes(code)) {
      message.value = '请检查字段内容、展示范围和手动遮挡，修正或隐藏冲突项后重新预览。'
    } else if (code === 'STALE_PREVIEW') {
      message.value = '编辑内容已更改，请重新预览。'
    } else {
      message.value = '副本生成或校验失败，编辑已保留。请重新预览。'
    }
  } finally {
    if (!closed && request === generation) finishRendering()
  }
  await nextTick()
  if (closed || request !== generation) return
  if (!card.value && (document.activeElement === document.body || result)) editor.value?.focusPreview()
  preview.value = result
}

async function confirm(action?: AndroidAction) {
  const shown = preview.value
  if (delivering || !shown || (card.value && !cardReady.value)) return
  if (!!props.android !== !!action) return
  let file: ConfirmedFile
  try {
    file = session.confirm(shown)
  } catch {
    back()
    message.value = '文件已失效，请重新预览。'
    return
  }
  preview.value = undefined
  if (props.embedded) {
    emit('attach', file)
    return
  }
  if (props.android && action) {
    const snapshot = state.value.edits
    delivering = true
    emit('delivering', true)
    try {
      await props.android.deliver(action, file, shown.sha256)
      if (closed) return
      if (action === 'save') {
        message.value = '副本已保存到相册的 JustEnough 文件夹。'
        saved = snapshot
        emit('change', !editsEqual(state.value.edits, saved))
      } else {
        message.value = '已打开系统分享菜单，副本未保存到相册。'
      }
    } catch {
      message.value = '副本交付失败，编辑已保留。请重新预览后再试。'
      return
    } finally {
      delivering = false
      if (!closed) emit('delivering', false)
    }
    if (card.value && state.value.edits === snapshot) void showPreview(true)
    return
  }
  try {
    download(file)
    message.value = '已发起下载，请在浏览器中查看。'
    saved = state.value.edits
    emit('change', false)
    if (card.value) void showPreview(true)
  } catch {
    message.value = '下载未能启动，请检查浏览器下载设置后重新预览。'
  }
}

// 原生端口返回后，备用 Worker 仍可能在运行。整图任务跨两个引擎共用会话取消。
function stopWhenHidden(event: Event) {
  if (recognizing.value && (event.type === 'pagehide' || document.hidden)) cancelRecognition()
}

if (nativePort) {
  document.addEventListener('visibilitychange', stopWhenHidden)
  window.addEventListener('pagehide', stopWhenHidden)
}
void recognize()
onBeforeUnmount(() => {
  closed = true
  if (nativePort) {
    document.removeEventListener('visibilitychange', stopWhenHidden)
    window.removeEventListener('pagehide', stopWhenHidden)
  }
  window.clearTimeout(timer)
  session.close()
})
</script>

<template>
  <Editor ref="editor" v-bind="state" :sample="sample" :busy="busy" :message="message" :class="{ previewing: !!preview && !card }"
    @update:edits="update" @preview="showPreview()">
    <template v-if="nativePort" #recognition>
      <div class="native-ocr mask-ocr-head">
        <span role="status"><LoaderCircle v-if="recognizing" class="spin" />{{ recognitionStatus }}</span>
        <button v-if="recognizing" type="button" class="mask-ocr-link" @click="cancelRecognition">取消识别</button>
        <button v-else type="button" class="mask-ocr-link" :disabled="busy"
          @click="state.fields.length || card ? retryDialog?.showModal() : retryRecognition()">重新识别</button>
      </div>
    </template>
    <template #card-preview="{ commit, edit, photo }">
      <p v-if="photoNotice" class="card-empty" role="status">{{ photoNotice }}</p>
      <template v-else-if="cardUrl">
        <div class="card-sheet">
          <img ref="cardImage" :key="cardUrl" :src="cardUrl" alt="即将交付的处理副本" draggable="false"
            @load="cardImageResult" @error="cardImageResult" />
          <CardActions v-if="preview && cardReady" :regions="cardRegions(preview.file) ?? []"
            :edits="state.edits" :fields="state.fields" @change="commit" @edit="edit" @photo="photo" />
        </div>
        <p id="preview-guidance">{{ cardNote }}</p>
      </template>
      <p v-else class="card-empty" role="status">{{ busy ? '正在生成信息卡…' : '预览已暂停' }}</p>
    </template>
    <template #card-action>
      <button v-if="photoNotice" type="button" class="btn secondary action" disabled>暂不可生成</button>
      <button v-else-if="!busy && !preview" class="btn secondary action" type="button" @click="showPreview()">重新生成</button>
      <AndroidActions v-else-if="android" :disabled="!cardReady || busy" @confirm="confirm" />
      <button v-else class="btn primary action" type="button" :disabled="!cardReady || busy"
        aria-describedby="preview-guidance" @click="confirm()">
        <template v-if="embedded"><Check />确认并填入网页</template>
        <template v-else><Download />确认并下载</template>
      </button>
    </template>
    <template #purpose>
      <button v-if="!expanded" ref="purposeButton" class="purpose-change" type="button"
        :title="card ? currentPurposeMeta.cardNote : currentPurposeMeta.note" @click="expandPurpose">
        {{ currentPurposeMeta.label }} <span>· 更改</span>
      </button>
      <template v-else>
        <fieldset ref="purposeGroup" class="purpose-group">
          <legend>分享用途</legend>
          <div class="purposes">
            <label v-for="item in BUILTIN_PURPOSES" :key="item.id" :title="card ? item.cardNote : item.note">
              <input v-model="purposeKey" type="radio" name="purpose" :value="item.id" />
              {{ item.label }}
            </label>
          </div>
          <div v-if="templates.length" class="custom-purposes">
            <div v-for="tpl in templates" :key="tpl.id" class="custom-purpose-row"
              :class="{ active: purposeKey === 'template:' + tpl.id }">
              <label :title="describeCustomTemplate(tpl)">
                <input v-model="purposeKey" type="radio" name="purpose" :value="'template:' + tpl.id" />
                <span>{{ tpl.name }}</span>
              </label>
              <button type="button" class="icon mini" :aria-label="'编辑模板 ' + tpl.name" :title="'编辑模板 ' + tpl.name"
                @click="openEditTemplate(tpl)"><Pencil /></button>
              <button type="button" class="icon mini" :aria-label="'删除模板 ' + tpl.name" :title="'删除模板 ' + tpl.name"
                @click="onDeleteTemplate(tpl)"><Trash2 /></button>
            </div>
          </div>
          <button type="button" class="custom-purpose-add" @click="openCreateTemplate">
            <Plus />新建自定义模板
          </button>
        </fieldset>
        <div class="purpose-compact-wrap">
          <label class="purpose-compact">
            <select ref="purposeSelect" v-model="purposeKey" aria-label="分享用途">
              <option v-for="item in BUILTIN_PURPOSES" :key="item.id" :value="item.id">{{ item.label }}</option>
              <option v-for="tpl in templates" :key="tpl.id" :value="'template:' + tpl.id">{{ tpl.name }}</option>
            </select>
            <ChevronDown aria-hidden="true" />
          </label>
          <template v-if="state.purpose === 'custom' && state.customTemplate">
            <button type="button" class="icon compact-template-btn"
              :aria-label="'编辑当前模板 ' + state.customTemplate.name"
              :title="'编辑模板 ' + state.customTemplate.name"
              @click="openEditTemplate(state.customTemplate)"><Pencil /></button>
            <button type="button" class="icon compact-template-btn danger"
              :aria-label="'删除当前模板 ' + state.customTemplate.name"
              :title="'删除模板 ' + state.customTemplate.name"
              @click="onDeleteTemplate(state.customTemplate)"><Trash2 /></button>
          </template>
          <button type="button" class="icon compact-template-btn" aria-label="新建自定义模板" title="新建自定义模板"
            @click="openCreateTemplate"><Plus /></button>
        </div>
      </template>
    </template>
    <template v-if="delayed" #progress>
      <button type="button" class="btn secondary action cancel-preview" @click="cancelPreview">
        <LoaderCircle class="spin" />生成中 · 取消
      </button>
    </template>
  </Editor>
  <CopyPreview v-if="preview && !card" :file="preview.file" :mode="embedded ? 'attach' : android ? 'android' : 'download'"
    :guidance="guidance" @locate="locate"
    @cancel="back" @confirm="confirm" @error="previewError" />
  <PurposeTemplateDialog v-if="templateDialogOpen" :editing="editingTemplate"
    @save="onSaveTemplate" @close="templateDialogOpen = false" />
  <dialog v-if="nativePort" ref="retryDialog" class="dialog replace-dialog" aria-labelledby="retry-title"
    aria-describedby="retry-description">
    <div class="dialog-head"><h2 id="retry-title">重新识别图片？</h2></div>
    <p id="retry-description">识别成功后将保留手动框和已遮挡的位置，重置字段选择和信息卡编辑。期间更改字段、模式或用途会取消本次重试，保留新编辑。</p>
    <div class="dialog-actions">
      <button type="button" class="btn primary" autofocus @click="retryDialog?.close()">继续编辑</button>
      <button type="button" class="btn secondary" @click="retryRecognition">确认重新识别</button>
    </div>
  </dialog>
  <dialog v-if="modeChange" ref="switchDialog" class="dialog replace-dialog" aria-labelledby="mode-title"
    aria-describedby="mode-description" @cancel.prevent="decideMode(false)">
    <div class="dialog-head">
      <h2 id="mode-title">{{ modeChange === 'card' ? '切换到信息卡？' : '返回原图？' }}</h2>
    </div>
    <p id="mode-description">
      切换会清空撤销和重做记录，保留手动框。
      <template v-if="cardEntry">
        将按当前用途和你的展示限制生成信息卡，预计展示 {{ cardEntry.count }} 项。进入后可以继续调整。
      </template>
      <template v-else>将保留原图编辑，并按当前用途和你在卡片中设置的限制调整遮挡。卡片全文展示不会解除原图遮挡。</template>
    </p>
    <div class="dialog-actions">
      <button type="button" class="btn primary" autofocus @click="decideMode(false)">继续编辑</button>
      <button type="button" class="btn secondary" @click="decideMode(true)">{{ modeChange === 'card' ? '进入信息卡' : '确认返回' }}</button>
    </div>
  </dialog>
</template>
