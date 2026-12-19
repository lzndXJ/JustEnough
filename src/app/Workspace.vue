<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Check, ChevronDown, Download, LoaderCircle } from '@lucide/vue'
import type { ConfirmedFile, Edits, Purpose, SourceImage } from '../contracts/index.ts'
import { Editor, acceptSuggestions, editsEqual, fieldRows, manualReviewNotice } from '../editor/index.ts'
import { localRecognizer, sampleRecognizer } from '../ocr/index.ts'
import { applyCardPurpose, basicRules } from '../rules/index.ts'
import { download, renderAndVerify, type Preview } from '../output/index.ts'
import { createSession } from './index.ts'
import { cardGuidance, previewGuidance } from './previewGuidance.ts'
import CopyPreview from './ui/CopyPreview.vue'

const props = defineProps<{
  image: SourceImage
  sample: boolean
  embedded?: boolean
  initialPurpose?: Purpose
}>()
const emit = defineEmits<{
  attach: [file: ConfirmedFile]
  change: [dirty: boolean]
  rendering: [active: boolean]
}>()
const purposes = [
  { id: 'public_post', label: '公开晒单', note: '自动勾选姓名、手机号、地址、订单号、金额和时间。', cardNote: '推荐展示商品和价格区间。' },
  { id: 'recommend', label: '推荐朋友', note: '自动勾选收件信息、订单号和时间，可保留价格。', cardNote: '推荐展示商品和实际金额。' },
  { id: 'customer_support', label: '联系客服', note: '自动勾选收件信息，可保留订单号、金额和时间供客服核对。', cardNote: '推荐展示商品、订单编号、金额和时间。' },
  { id: 'custom', label: '自己选择', note: '仅保留手动遮挡，可自行勾选或框选。', cardNote: '清空推荐，自行选择展示内容。' },
] as const
const session = createSession(props.image, props.initialPurpose ?? 'public_post', {
  rules: basicRules, renderAndVerify,
  recognizer: props.sample ? sampleRecognizer(props.image.file) : localRecognizer,
  regionRecognizer: localRecognizer,
  onAsyncUpdate({ invalidated }) {
    if (closed) return
    if (invalidated) discardPreview('遮挡区识别结果已更新，请核对后重新预览。')
    state.value = session.editorProps()
  },
})
const state = shallowRef(session.editorProps())
let saved = state.value.edits
const message = ref('')
const busy = ref(false)
const preview = shallowRef<Preview>()
const card = computed(() => state.value.edits.mode === 'card')
const cardNote = computed(() => cardGuidance(state.value))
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
const modeChange = shallowRef<Edits>()
const purposeButton = ref<HTMLButtonElement>()
let editedInMode = false
const expanded = ref(!props.embedded)
const purposeSelect = ref<HTMLSelectElement>()
const purposeGroup = ref<HTMLFieldSetElement>()
const delayed = ref(false)
let generation = 0
let timer: number | undefined
const purpose = computed({
  get: () => state.value.purpose,
  set: changePurpose,
})
const currentPurpose = computed(() => purposes.find(item => item.id === purpose.value)!)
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
  state.value = session.editorProps()
  // 用途切换可能重建相同的自动勾选。仅在编辑内容确实不同于初始或已下载副本时提醒。
  emit('change', !editsEqual(state.value.edits, saved))
}

let manuallyHidden = new Set<string>()

// 切换前读取最终快照，以便尊重撤销。未出现在当前推荐中的字段保留原有隐藏决定。
function rememberCardChoices(edits: Edits) {
  for (const choice of edits.choices) {
    if (choice.visibility === 'hidden') manuallyHidden.add(choice.fieldId)
    else manuallyHidden.delete(choice.fieldId)
  }
}

function applyEdits(edits: Edits) {
  // 撤销到起点仍有重做记录，下载后也可能有历史，不能只比较 saved。
  editedInMode = edits.mode === state.value.edits.mode
  if (edits.mode !== state.value.edits.mode) {
    if (edits.mode === 'card') {
      manuallyHidden = new Set(state.value.edits.choices
        .filter(c => c.visibility === 'hidden' && !automatic.has(c)).map(c => c.fieldId))
      edits = applyCardPurpose({ ...session.editorProps(), edits }, manuallyHidden)
    } else {
      rememberCardChoices(state.value.edits)
      // 从信息卡返回时默认遮挡全部可定位项，下次切换用途仍可替换这些默认值。
      automatic = new Set(edits.choices.filter(c => !manuallyHidden.has(c.fieldId) && c.correctedValue === undefined))
    }
  }
  session.update(edits)
  changed()
}

async function update(edits: Edits) {
  if (modeChange.value) return
  if (edits.mode !== state.value.edits.mode && editedInMode) {
    modeChange.value = edits
    await nextTick()
    switchDialog.value?.showModal()
    return
  }
  applyEdits(edits)
}

