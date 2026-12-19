<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { CircleAlert, CircleCheck, Eye, Trash2, X } from '@lucide/vue'
import type { ConfirmedFile, SourceImage } from '../contracts/index.ts'
import { createJustEnough, type OpenResult } from './index.ts'
import { readImage } from '../app/index.ts'
import { CopyPreview, fileSize, headphones, ImagePicker, sampleOrder, Workspace } from '../app/ui/index.ts'

const source = shallowRef<SourceImage>()
const attachment = shallowRef<ConfirmedFile>()
const thumbnail = ref('')
const dialog = ref<HTMLDialogElement>()
const discardDialog = ref<HTMLDialogElement>()
const resolveLeave = shallowRef<(leave: boolean) => void>()
const editorDirty = ref(false)
const actions = ref<HTMLDivElement>()
const sample = ref(false)
const reviewing = ref(false)
const error = ref('')
const cancelledReplacement = ref(false)
const initialDescription = '耳机左侧偶尔没有声音，申请售后检测。'
const description = ref(initialDescription)
const loading = ref(false)
const showLoading = ref(false)
const submitted = ref(false)
const hasDraft = computed(() => !submitted.value && (!!attachment.value || description.value !== initialDescription))
const leavingDraft = computed(() => !!resolveLeave.value && !editorDirty.value)
const missingDescription = computed(() => !description.value.trim())
const canSubmit = computed(() => !!attachment.value && !missingDescription.value && !submitted.value && !loading.value)
let settle: ((result: OpenResult) => void) | undefined
let loadingTimer: number | undefined
let disposed = false

const justEnough = createJustEnough(async ({ image }) => {
  try {
    const checked = await readImage(image)
    if (disposed) return { status: 'cancelled' }
    window.clearTimeout(loadingTimer)
    showLoading.value = false
    source.value = checked
  } catch (cause) {
    // 仅在本页显示读图提示，宿主接口仍返回统一的错误信息。
    if (!disposed && cause instanceof Error) error.value = cause.message
    return { status: 'error', code: 'INVALID_IMAGE', message: '图片读取失败' }
  }
  try {
    await nextTick()
    if (disposed || !dialog.value) return { status: 'cancelled' }
    dialog.value.showModal()
    return await new Promise<OpenResult>(resolve => { settle = resolve })
  } finally {
    source.value = undefined
    settle = undefined
  }
})

function cancel() {
  if (editorDirty.value) discardDialog.value?.showModal()
  else finish({ status: 'cancelled' })
}

onBeforeRouteLeave(async () => {
  if (!editorDirty.value && !hasDraft.value) return true
  // 等待读图时避免随后打开的编辑弹窗盖住离开确认。
  if (loading.value && !dialog.value?.open) return false
  const confirmation = discardDialog.value
  if (!confirmation || confirmation.open || resolveLeave.value) return false
  const decision = new Promise<boolean>(resolve => { resolveLeave.value = resolve })
  await nextTick()
  if (resolveLeave.value) confirmation.showModal()
  return decision
})

function closeDiscard(leave: boolean) {
  if (discardDialog.value?.open) discardDialog.value.close()
  resolveLeave.value?.(leave)
  resolveLeave.value = undefined
}

function warnBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}

// 表单草稿只在站内跳转时提醒。刷新警告仍限于尚未确认的图片编辑。
watch(editorDirty, (changed, _, onCleanup) => {
  if (!changed) return
  window.addEventListener('beforeunload', warnBeforeLeaving)
  onCleanup(() => window.removeEventListener('beforeunload', warnBeforeLeaving))
})

function finish(result: OpenResult) {
  editorDirty.value = false
  closeDiscard(false)
  dialog.value?.close()
  settle?.(result)
}

function remove() {
  if (thumbnail.value) URL.revokeObjectURL(thumbnail.value)
  thumbnail.value = ''
  attachment.value = undefined
  submitted.value = false
  cancelledReplacement.value = false
  error.value = ''
}

async function removeAttachment() {
  remove()
  await nextTick()
  actions.value?.querySelector('button')?.focus({ preventScroll: true })
}

async function add(localFile?: File) {
  if (loading.value || reviewing.value) return
  const opener = document.activeElement
  loading.value = true
  loadingTimer = window.setTimeout(() => { showLoading.value = true }, 180)
  cancelledReplacement.value = false
  error.value = ''
  sample.value = !localFile
  try {
    const result = await justEnough.open({
      image: localFile ?? await sampleOrder(), suggestedPurpose: 'customer_support',
    })
    if (disposed) return
    if (result.status === 'confirmed') {
      const url = URL.createObjectURL(result.file)
      remove()
      attachment.value = result.file
      thumbnail.value = url
    } else if (result.status === 'cancelled') {
      cancelledReplacement.value = !!attachment.value
    } else if (!error.value) {
      error.value = '图片处理未完成，请重新添加。'
    }
  } catch {
    if (!disposed) error.value = '无法添加图片，请重试。'
  } finally {
    window.clearTimeout(loadingTimer)
    showLoading.value = false
    loading.value = false
    if (!disposed) {
      await nextTick()
      const target = opener instanceof HTMLButtonElement ? opener : actions.value?.querySelector('button')
      target?.focus({ preventScroll: true })
    }
  }
}

function submit() {
  if (canSubmit.value) submitted.value = true
}

function review() {
  error.value = ''
  cancelledReplacement.value = false
  reviewing.value = true
}

