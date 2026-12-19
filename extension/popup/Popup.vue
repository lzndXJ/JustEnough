<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Download, Plus, ShieldCheck, ShieldOff, Trash2 } from '@lucide/vue'
import type { Purpose } from '../../src/contracts/index.ts'
import { BUILTIN_PURPOSES } from '../../src/app/purposeTemplates.ts'
import { PROTOCOL_CHANNEL, type ContentPingResponse, type RuntimeControlMessage } from '../shared/protocol.ts'
import {
  DEFAULT_SETTINGS,
  isHostProtected,
  isLoopbackHost,
  loadSettings,
  normalizeHost,
  saveSettings,
  toggleHostProtection,
  type DisplayMode,
  type ExtensionSettings,
  type SiteMode,
} from '../shared/settings.ts'
import { sampleOrder } from '../../src/app/sample.ts'

const settings = ref<ExtensionSettings>(DEFAULT_SETTINGS)
const currentHost = ref('')
const currentTabId = ref<number | undefined>()
const currentTabSupported = ref(false)
const excludedLocalPage = computed(() => isLoopbackHost(currentHost.value))
const downloading = ref(false)
const contentStatus = ref<'checking' | 'ready' | 'needs_reload' | 'unsupported'>('checking')
const detectedInputs = ref(0)
const injectError = ref('')
const injecting = ref(false)
const newHostInput = ref('')
const notice = ref('')
let noticeTimer: number | undefined

function showNotice(message: string) {
  window.clearTimeout(noticeTimer)
  notice.value = message
  noticeTimer = window.setTimeout(() => { notice.value = '' }, 2200)
}

onBeforeUnmount(() => window.clearTimeout(noticeTimer))

const activeOnCurrentSite = computed(() =>
  currentTabSupported.value && isHostProtected(settings.value, currentHost.value),
)

const protectionReady = computed(() => activeOnCurrentSite.value && contentStatus.value === 'ready')
const siteStatus = computed(() => {
  if (excludedLocalPage.value) return '本机网页已跳过'
  if (!activeOnCurrentSite.value) return '未启用'
  if (protectionReady.value) return '保护中'
  return contentStatus.value === 'checking' || injecting.value ? '检查中…' : '待激活'
})

async function pingTab(tabId: number): Promise<ContentPingResponse | null> {
  try {
    const res = await chrome.tabs.sendMessage<ContentPingResponse>(tabId, {
      channel: PROTOCOL_CHANNEL,
      type: 'PING_CONTENT',
    } satisfies RuntimeControlMessage)
    return res?.alive ? res : null
  } catch {
    return null
  }
}

async function injectIntoCurrentTab(): Promise<boolean> {
  if (currentTabId.value === undefined || injecting.value) return false
  if (!chrome.scripting?.executeScript) {
    injectError.value = '请在扩展管理页重新加载 JustEnough。'
    contentStatus.value = 'needs_reload'
    return false
  }
  injecting.value = true
  injectError.value = ''
  try {
    const tabId = currentTabId.value
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['content/detached-hook.js'],
      world: 'MAIN',
    })
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['content/intercept.js'],
      world: 'ISOLATED',
    })
    const res = await pingTab(tabId)
    if (res) {
      contentStatus.value = 'ready'
      detectedInputs.value = res.fileInputCount
      return true
    }
    contentStatus.value = 'needs_reload'
    return false
  } catch (err) {
    injectError.value = err instanceof Error ? err.message : '请刷新网页后重试。'
    contentStatus.value = 'needs_reload'
    return false
  } finally {
    injecting.value = false
  }
}

async function probeCurrentTab(autoInject = true) {
  if (!currentTabSupported.value || currentTabId.value === undefined) {
    contentStatus.value = 'unsupported'
    return
  }
  contentStatus.value = 'checking'
  const res = await pingTab(currentTabId.value)
  if (res) {
    contentStatus.value = 'ready'
    detectedInputs.value = res.fileInputCount
    return
  }
  if (autoInject && activeOnCurrentSite.value) {
    await injectIntoCurrentTab()
    return
  }
  contentStatus.value = 'needs_reload'
}