async function decideMode(confirmed: boolean) {
  const next = modeChange.value
  switchDialog.value?.close()
  modeChange.value = undefined
  if (!confirmed || !next) return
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

// 编辑器使用不可变快照。手动重新勾选会生成新对象，撤销则恢复原来的来源。
let automatic = new Set<Edits['choices'][number]>()
function applyOriginalSuggestions() {
  const { edits, fields, suggestions } = session.editorProps()
  if (edits.mode !== 'original') return
  const selected = new Set(edits.choices.map(choice => choice.fieldId))
  const next = acceptSuggestions(edits, suggestions.filter(item => !selected.has(item.fieldId)), fields)
  automatic = new Set(next.choices.filter(choice => !selected.has(choice.fieldId)))
  if (next !== edits) session.update(next)
}

function changePurpose(purpose: Purpose) {
  if (purpose === state.value.purpose) return
  const edits = state.value.edits
  if (edits.mode === 'original') {
    // 只撤掉上个用途的自动勾选。手动隐藏、修正值和独立画框继续保留。
    const choices = edits.choices.filter(choice => !automatic.has(choice) &&
      (choice.visibility === 'hidden' || choice.correctedValue !== undefined))
    session.update({ ...edits, choices })
  } else rememberCardChoices(edits)
  session.changePurpose(purpose)
  if (edits.mode === 'card') session.update(applyCardPurpose(session.editorProps(), manuallyHidden))
  else applyOriginalSuggestions()
  editedInMode = false
  changed()
}

async function recognize() {
  const done = session.recognize()
  state.value = session.editorProps()
  await done
  if (closed) return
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
  if (busy.value || preview.value) return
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

function confirm() {
  if (!preview.value || (card.value && !cardReady.value)) return
  let file: ConfirmedFile
  try {
    file = session.confirm(preview.value)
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

void recognize()
onBeforeUnmount(() => {
  closed = true
  window.clearTimeout(timer)
  session.close()
})
</script>

<template>
  <Editor ref="editor" v-bind="state" :sample="sample" :busy="busy" :message="message" :class="{ previewing: !!preview && !card }"
    @update:edits="update" @preview="showPreview()">
    <template #card-preview>
      <template v-if="cardUrl">
        <img ref="cardImage" :key="cardUrl" :src="cardUrl" alt="即将交付的处理副本" draggable="false"
          @load="cardImageResult" @error="cardImageResult" />
        <p id="preview-guidance">{{ cardNote }}</p>
      </template>
      <p v-else class="card-empty" role="status">{{ busy ? '正在生成信息卡…' : '预览已暂停' }}</p>
    </template>
    <template #card-action>
      <button v-if="!busy && !preview" class="btn secondary action" type="button" @click="showPreview()">重新生成</button>
      <button v-else class="btn primary action" type="button" :disabled="!cardReady || busy"
        aria-describedby="preview-guidance" @click="confirm">
        <template v-if="embedded"><Check />确认并添加凭证</template>
        <template v-else><Download />确认并下载</template>
      </button>
    </template>
    <template #purpose>
      <button v-if="!expanded" ref="purposeButton" class="purpose-change" type="button"
        :title="card ? currentPurpose.cardNote : currentPurpose.note" @click="expandPurpose">
        发给客服 <span>· 更改</span>
      </button>
      <template v-else>
        <fieldset ref="purposeGroup" class="purpose-group">
          <legend>分享用途</legend>
          <div class="purposes">
            <label v-for="item in purposes" :key="item.id" :title="card ? item.cardNote : item.note">
              <input v-model="purpose" type="radio" name="purpose" :value="item.id" />
              {{ item.label }}
            </label>
          </div>
        </fieldset>
        <label class="purpose-compact">
          <select ref="purposeSelect" v-model="purpose" aria-label="分享用途">
            <option v-for="item in purposes" :key="item.id" :value="item.id">{{ item.label }}</option>
          </select>
          <ChevronDown aria-hidden="true" />
        </label>
      </template>
    </template>
    <template v-if="delayed" #progress>
      <button type="button" class="btn secondary action cancel-preview" @click="cancelPreview">
        <LoaderCircle class="spin" />生成中 · 取消
      </button>
    </template>
  </Editor>
  <CopyPreview v-if="preview && !card" :file="preview.file" :mode="embedded ? 'attach' : 'download'"
    :guidance="guidance" @locate="locate"
    @cancel="back" @confirm="confirm" @error="previewError" />
  <dialog v-if="modeChange" ref="switchDialog" class="dialog replace-dialog" aria-labelledby="mode-title"
    aria-describedby="mode-description" @cancel.prevent="decideMode(false)">
    <div class="dialog-head">
      <h2 id="mode-title">{{ modeChange.mode === 'card' ? '切换到信息卡？' : '返回原图？' }}</h2>
    </div>
    <p id="mode-description">
      切换会清空撤销和重做记录，保留手动框。
      <template v-if="modeChange.mode === 'card'">信息卡将按当前用途勾选展示项，你可以继续调整。</template>
      <template v-else>信息卡的展示授权将撤回，已定位的字段会重新遮挡。</template>
    </p>
    <div class="dialog-actions">
      <button type="button" class="btn primary" autofocus @click="decideMode(false)">继续编辑</button>
      <button type="button" class="btn secondary" @click="decideMode(true)">{{ modeChange.mode === 'card' ? '进入信息卡' : '确认返回' }}</button>
    </div>
  </dialog>
</template>
