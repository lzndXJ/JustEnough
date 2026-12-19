<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watchEffect } from 'vue'
import { CircleAlert, Moon, ShieldCheck, Sun, X } from '@lucide/vue'
import type { ConfirmedFile, Purpose, SourceImage } from '../../src/contracts/index.ts'
import { readImage } from '../../src/app/index.ts'
import { Workspace } from '../../src/app/ui/index.ts'
import { createJustEnough, type OpenResult } from '../../src/host/index.ts'
import {
  buildSanitizedFileName,
  decodeChunksToBytes,
  encodeBytesToChunks,
  isFrameMessage,
  PROTOCOL_CHANNEL,
  type FrameMessage,
  type OpenImagePayload,
  type PortMessage,
} from '../shared/protocol.ts'

const params = new URLSearchParams(window.location.search)
const transportMode = params.get('mode') === 'window' ? 'window' : 'iframe'
const sessionId = params.get('session') ?? ''
const parentOrigin = params.get('origin') ?? ''

const source = shallowRef<SourceImage>()
const meta = ref<OpenImagePayload>()
const editorDirty = ref(false)
const dark = ref(window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false)
const statusText = ref('正在等待网页传入待处理图片…')
const errorText = ref('')
const discardDialog = ref<HTMLDialogElement>()

let settleOpen: ((result: OpenResult) => void) | undefined
let activePort: chrome.runtime.Port | undefined
let disposed = false
let finished = false

const hostHint = computed(() => {
  const host = meta.value?.hostLabel
  return host ? `来源站点：${host}` : '本地浏览器隔离处理'
})

const queueBadge = computed(() => {
  if (!meta.value || meta.value.queueTotal <= 1) return ''
  return `第 ${meta.value.queueIndex + 1} / ${meta.value.queueTotal} 张`
})

watchEffect(() => {
  document.documentElement.dataset.theme = dark.value ? 'dark' : 'light'
  const background = getComputedStyle(document.documentElement).getPropertyValue('--page').trim()
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background)
})

const justEnough = createJustEnough(async ({ image }) => {
  try {
    const checked = await readImage(image)
    if (disposed) return { status: 'cancelled' }
    source.value = checked
    statusText.value = ''
    errorText.value = ''
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '图片读取失败，请选择有效的 JPEG 或 PNG 图片。'
    if (!disposed) errorText.value = message
    return { status: 'error', code: 'INVALID_IMAGE', message }
  }
  try {
    return await new Promise<OpenResult>(resolve => {
      settleOpen = resolve
    })
  } finally {
    source.value = undefined
    settleOpen = undefined
  }
})

function sendFrameMessage(message: FrameMessage, transfer?: Transferable[]) {
  if (!parentOrigin || window.parent === window) return
  if (transfer?.length) {
    window.parent.postMessage(message, parentOrigin, transfer)
  } else {
    window.parent.postMessage(message, parentOrigin)
  }
}

async function deliverResult(result: OpenResult, originalName: string) {
  if (finished) return
  finished = true

  if (result.status === 'confirmed') {
    const outputName = buildSanitizedFileName(originalName)
    const buffer = await result.file.arrayBuffer()
    if (transportMode === 'iframe') {
      sendFrameMessage(
        {
          channel: PROTOCOL_CHANNEL,
          type: 'JE_CONFIRMED',
          sessionId,
          name: outputName,
          mimeType: 'image/png',
          buffer,
        },
        [buffer],
      )
      return
    }
    if (activePort) {
      const bytes = new Uint8Array(buffer)
      const chunks = encodeBytesToChunks(bytes)
      activePort.postMessage({
        channel: PROTOCOL_CHANNEL,
        type: 'PORT_RESULT_START',
        sessionId,
        name: outputName,
        mimeType: 'image/png',
        totalChunks: chunks.length,
        byteLength: bytes.byteLength,
      } satisfies PortMessage)
      chunks.forEach((data, index) => {
        activePort?.postMessage({
          channel: PROTOCOL_CHANNEL,
          type: 'PORT_IMAGE_CHUNK',
          sessionId,
          direction: 'response',
          index,
          data,
        } satisfies PortMessage)
      })
      activePort.postMessage({
        channel: PROTOCOL_CHANNEL,
        type: 'PORT_RESULT_DONE',
        sessionId,
        direction: 'response',
      } satisfies PortMessage)
    }
    window.close()
    return
  }

  if (result.status === 'cancelled') {
    if (transportMode === 'iframe') {
      sendFrameMessage({ channel: PROTOCOL_CHANNEL, type: 'JE_CANCELLED', sessionId })
    } else {
      activePort?.postMessage({ channel: PROTOCOL_CHANNEL, type: 'PORT_CANCELLED', sessionId } satisfies PortMessage)
      window.close()
    }
    return
  }

  if (transportMode === 'iframe') {
    sendFrameMessage({
      channel: PROTOCOL_CHANNEL,
      type: 'JE_ERROR',
      sessionId,
      code: result.code,
      message: result.message,
    })
  } else {
    activePort?.postMessage({
      channel: PROTOCOL_CHANNEL,
      type: 'PORT_ERROR',
      sessionId,
      code: result.code,
      message: result.message,
    } satisfies PortMessage)
  }
}

