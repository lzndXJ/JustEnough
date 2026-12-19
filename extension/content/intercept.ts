import {
  buildSanitizedFileName,
  decodeChunksToBytes,
  encodeBytesToChunks,
  inspectSelectedBatch,
  isFrameMessage,
  PROTOCOL_CHANNEL,
  type ContentPingResponse,
  type FrameMessage,
  type OpenImagePayload,
  type PortMessage,
  type RuntimeControlMessage,
} from '../shared/protocol.ts'
import {
  DEFAULT_SETTINGS,
  isHostProtected,
  isLoopbackHost,
  loadSettings,
  SETTINGS_STORAGE_KEY,
  sanitizeSettings,
  type ExtensionSettings,
} from '../shared/settings.ts'

const INTERCEPT_GUARD = Symbol.for('justenough.edge.intercept.v1')
const alreadyLoaded = Boolean((window as unknown as Record<symbol, boolean>)[INTERCEPT_GUARD])
;(window as unknown as Record<symbol, boolean>)[INTERCEPT_GUARD] = true

const IFRAME_READY_TIMEOUT_MS = 1800
const bypassInputs = new WeakSet<HTMLInputElement>()
const handlingInputs = new WeakSet<HTMLInputElement>()

let settings: ExtensionSettings = DEFAULT_SETTINGS
let topTabHost = ''
let busy = false

function isCurrentFrameProtected(): boolean {
  if (isLoopbackHost(location.hostname)) return false
  if (isHostProtected(settings, location.hostname)) return true
  if (topTabHost && isHostProtected(settings, topTabHost)) return true
  return false
}

async function refreshTopTabHost() {
  if (window === window.top) {
    topTabHost = location.hostname
    return
  }
  try {
    const res = await chrome.runtime.sendMessage<{ host?: string }>({
      channel: PROTOCOL_CHANNEL,
      type: 'GET_TAB_HOST',
    } satisfies RuntimeControlMessage)
    if (res && typeof res.host === 'string' && res.host) {
      topTabHost = res.host
    }
  } catch {
    // 忽略后台短暂未唤醒
  }
}

function extensionOrigin(): string {
  return new URL(chrome.runtime.getURL('')).origin
}

function reportTabStatus() {
  if (window !== window.top) return
  const active = isCurrentFrameProtected()
  const message: RuntimeControlMessage = {
    channel: PROTOCOL_CHANNEL,
    type: 'REPORT_TAB_STATUS',
    active,
    host: location.hostname,
  }
  void chrome.runtime.sendMessage(message).catch(() => undefined)
}

function showToast(text: string, variant: 'info' | 'success' | 'warn' = 'info') {
  const parent = document.documentElement
  if (!parent) return
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;pointer-events:none;'
  const shadow = host.attachShadow({ mode: 'closed' })
  const bg = variant === 'success' ? '#14532d' : variant === 'warn' ? '#7f1d1d' : '#18181b'
  shadow.innerHTML = `
    <style>
      .je-toast {
        font-family: -apple-system, BlinkMacSystemFont, "Microsoft YaHei", "PingFang SC", sans-serif;
        font-size: 13px;
        line-height: 1.45;
        color: #fff;
        background: ${bg};
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 10px;
        padding: 10px 14px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
        max-width: 360px;
        opacity: 0;
        transform: translateY(8px);
        transition: opacity 160ms ease, transform 160ms ease;
      }
      .je-toast.show { opacity: 1; transform: translateY(0); }
    </style>
    <div class="je-toast" role="status"></div>
  `
  const box = shadow.querySelector('.je-toast')
  if (box) box.textContent = text
  parent.appendChild(host)
  requestAnimationFrame(() => box?.classList.add('show'))
  window.setTimeout(() => {
    box?.classList.remove('show')
    window.setTimeout(() => host.remove(), 220)
  }, 3200)
}

/** 通过原生属性描述符与 DataTransfer 将确认后的副本安全写回 <input type="file">。 */
function applyFilesToInput(input: HTMLInputElement, files: readonly File[]) {
  const dt = new DataTransfer()
  for (const file of files) dt.items.add(file)
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files')?.set
  if (nativeSetter) {
    nativeSetter.call(input, dt.files)
  } else {
    input.files = dt.files
  }
  bypassInputs.add(input)
  try {
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
  } finally {
    // 使用微任务稍后移除放行标记，防止少数框架在同步派发链中再次触发。
    queueMicrotask(() => bypassInputs.delete(input))
  }
}

