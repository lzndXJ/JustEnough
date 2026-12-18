<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Check, ChevronDown, Download, LoaderCircle } from '@lucide/vue'
import type { ConfirmedFile, Edits, Purpose, SourceImage } from '../contracts/index.ts'
import { Editor, fieldRows } from '../editor/index.ts'
import { localRecognizer, sampleRecognizer } from '../ocr/index.ts'
import { basicRules } from '../rules/index.ts'
import { download, renderAndVerify, type Preview } from '../output/index.ts'
import { createSession } from './index.ts'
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
  { id: 'public_post', label: '公开晒单', note: '建议隐藏个人信息和订单编号。' },
  { id: 'recommend', label: '推荐朋友', note: '保留商品信息，隐藏个人信息。' },
  { id: 'customer_support', label: '联系客服', note: '可保留订单编号，方便客服核对。' },
  { id: 'custom', label: '自己选择', note: '不显示建议，自行选择要隐藏的信息。' },
] as const
const session = createSession(props.image, props.initialPurpose ?? 'public_post', {
  rules: basicRules, renderAndVerify,
  recognizer: props.sample ? sampleRecognizer(props.image.file) : localRecognizer,
})
const state = shallowRef(session.editorProps())
let saved = state.value.edits
const message = ref('')
const busy = ref(false)
const preview = shallowRef<Preview>()
const card = computed(() => state.value.edits.mode === 'card')
const cardUrl = ref('')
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
const rows = computed(() => fieldRows(state.value))
const pending = computed(() => rows.value.filter(r => r.pending.length))
const review = computed(() => rows.value.filter(r => r.review))
const retained = computed(() => rows.value.filter(r => r.kept && r.handCovered + r.count < r.total))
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
  // 撤销回到初始或已下载的快照时，离开页面无需再确认。
  emit('change', state.value.edits !== saved)
}

function update(edits: Edits) {
  session.update(edits)
  changed()
}

async function expandPurpose() {
  expanded.value = true
  await nextTick()
  const control = purposeSelect.value
  const target = control?.offsetWidth ? control : purposeGroup.value?.querySelector<HTMLInputElement>('input:checked')
  target?.focus({ preventScroll: true })
}

function changePurpose(purpose: Purpose) {
  if (purpose === state.value.purpose) return
  session.changePurpose(purpose)
  changed()
}

async function recognize() {
  const done = session.recognize()
  state.value = session.editorProps()
  await done
  if (closed) return
  state.value = session.editorProps()
  if (state.value.recognition !== 'ready') return
  if (preview.value) {
    back()
    message.value = '识别结果已更新，请核对后重新预览。'
  }
  if (props.sample) {
    // 只有虚构样例预设两处遮挡，不计为用户尚未保存的编辑。
    const unedited = state.value.edits === saved
    session.update({ ...state.value.edits, choices: [
      { fieldId: 'phone', visibility: 'hidden' },
      { fieldId: 'address', visibility: 'hidden' },
    ] })
    state.value = session.editorProps()
    if (unedited) saved = state.value.edits
  }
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
        <img :key="cardUrl" :src="cardUrl" alt="即将交付的处理副本" draggable="false"
          @load="cardReady = true" @error="previewError" />
        <p id="preview-guidance">请核对展示内容和人工修正项。信息卡仅供整理，不作为正式凭证。</p>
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
      <button v-if="!expanded" class="purpose-change" type="button" :title="purposes.find(item => item.id === purpose)?.note" @click="expandPurpose">
        发给客服 <span>· 更改</span>
      </button>
      <template v-else>
        <fieldset ref="purposeGroup" class="purpose-group">
          <legend>分享用途</legend>
          <div class="purposes">
            <label v-for="item in purposes" :key="item.id" :title="item.note">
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
    :pending="pending" :review="review" :retained="retained"
    :manual="!rows.length" @locate="locate"
    @cancel="back" @confirm="confirm" @error="previewError" />
</template>