function reviewError() {
  reviewing.value = false
  error.value = '无法查看副本，请重试或替换图片。'
}

onBeforeUnmount(() => {
  disposed = true
  window.clearTimeout(loadingTimer)
  finish({ status: 'cancelled' })
  remove()
})
</script>

<template>
  <section class="service">
    <h1>申请售后</h1>
    <div class="service-grid">
      <section class="order-card" aria-label="订单信息">
        <div class="order-media">
          <img :src="headphones" width="260" height="260" alt="曜石黑头戴式耳机" />
        </div>
        <div class="order-copy">
          <h2>H7 无线降噪耳机</h2>
          <p class="order-price">¥649.00</p>
        </div>
        <p class="order-id"><span>订单编号</span><strong>JE202612081036</strong></p>
      </section>
      <form class="service-form" @submit.prevent="submit">
        <label for="reason">问题描述<span v-if="missingDescription" class="validation">必填</span></label>
        <textarea id="reason" v-model="description" rows="3" required placeholder="请描述遇到的问题和售后需求"
          :aria-invalid="missingDescription" @input="submitted = false"></textarea>
        <h2>售后凭证</h2>
        <div class="attachment" :class="{ filled: attachment }">
          <div v-if="attachment" class="attached">
            <button type="button" class="thumbnail" aria-label="查看附件" title="查看附件"
              :disabled="loading" @click="review">
              <img :src="thumbnail" alt="已确认的副本" /><Eye />
            </button>
            <div class="attachment-name">
              <strong>{{ attachment.name }}</strong>
              <p class="muted verified">{{ fileSize(attachment) }}</p>
            </div>
            <button type="button" class="icon remove" :disabled="loading" aria-label="移除附件" title="移除附件" @click="removeAttachment">
              <Trash2 />
            </button>
          </div>
          <div class="attachment-actions" ref="actions">
            <ImagePicker :label="attachment ? '替换图片' : '添加图片'" :loading="showLoading"
              :disabled="loading" @select="add" @error="error = $event" />
            <button class="sample-trigger" type="button" :disabled="loading" @click="add()">
              使用示例订单
            </button>
          </div>
        </div>
        <div v-if="error" class="alert" role="alert">
          <CircleAlert /><span>{{ error }}</span>
          <button type="button" class="icon" aria-label="关闭提示" @click="error = ''"><X /></button>
        </div>
        <div class="submit-area">
          <p class="muted" id="submit-status" role="status"
            :class="{ 'sr-only': submitted || (!attachment && !missingDescription) }">
            <template v-if="showLoading">正在读取图片…</template>
            <template v-else-if="submitted">模拟提交已完成。</template>
            <template v-else-if="missingDescription">请填写问题描述。</template>
            <template v-else-if="!attachment">请添加售后凭证。</template>
            <template v-else-if="error">原凭证已保留。</template>
            <template v-else-if="cancelledReplacement">已取消替换，原凭证已保留。</template>
            <template v-else><CircleCheck />凭证已添加，尚未提交。</template>
          </p>
          <button type="submit" class="btn primary action" aria-describedby="submit-status" :disabled="!canSubmit">
            <CircleCheck v-if="submitted" />{{ submitted ? '已完成模拟提交' : '模拟提交申请' }}
          </button>
        </div>
      </form>
    </div>
  </section>
  <dialog class="dialog embedded" ref="dialog" aria-labelledby="edit-title" @cancel.prevent="cancel">
    <div class="dialog-head">
      <h2 id="edit-title">处理售后凭证</h2>
      <button type="button" class="icon" aria-label="取消处理" autofocus @click="cancel"><X /></button>
    </div>
    <Workspace v-if="source" :image="source" :sample="sample" embedded initial-purpose="customer_support"
      @change="editorDirty = $event" @attach="file => finish({ status: 'confirmed', file })" />
  </dialog>
  <dialog class="dialog replace-dialog" ref="discardDialog" aria-labelledby="discard-title" aria-describedby="discard-copy"
    @cancel.prevent="closeDiscard(false)" @close="!discardDialog?.open && closeDiscard(false)">
    <div class="dialog-head"><h2 id="discard-title">{{ resolveLeave ? '离开售后页？' : '放弃本次编辑？' }}</h2></div>
    <p id="discard-copy">
      <template v-if="leavingDraft">申请未提交，离开会清空问题描述{{ attachment ? '和凭证' : '' }}。</template>
      <template v-else-if="resolveLeave">离开后会放弃本次图片编辑{{ hasDraft ? '和未提交的售后草稿' : '' }}。</template>
      <template v-else>关闭后会清空本次修改。{{ attachment ? '已添加的凭证会保留。' : '' }}</template>
    </p>
    <div class="dialog-actions">
      <button type="button" class="btn primary" autofocus @click="closeDiscard(false)">
        {{ reviewing ? '继续查看' : source ? '继续编辑' : '继续填写' }}
      </button>
      <button v-if="resolveLeave" type="button" class="btn secondary discard" @click="closeDiscard(true)">
        {{ leavingDraft ? '放弃草稿' : '放弃并离开' }}
      </button>
      <button v-else type="button" class="btn secondary discard" @click="finish({ status: 'cancelled' })">放弃编辑</button>
    </div>
  </dialog>
  <CopyPreview v-if="reviewing && attachment" :file="attachment" mode="review"
    @cancel="reviewing = false" @error="reviewError" />
</template>