interface SanitizeResult {
  readonly status: 'confirmed' | 'cancelled' | 'fallback_window' | 'error'
  readonly file?: File
  readonly message?: string
}

/** 模式 A（首选）：通过隔离 Shadow DOM 遮罩 + chrome-extension:// iframe 运行 JustEnough。 */
function openInIframe(file: File, payload: OpenImagePayload): Promise<SanitizeResult> {
  return new Promise(resolve => {
    const parent = document.documentElement
    if (!parent) {
      resolve({ status: 'fallback_window' })
      return
    }
    const sessionId = crypto.randomUUID()
    const extOrigin = extensionOrigin()
    const editorUrl = new URL(chrome.runtime.getURL('extension/editor/index.html'))
    editorUrl.searchParams.set('mode', 'iframe')
    editorUrl.searchParams.set('session', sessionId)
    editorUrl.searchParams.set('origin', location.origin)

    const host = document.createElement('div')
    host.setAttribute('data-justenough-overlay', '1')
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;'
    const shadow = host.attachShadow({ mode: 'closed' })
    shadow.innerHTML = `
      <style>
        .je-backdrop {
          position: fixed;
          inset: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          background: rgba(15, 23, 42, 0.56);
          backdrop-filter: blur(4px);
          padding: 16px;
          box-sizing: border-box;
        }
        .je-panel {
          width: min(1240px, 95vw);
          height: min(860px, 92vh);
          border-radius: 14px;
          overflow: hidden;
          background: #ffffff;
          box-shadow: 0 24px 64px rgba(0, 0, 0, 0.36);
          border: 1px solid rgba(255, 255, 255, 0.16);
        }
        .je-frame {
          width: 100%;
          height: 100%;
          border: 0;
          display: block;
          background: #ffffff;
        }
      </style>
      <div class="je-backdrop" part="backdrop">
        <div class="je-panel" role="dialog" aria-modal="true" aria-label="JustEnough 上传前隐私处理">
          <iframe class="je-frame" allow="clipboard-write 'none'"></iframe>
        </div>
      </div>
    `
    const iframe = shadow.querySelector<HTMLIFrameElement>('.je-frame')
    if (!iframe) {
      resolve({ status: 'fallback_window' })
      return
    }

    let settled = false
    let readyReceived = false
    const previousOverflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'

    function cleanup() {
      window.clearTimeout(readyTimer)
      window.removeEventListener('message', onMessage)
      document.documentElement.style.overflow = previousOverflow
      host.remove()
    }

    function finish(result: SanitizeResult) {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }

    const readyTimer = window.setTimeout(() => {
      if (!readyReceived) {
        finish({ status: 'fallback_window' })
      }
    }, IFRAME_READY_TIMEOUT_MS)

    async function onMessage(event: MessageEvent) {
      if (event.origin !== extOrigin || event.source !== iframe?.contentWindow) return
      if (!isFrameMessage(event.data, sessionId)) return

      if (event.data.type === 'JE_READY') {
        readyReceived = true
        window.clearTimeout(readyTimer)
        try {
          const buffer = await file.arrayBuffer()
          if (settled || !iframe.contentWindow) return
          const msg: FrameMessage = {
            channel: PROTOCOL_CHANNEL,
            type: 'JE_OPEN_IMAGE',
            sessionId,
            buffer,
            ...payload,
          }
          iframe.contentWindow.postMessage(msg, extOrigin, [buffer])
        } catch {
          finish({ status: 'error', message: '读取本地图片失败，已取消上传。' })
        }
        return
      }

      if (event.data.type === 'JE_CONFIRMED') {
        const sanitized = new File(
          [event.data.buffer],
          buildSanitizedFileName(event.data.name, payload.queueIndex, payload.queueTotal),
          { type: 'image/png', lastModified: Date.now() },
        )
        finish({ status: 'confirmed', file: sanitized })
        return
      }

      if (event.data.type === 'JE_CANCELLED') {
        finish({ status: 'cancelled' })
        return
      }

      if (event.data.type === 'JE_ERROR') {
        finish({ status: 'error', message: event.data.message || '图片处理未完成，原图未上传。' })
      }
    }

    window.addEventListener('message', onMessage)
    iframe.src = editorUrl.href
    parent.appendChild(host)
  })
}