async function persist(next: ExtensionSettings, hint?: string) {
  settings.value = await saveSettings(next)
  if (hint) showNotice(hint)
}

async function toggleGlobalEnabled() {
  const nextEnabled = !settings.value.enabled
  await persist({ ...settings.value, enabled: nextEnabled }, nextEnabled ? '已开启上传保护' : '已暂停上传保护')
}

async function toggleCurrentSite() {
  if (!currentTabSupported.value || !currentHost.value) return
  const enable = !activeOnCurrentSite.value
  const base = enable && !settings.value.enabled ? { ...settings.value, enabled: true } : settings.value
  const next = toggleHostProtection(base, currentHost.value, enable)
  const saved = await saveSettings(next)
  settings.value = saved
  const nowProtected = isHostProtected(saved, currentHost.value)
  const hint = nowProtected
    ? `已为 ${currentHost.value} 开启保护`
    : `已在 ${currentHost.value} 暂停保护`
  showNotice(hint)
  void probeCurrentTab()
}

async function updateSiteMode(mode: SiteMode) {
  await persist({ ...settings.value, siteMode: mode })
}

async function updatePurpose(purpose: Purpose) {
  await persist({ ...settings.value, defaultPurpose: purpose })
}

async function updateDisplayMode(displayMode: DisplayMode) {
  await persist({ ...settings.value, displayMode })
}

async function addAllowedHost() {
  const host = normalizeHost(newHostInput.value)
  if (!host) return showNotice('请输入有效的域名或 HTTP/HTTPS 网址。')
  if (isLoopbackHost(host)) return showNotice('本机网页不参与上传拦截。')
  newHostInput.value = ''
  const next = toggleHostProtection({ ...settings.value, siteMode: 'allowlist' }, host, true)
  await persist(next, `已添加 ${host}`)
}

async function removeAllowedHost(host: string) {
  const next: ExtensionSettings = {
    ...settings.value,
    allowedHosts: settings.value.allowedHosts.filter(item => item !== host),
  }
  await persist(next)
}

async function downloadSample() {
  downloading.value = true
  notice.value = ''
  try {
    const file = await sampleOrder()
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    link.download = 'justenough-fictional-order.png'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 15_000)
    showNotice('正在下载示例订单。')
  } catch {
    showNotice('示例订单下载失败，请重试。')
  } finally {
    downloading.value = false
  }
}

onMounted(async () => {
  settings.value = await loadSettings()
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (tab?.url && /^https?:\/\//i.test(tab.url)) {
      currentHost.value = normalizeHost(tab.url)
      currentTabId.value = tab.id
      currentTabSupported.value = Boolean(currentHost.value) && !excludedLocalPage.value
    }
  } catch {
    currentTabSupported.value = false
  }
  void probeCurrentTab()
})
</script>

