import {
  PROTOCOL_CHANNEL,
  type PortMessage,
  type RuntimeControlMessage,
} from './shared/protocol.ts'
import { isLoopbackHost } from './shared/settings.ts'

interface WindowRelaySession {
  contentPort?: chrome.runtime.Port | undefined
  editorPort?: chrome.runtime.Port | undefined
  windowId?: number | undefined
  readonly pendingToEditor: PortMessage[]
  readonly pendingToContent: PortMessage[]
}

const sessions = new Map<string, WindowRelaySession>()

function getOrCreateSession(sessionId: string): WindowRelaySession {
  let existing = sessions.get(sessionId)
  if (!existing) {
    existing = { pendingToEditor: [], pendingToContent: [] }
    sessions.set(sessionId, existing)
  }
  return existing
}

function cleanupSession(sessionId: string, notifyCancel: boolean) {
  const session = sessions.get(sessionId)
  if (!session) return
  sessions.delete(sessionId)

  if (notifyCancel && session.contentPort) {
    try {
      session.contentPort.postMessage({
        channel: PROTOCOL_CHANNEL,
        type: 'PORT_CANCELLED',
        sessionId,
      } satisfies PortMessage)
    } catch {
      // 忽略已断开端口
    }
  }
  if (session.windowId !== undefined) {
    const winId = session.windowId
    session.windowId = undefined
    void chrome.windows.remove(winId).catch(() => undefined)
  }
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name.startsWith('je-content:')) {
    const sessionId = port.name.slice('je-content:'.length)
    const session = getOrCreateSession(sessionId)
    session.contentPort = port

    while (session.pendingToContent.length) {
      const msg = session.pendingToContent.shift()
      if (msg) port.postMessage(msg)
    }

    port.onMessage.addListener(raw => {
      const msg = raw as PortMessage
      if (session.editorPort) {
        session.editorPort.postMessage(msg)
      } else {
        session.pendingToEditor.push(msg)
      }
    })

    port.onDisconnect.addListener(() => {
      if (session.contentPort === port) {
        session.contentPort = undefined
        cleanupSession(sessionId, false)
      }
    })
    return
  }

  if (port.name.startsWith('je-editor:')) {
    const sessionId = port.name.slice('je-editor:'.length)
    const session = getOrCreateSession(sessionId)
    session.editorPort = port

    while (session.pendingToEditor.length) {
      const msg = session.pendingToEditor.shift()
      if (msg) port.postMessage(msg)
    }

    port.onMessage.addListener(raw => {
      const msg = raw as PortMessage
      if (session.contentPort) {
        session.contentPort.postMessage(msg)
      } else {
        session.pendingToContent.push(msg)
      }
    })

    port.onDisconnect.addListener(() => {
      if (session.editorPort === port) {
        session.editorPort = undefined
        cleanupSession(sessionId, true)
      }
    })
  }
})

chrome.windows.onRemoved.addListener(windowId => {
  for (const [sessionId, session] of sessions.entries()) {
    if (session.windowId === windowId) {
      session.windowId = undefined
      cleanupSession(sessionId, true)
      break
    }
  }
})

chrome.runtime.onMessage.addListener((raw, sender, sendResponse) => {
  if (!raw || typeof raw !== 'object') return
  const msg = raw as RuntimeControlMessage
  if (msg.channel !== PROTOCOL_CHANNEL) return

  if (msg.type === 'REPORT_TAB_STATUS') {
    const tabId = sender.tab?.id
    if (tabId !== undefined) {
      void chrome.action.setBadgeText({ tabId, text: msg.active ? 'ON' : '' }).catch(() => undefined)
      void chrome.action.setBadgeBackgroundColor({
        tabId,
        color: msg.active ? '#16a34a' : '#6b7280',
      }).catch(() => undefined)
      void chrome.action.setTitle({
        tabId,
        title: isLoopbackHost(msg.host)
          ? 'JustEnough 不拦截本机网页选图'
          : msg.active
            ? `JustEnough 正在保护 ${msg.host} 的图片上传`
            : `JustEnough 在 ${msg.host} 已暂停（点击开启）`,
      }).catch(() => undefined)
    }
    sendResponse({ ok: true })
    return
  }

  if (msg.type === 'GET_TAB_HOST') {
    const tabUrl = sender.tab?.url ?? ''
    let host = ''
    try {
      if (/^https?:\/\//i.test(tabUrl)) host = new URL(tabUrl).hostname.toLowerCase()
    } catch {
      host = ''
    }
    sendResponse({ host })
    return
  }

  if (msg.type === 'OPEN_WINDOW_SESSION') {
    const session = getOrCreateSession(msg.sessionId)
    const editorUrl = new URL(chrome.runtime.getURL('extension/editor/index.html'))
    editorUrl.searchParams.set('mode', 'window')
    editorUrl.searchParams.set('session', msg.sessionId)
    void chrome.windows.create({
      url: editorUrl.href,
      type: 'popup',
      width: 1180,
      height: 820,
      focused: true,
    }).then(win => {
      if (win.id !== undefined) session.windowId = win.id
      sendResponse({ ok: true })
    }).catch(() => {
      cleanupSession(msg.sessionId, true)
      sendResponse({ ok: false })
    })
    return true
  }

  if (msg.type === 'CLOSE_WINDOW_SESSION') {
    cleanupSession(msg.sessionId, false)
    sendResponse({ ok: true })
  }
})