/** 模式 B（CSP 降级兜底）：通过 Service Worker 打开扩展独立弹窗窗口完成脱敏。 */
function openInWindow(file: File, payload: OpenImagePayload): Promise<SanitizeResult> {
  return new Promise(resolve => {
    const sessionId = crypto.randomUUID()
    const port = chrome.runtime.connect({ name: `je-content:${sessionId}` })
    let settled = false
    let resultName = buildSanitizedFileName('JustEnough.png', payload.queueIndex, payload.queueTotal)
    let expectedChunks = 0
    let expectedBytes = 0
    const responseChunks: string[] = []

    function finish(result: SanitizeResult) {
      if (settled) return
      settled = true
      try {
        port.disconnect()
      } catch {
        // 忽略重复断开
      }
      const closeMsg: RuntimeControlMessage = {
        channel: PROTOCOL_CHANNEL,
        type: 'CLOSE_WINDOW_SESSION',
        sessionId,
      }
      void chrome.runtime.sendMessage(closeMsg).catch(() => undefined)
      resolve(result)
    }

    port.onDisconnect.addListener(() => {
      finish({ status: 'cancelled' })
    })

    port.onMessage.addListener(raw => {
      if (!raw || typeof raw !== 'object') return
      const msg = raw as PortMessage
      if (msg.channel !== PROTOCOL_CHANNEL || msg.sessionId !== sessionId) return

      if (msg.type === 'PORT_READY') {
        void (async () => {
          try {
            const bytes = new Uint8Array(await file.arrayBuffer())
            if (settled) return
            const chunks = encodeBytesToChunks(bytes)
            port.postMessage({
              channel: PROTOCOL_CHANNEL,
              type: 'PORT_IMAGE_START',
              sessionId,
              totalChunks: chunks.length,
              byteLength: bytes.byteLength,
              ...payload,
            } satisfies PortMessage)
            chunks.forEach((data, index) => {
              port.postMessage({
                channel: PROTOCOL_CHANNEL,
                type: 'PORT_IMAGE_CHUNK',
                sessionId,
                direction: 'request',
                index,
                data,
              } satisfies PortMessage)
            })
            port.postMessage({
              channel: PROTOCOL_CHANNEL,
              type: 'PORT_RESULT_DONE',
              sessionId,
              direction: 'request',
            } satisfies PortMessage)
          } catch {
            finish({ status: 'error', message: '发送本地图片到处理窗口失败。' })
          }
        })()
        return
      }

      if (msg.type === 'PORT_RESULT_START') {
        resultName = buildSanitizedFileName(msg.name, payload.queueIndex, payload.queueTotal)
        expectedChunks = msg.totalChunks
        expectedBytes = msg.byteLength
        responseChunks.length = 0
        return
      }

      if (msg.type === 'PORT_IMAGE_CHUNK' && msg.direction === 'response') {
        responseChunks[msg.index] = msg.data
        return
      }

      if (msg.type === 'PORT_RESULT_DONE' && msg.direction === 'response') {
        if (responseChunks.length !== expectedChunks) {
          finish({ status: 'error', message: '接收脱敏副本不完整，已取消上传。' })
          return
        }
        try {
          const bytes = decodeChunksToBytes(responseChunks, expectedBytes)
          responseChunks.length = 0
          const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
          const sanitized = new File([buffer], resultName, {
            type: 'image/png',
            lastModified: Date.now(),
          })
          finish({ status: 'confirmed', file: sanitized })
        } catch {
          finish({ status: 'error', message: '脱敏副本校验失败，已取消上传。' })
        }
        return
      }

      if (msg.type === 'PORT_CANCELLED') {
        finish({ status: 'cancelled' })
        return
      }

      if (msg.type === 'PORT_ERROR') {
        finish({ status: 'error', message: msg.message || '图片处理未完成。' })
      }
    })

    const openMsg: RuntimeControlMessage = {
      channel: PROTOCOL_CHANNEL,
      type: 'OPEN_WINDOW_SESSION',
      sessionId,
    }
    void chrome.runtime.sendMessage(openMsg).catch(() => {
      finish({ status: 'error', message: '无法打开 JustEnough 独立处理窗口。' })
    })
  })
}

async function sanitizeSingleImage(
  file: File,
  queueIndex: number,
  queueTotal: number,
): Promise<SanitizeResult> {
  const mimeType = file.type === 'image/jpeg' || file.type === 'image/jpg' ? 'image/jpeg' : 'image/png'
  const payload: OpenImagePayload = {
    name: mimeType === 'image/jpeg' ? 'upload.jpg' : 'upload.png',
    mimeType,
    suggestedPurpose: settings.defaultPurpose,
    queueIndex,
    queueTotal,
    hostLabel: topTabHost || location.hostname || '本地页面',
  }
  const narrowSubFrame = window !== window.top && window.innerWidth < 900
  if (settings.displayMode === 'window' || narrowSubFrame) {
    return openInWindow(file, payload)
  }
  const iframeResult = await openInIframe(file, payload)
  if (iframeResult.status === 'fallback_window') {
    showToast('当前网站限制页内浮层，已自动切换为 JustEnough 独立窗口。', 'info')
    return openInWindow(file, payload)
  }
  return iframeResult
}