<template>
  <main class="popup">
    <header>
      <h1 class="brand">JustEnough</h1>
      <label class="switch">
        上传保护
        <input type="checkbox" role="switch" :checked="settings.enabled" @change="toggleGlobalEnabled" />
      </label>
    </header>

    <section class="current-site" aria-label="当前站点">
      <div v-if="currentHost" class="site-row">
        <strong :title="currentHost">{{ currentHost }}</strong>
        <span class="site-status" :title="protectionReady ? '页面上传框数量 ' + detectedInputs : undefined">
          <ShieldCheck v-if="protectionReady" /><ShieldOff v-else />{{ siteStatus }}
        </span>
      </div>
      <p v-else>请在网页中使用上传保护。</p>
      <button v-if="currentTabSupported" type="button" class="btn"
        :class="activeOnCurrentSite ? 'secondary' : 'primary'" @click="toggleCurrentSite">
        {{ activeOnCurrentSite ? '暂停此站点保护' : '保护此站点' }}
      </button>
      <template v-if="activeOnCurrentSite && contentStatus === 'needs_reload'">
        <p v-if="injectError" role="alert">{{ injectError }}</p>
        <button type="button" class="btn primary" :disabled="injecting" @click="injectIntoCurrentTab">
          {{ injecting ? '正在激活…' : '激活当前页面' }}
        </button>
      </template>
    </section>

    <section class="settings" aria-label="上传设置">
      <label class="field">
        默认用途
        <select :value="settings.defaultPurpose" @change="updatePurpose(($event.target as HTMLSelectElement).value as Purpose)">
          <option v-for="item in BUILTIN_PURPOSES" :key="item.id" :value="item.id" :title="item.note">
            {{ item.label }}
          </option>
        </select>
      </label>
      <label class="field">
        打开方式
        <select :value="settings.displayMode" @change="updateDisplayMode(($event.target as HTMLSelectElement).value as DisplayMode)">
          <option value="auto">自动（优先页内打开）</option>
          <option value="window">独立窗口</option>
        </select>
      </label>
      <label class="field">
        保护范围
        <select :value="settings.siteMode" @change="updateSiteMode(($event.target as HTMLSelectElement).value as SiteMode)">
          <option value="allowlist">仅指定站点</option>
          <option value="all">全部网站（本机除外）</option>
        </select>
      </label>
    </section>

    <section v-if="settings.siteMode === 'allowlist'" class="allowlist">
      <h2>受保护站点</h2>
      <form class="add-row" @submit.prevent="addAllowedHost">
        <input v-model="newHostInput" type="text" placeholder="输入域名，包含子域名" aria-label="添加受保护域名" />
        <button type="submit" class="btn primary" aria-label="添加域名"><Plus /></button>
      </form>
      <ul v-if="settings.allowedHosts.length" class="host-list">
        <li v-for="host in settings.allowedHosts" :key="host">
          <span>{{ host }}</span>
          <button type="button" class="icon" :aria-label="'移除 ' + host" @click="removeAllowedHost(host)">
            <Trash2 />
          </button>
        </li>
      </ul>
    </section>
    <button type="button" class="btn secondary" :disabled="downloading" @click="downloadSample">
      <Download />下载示例订单
    </button>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
  </main>
</template>

<style>
body { width: 360px; min-height: 0; }
.popup { display: grid; gap: 12px; padding: 14px 20px 12px; }
.popup header, .site-row, .field, .host-list li, .switch, .site-status, .add-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.switch { cursor: pointer; }
.switch input {
  appearance: none;
  width: 38px;
  height: 22px;
  margin: 0;
  padding: 3px;
  background: var(--muted);
  border-radius: 12px;
  cursor: pointer;
}
.switch input::before {
  content: '';
  display: block;
  width: 16px;
  height: 16px;
  background: var(--surface);
  border-radius: 50%;
}
.switch input:checked { background: var(--action); }
.switch input:checked::before { transform: translateX(16px); }

.current-site, .settings, .allowlist { display: grid; gap: 8px; }
.current-site { padding: 12px; border-radius: var(--frame); background: var(--soft); }
.site-row strong, .host-list span, .current-site p, .notice { overflow-wrap: anywhere; }
.site-status { flex-shrink: 0; gap: 4px; color: var(--body); }
.field { font-weight: 500; }
.field select, .add-row input {
  min-height: 38px;
  padding-inline: 10px;
  border: 1px solid var(--edge);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--ink);
  font: inherit;
  font-weight: 400;
}
.field select { width: 214px; cursor: pointer; }
.allowlist { border-top: 1px solid var(--line); padding-top: 12px; }
.add-row input { flex: 1; min-width: 0; }
.add-row .btn { min-height: 38px; padding-inline: 12px; }
.host-list { list-style: none; margin: 0; padding: 0; overflow-y: auto; max-height: 108px; }
.host-list li { padding-left: 4px; }
.host-list .icon { min-width: 36px; min-height: 36px; }
.host-list .icon:focus-visible { outline-offset: -3px; }
.host-list .icon:hover, .current-site [role="alert"] { color: var(--danger); }
.host-list svg { width: 16px; height: 16px; }
.notice { text-align: center; color: var(--body); }
</style>