async function beginEdit(payload: OpenImagePayload, bytes: Uint8Array) {
  meta.value = payload
  statusText.value = '正在校验图片方向与尺寸…'
  errorText.value = ''
  const rawBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const file = new File([rawBuffer], payload.name, {
    type: payload.mimeType || 'image/png',
    lastModified: Date.now(),
  })
  const result = await justEnough.open({
    image: file,
    suggestedPurpose: payload.suggestedPurpose as Purpose,
  })
  if (disposed) return
  if (result.status === 'error') {
    // 读取失败时保留错误提示供用户查看，点击关闭后再通知宿主取消，确保原图绝不提交。
    statusText.value = ''
    if (!errorText.value) errorText.value = result.message
    return
  }
  await deliverResult(result, payload.name)
}

function handleAttach(file: ConfirmedFile) {
  editorDirty.value = false
  discardDialog.value?.close()
  settleOpen?.({ status: 'confirmed', file })
}

function requestCancel() {
  if (editorDirty.value && source.value) {
    discardDialog.value?.showModal()
    return
  }
  confirmCancel()
}

function confirmCancel() {
  editorDirty.value = false
  discardDialog.value?.close()
  if (settleOpen) {
    settleOpen({ status: 'cancelled' })
    return
  }
  void deliverResult({ status: 'cancelled' }, meta.value?.name ?? 'screenshot.png')
}

function onWindowMessage(event: MessageEvent) {
  if (transportMode !== 'iframe') return
  if (event.source !== window.parent || event.origin !== parentOrigin) return
  if (!isFrameMessage(event.data, sessionId)) return
  if (event.data.type !== 'JE_OPEN_IMAGE') return
  const { buffer, name, mimeType, suggestedPurpose, queueIndex, queueTotal, hostLabel } = event.data
  void beginEdit(
    { name, mimeType, suggestedPurpose, queueIndex, queueTotal, hostLabel },
    new Uint8Array(buffer),
  )
}

function setupWindowPort() {
  const port = chrome.runtime.connect({ name: `je-editor:${sessionId}` })
  activePort = port
  let pendingMeta: OpenImagePayload | undefined
  let expectedBytes = 0
  let expectedChunks = 0
  const receivedChunks: string[] = []

  port.onMessage.addListener(raw => {
    if (!raw || typeof raw !== 'object') return
    const msg = raw as PortMessage
    if (msg.channel !== PROTOCOL_CHANNEL || msg.sessionId !== sessionId) return
    if (msg.type === 'PORT_IMAGE_START') {
      pendingMeta = {
        name: msg.name,
        mimeType: msg.mimeType,
        suggestedPurpose: msg.suggestedPurpose,
        queueIndex: msg.queueIndex,
        queueTotal: msg.queueTotal,
        hostLabel: msg.hostLabel,
      }
      expectedBytes = msg.byteLength
      expectedChunks = msg.totalChunks
      receivedChunks.length = 0
      statusText.value = '正在接收本地图片数据…'
    } else if (msg.type === 'PORT_IMAGE_CHUNK' && msg.direction === 'request') {
      receivedChunks[msg.index] = msg.data
    } else if (msg.type === 'PORT_RESULT_DONE' && msg.direction === 'request') {
      if (!pendingMeta || receivedChunks.length !== expectedChunks) {
        errorText.value = '图片数据接收不完整，已取消本次上传。'
        return
      }
      try {
        const bytes = decodeChunksToBytes(receivedChunks, expectedBytes)
        receivedChunks.length = 0
        void beginEdit(pendingMeta, bytes)
      } catch {
        errorText.value = '图片数据校验失败，已取消本次上传。'
      }
    }
  })

  port.postMessage({
    channel: PROTOCOL_CHANNEL,
    type: 'PORT_READY',
    sessionId,
  } satisfies PortMessage)
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (discardDialog.value?.open) {
    event.preventDefault()
    discardDialog.value.close()
    return
  }
  // 如果 Workspace 内部已经打开了子 dialog（如预览或模板对话框），不拦截其 Esc。
  if (document.querySelector('dialog[open]')) return
  event.preventDefault()
  requestCancel()
}