async function handleInterceptedFiles(input: HTMLInputElement, images: readonly File[]) {
  busy = true
  try {
    const imageTotal = images.length
    const finalFiles: File[] = []

    for (let imageIndex = 0; imageIndex < imageTotal; imageIndex++) {
      const file = images[imageIndex]!
      const result = await sanitizeSingleImage(file, imageIndex, imageTotal)
      if (result.status !== 'confirmed' || !result.file) {
        // 取消或失败时再次强制清空上传框，确保绝不残留原图。
        input.value = ''
        if (result.status === 'error') {
          showToast(result.message || '图片处理未完成，原图未上传。', 'warn')
        } else {
          showToast('已取消隐私处理，原图未提交。', 'info')
        }
        return
      }
      finalFiles.push(result.file)
    }

    if (!finalFiles.length) {
      input.value = ''
      return
    }
    applyFilesToInput(input, finalFiles)
    showToast(
      imageTotal > 1
        ? `已完成 ${imageTotal} 张图片脱敏，安全 PNG 副本已填入上传框。`
        : '已完成隐私脱敏，安全 PNG 副本已填入上传框。',
      'success',
    )
  } finally {
    handlingInputs.delete(input)
    busy = false
  }
}

/** 提取真实触发事件的 <input type="file">，兼容 open Shadow DOM 重定向场景。 */
function resolveFileInput(event: Event): HTMLInputElement | null {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : []
  const candidate = path[0] ?? event.target
  if (candidate instanceof HTMLInputElement && candidate.type === 'file') {
    return candidate
  }
  return null
}

function onFileEventCapture(event: Event) {
  const target = resolveFileInput(event)
  if (!target) return
  if (bypassInputs.has(target)) return
  if (!isCurrentFrameProtected()) return

  const files = target.files ? Array.from(target.files) : []

  // 区分紧随首次 input 的空 change（静默阻断）与忙碌期间的新非空选择（立即清空防原图残留）。
  if (handlingInputs.has(target)) {
    event.stopImmediatePropagation()
    event.preventDefault()
    if (files.length) {
      target.value = ''
      showToast('请先完成当前 JustEnough 隐私处理窗口。', 'warn')
    }
    return
  }

  if (!files.length) return

  const decision = inspectSelectedBatch(files)
  if (decision.kind === 'passthrough_non_image') return

  // 立即截断原始事件并清空上传框，防止目标网站在 input 或 change 阶段抢先读取未脱敏原图。
  event.stopImmediatePropagation()
  event.preventDefault()
  target.value = ''

  if (busy) {
    showToast('请先完成当前 JustEnough 隐私处理窗口。', 'warn')
    return
  }

  if (decision.kind === 'reject_unsupported_image' || decision.kind === 'reject_mixed_non_image') {
    showToast(decision.message, 'warn')
    return
  }

  handlingInputs.add(target)
  void handleInterceptedFiles(target, decision.images)
}

if (!alreadyLoaded) {
  if (!isLoopbackHost(location.hostname)) {
    window.addEventListener('input', onFileEventCapture, { capture: true })
    window.addEventListener('change', onFileEventCapture, { capture: true })
  }

  void Promise.all([loadSettings(), refreshTopTabHost()]).then(([loaded]) => {
    settings = loaded
    reportTabStatus()
  })

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return
    const change = changes[SETTINGS_STORAGE_KEY]
    if (!change) return
    settings = sanitizeSettings(change.newValue)
    if (!topTabHost) void refreshTopTabHost()
    reportTabStatus()
  })

  chrome.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
    if (!raw || typeof raw !== 'object') return
    const msg = raw as RuntimeControlMessage
    if (msg.channel !== PROTOCOL_CHANNEL || msg.type !== 'PING_CONTENT') return
    if (window !== window.top) return
    const response: ContentPingResponse = {
      alive: true,
      host: location.hostname,
      protected: isCurrentFrameProtected(),
      fileInputCount: document.querySelectorAll('input[type="file"]').length,
    }
    sendResponse(response)
  })
}