onMounted(() => {
  if (!sessionId) {
    errorText.value = '缺少有效会话标识，请从网页上传入口触发处理。'
    statusText.value = ''
    return
  }
  window.addEventListener('keydown', onKeydown)
  if (transportMode === 'iframe') {
    if (!parentOrigin) {
      errorText.value = '缺少宿主站点来源信息，已拒绝加载以保障安全。'
      statusText.value = ''
      return
    }
    window.addEventListener('message', onWindowMessage)
    sendFrameMessage({ channel: PROTOCOL_CHANNEL, type: 'JE_READY', sessionId })
  } else {
    setupWindowPort()
  }
})

onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('message', onWindowMessage)
  if (!finished) {
    void deliverResult({ status: 'cancelled' }, meta.value?.name ?? 'screenshot.png')
  }
  activePort?.disconnect()
  activePort = undefined
})
</script>

<template>
  <div class="ext-shell">
    <header class="ext-bar">
      <div class="ext-brand">
        <ShieldCheck class="ext-shield" />
        <div class="ext-titles">
          <h1>JustEnough 上传前隐私保护</h1>
          <p class="ext-sub">
            <span>{{ hostHint }}</span>
            <span v-if="queueBadge" class="ext-pill">{{ queueBadge }}</span>
            <span class="ext-note">全程本地内存处理，确认后仅回填脱敏 PNG</span>
          </p>
        </div>
      </div>
      <div class="ext-actions">
        <button
          type="button"
          class="icon"
          :aria-label="dark ? '切换浅色模式' : '切换深色模式'"
          @click="dark = !dark"
        >
          <Sun v-if="dark" /><Moon v-else />
        </button>
        <button
          type="button"
          class="btn secondary"
          aria-label="取消上传"
          @click="requestCancel"
        >
          <X /><span>取消上传</span>
        </button>
      </div>
    </header>

    <main class="ext-body">
      <div v-if="errorText" class="ext-state ext-error" role="alert">
        <CircleAlert class="ext-state-icon" />
        <h2>无法处理所选图片</h2>
        <p>{{ errorText }}</p>
        <p class="muted">为保护隐私，原图不会提交到目标网站。</p>
        <button type="button" class="btn primary" @click="confirmCancel">关闭并返回网页</button>
      </div>

      <div v-else-if="!source" class="ext-state" role="status">
        <p>{{ statusText || '正在准备本地脱敏工作台…' }}</p>
      </div>

      <Workspace
        v-else
        :image="source"
        :sample="false"
        embedded
        :initial-purpose="meta?.suggestedPurpose ?? 'customer_support'"
        @change="editorDirty = $event"
        @attach="handleAttach"
      />
    </main>

    <dialog
      ref="discardDialog"
      class="dialog replace-dialog"
      aria-labelledby="ext-discard-title"
      aria-describedby="ext-discard-copy"
      @cancel.prevent="discardDialog?.close()"
    >
      <div class="dialog-head">
        <h2 id="ext-discard-title">放弃本次脱敏并取消上传？</h2>
      </div>
      <p id="ext-discard-copy">关闭后将清空本次编辑，且不会向网页上传原图或旧副本。</p>
      <div class="dialog-actions">
        <button type="button" class="btn primary" autofocus @click="discardDialog?.close()">继续编辑</button>
        <button type="button" class="btn secondary discard" @click="confirmCancel">放弃并取消上传</button>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.ext-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--page);
  color: var(--ink);
}

.ext-bar {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
}

.ext-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.ext-shield {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  color: #16a34a;
}

.ext-titles {
  min-width: 0;
}

.ext-titles h1 {
  font-size: 0.95rem;
  font-weight: 600;
  line-height: 1.3;
}

.ext-sub {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
  font-size: 0.75rem;
  color: var(--muted);
}

.ext-pill {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--soft);
  border: 1px solid var(--line);
  color: var(--ink);
  font-weight: 500;
}

.ext-note {
  opacity: 0.9;
}

.ext-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.ext-body {
  flex: 1;
  padding: 16px 20px 24px;
  max-width: 1320px;
  width: 100%;
  margin: 0 auto;
}

.ext-state {
  min-height: 60vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  text-align: center;
}

.ext-state-icon {
  width: 36px;
  height: 36px;
  color: var(--danger);
}

.ext-error h2 {
  font-size: 1.05rem;
}
</style>
