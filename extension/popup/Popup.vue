<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Download, Plus, Shield, ShieldCheck, ShieldOff, Trash2 } from '@lucide/vue'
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
    injectError.value = '请在 edge://extensions/ 移除并重新加载 dist-extension 文件夹以生效最新权限'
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
    injectError.value = err instanceof Error ? err.message : '注入失败，请刷新网页重试'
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
  await persist({ ...settings.value, enabled: nextEnabled }, nextEnabled ? '已开启本地上传隐私拦截' : '已全局暂停拦截')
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
  await persist(next, `已添加受保护站点：${host}`)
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
    showNotice('已发起虚构订单下载。')
  } catch {
    showNotice('生成虚构订单失败，请重试。')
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
  <div class="popup">
    <header class="head">
      <div class="brand">
        <ShieldCheck v-if="settings.enabled" class="icon-ok" />
        <ShieldOff v-else class="icon-off" />
        <div>
          <h1>JustEnough</h1>
          <p>Edge 上传前本地隐私保护</p>
        </div>
      </div>
      <label class="switch" :aria-label="settings.enabled ? '关闭全局保护' : '开启全局保护'">
        <input type="checkbox" :checked="settings.enabled" @change="toggleGlobalEnabled" />
        <span class="slider"></span>
      </label>
    </header>

    <section class="card current-site">
      <div class="site-row">
        <div>
          <span class="label">当前标签页</span>
          <strong class="host">{{ currentHost || '非普通网页（无法注入）' }}</strong>
        </div>
        <span class="badge" :class="{ on: activeOnCurrentSite }">
          {{ activeOnCurrentSite ? '保护中' : '未启用' }}
        </span>
      </div>
      <button
        v-if="currentTabSupported"
        type="button"
        class="btn primary full"
        @click="toggleCurrentSite"
      >
        <Shield class="btn-icon" />
        {{ activeOnCurrentSite ? '在此站点暂停拦截' : '在此站点启用拦截' }}
      </button>
      <p v-if="excludedLocalPage" class="hint">本机网页不参与上传拦截。请在购物网站上使用扩展。</p>
      <p v-else-if="contentStatus === 'ready'" class="diag ok">
        拦截器已注入当前页（检测到 {{ detectedInputs }} 个顶层上传框，动态与子框架上传框也会自动接管）
      </p>
      <div v-else-if="contentStatus === 'needs_reload'" class="diag warn">
        <p style="margin:0 0 6px;">当前标签页尚未注入拦截器{{ injectError ? `（${injectError}）` : '' }}。</p>
        <button type="button" class="btn secondary full" :disabled="injecting" @click="injectIntoCurrentTab">
          {{ injecting ? '正在热注入…' : '免刷新立即激活当前页' }}
        </button>
      </div>
      <p v-else-if="!currentTabSupported" class="hint">请打开购物网站，在需要上传图片的页面启用拦截。</p>
    </section>

    <section class="card">
      <label class="field">
        <span class="label">默认脱敏用途</span>
        <select :value="settings.defaultPurpose" @change="updatePurpose(($event.target as HTMLSelectElement).value as Purpose)">
          <option v-for="item in BUILTIN_PURPOSES" :key="item.id" :value="item.id">
            {{ item.label }}（{{ item.badge }}）
          </option>
        </select>
      </label>

      <label class="field">
        <span class="label">弹窗承载方式</span>
        <select :value="settings.displayMode" @change="updateDisplayMode(($event.target as HTMLSelectElement).value as DisplayMode)">
          <option value="auto">自动（优先页内浮层，受限时降级独立窗口）</option>
          <option value="window">始终使用扩展独立窗口（免疫任意 CSP）</option>
        </select>
      </label>

      <label class="field">
        <span class="label">拦截作用范围</span>
        <select :value="settings.siteMode" @change="updateSiteMode(($event.target as HTMLSelectElement).value as SiteMode)">
          <option value="allowlist">仅在已启用站点生效（推荐）</option>
          <option value="all">所有 HTTP/HTTPS 网页（本机除外）</option>
        </select>
      </label>

      <div v-if="settings.siteMode === 'allowlist'" class="allowlist">
        <span class="label">受保护站点列表</span>
        <form class="add-row" @submit.prevent="addAllowedHost">
          <input
            v-model="newHostInput"
            type="text"
            placeholder="输入域名，如 taobao.com、jd.com（自动含子域）"
            aria-label="添加受保护域名"
          />
          <button type="submit" class="btn secondary" aria-label="添加域名"><Plus class="btn-icon" /></button>
        </form>
        <ul class="host-list">
          <li v-for="host in settings.allowedHosts" :key="host">
            <span>{{ host }}</span>
            <button type="button" class="del" :aria-label="`移除 ${host}`" @click="removeAllowedHost(host)">
              <Trash2 class="del-icon" />
            </button>
          </li>
        </ul>
      </div>
    </section>

    <button type="button" class="btn secondary full" :disabled="downloading" @click="downloadSample">
      <Download class="btn-icon" />下载虚构订单测试图
    </button>

    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <p class="privacy-foot">所有识别与遮挡均在本地浏览器内存完成，不抓包、不上传原图。</p>
  </div>
</template>

<style>
* { box-sizing: border-box; }
body {
  margin: 0;
  width: 348px;
  font-family: -apple-system, BlinkMacSystemFont, "Inter", "Microsoft YaHei", "PingFang SC", sans-serif;
  font-size: 13px;
  color: #161616;
  background: #f8f8f8;
}
.popup { padding: 14px; display: flex; flex-direction: column; gap: 12px; }
.head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.brand { display: flex; align-items: center; gap: 10px; }
.brand h1 { margin: 0; font-size: 15px; line-height: 1.2; }
.brand p { margin: 2px 0 0; font-size: 11px; color: #666; }
.icon-ok { width: 22px; height: 22px; color: #16a34a; flex-shrink: 0; }
.icon-off { width: 22px; height: 22px; color: #737373; flex-shrink: 0; }
.switch { position: relative; display: inline-block; width: 40px; height: 22px; cursor: pointer; }
.switch input { opacity: 0; width: 0; height: 0; }
.slider {
  position: absolute; inset: 0; background: #d4d4d4; border-radius: 999px; transition: 0.2s;
}
.slider::before {
  content: ""; position: absolute; width: 16px; height: 16px; left: 3px; top: 3px;
  background: #fff; border-radius: 50%; transition: 0.2s;
}
.switch input:checked + .slider { background: #16a34a; }
.switch input:checked + .slider::before { transform: translateX(18px); }

.card {
  background: #fff;
  border: 1px solid #e5e5e5;
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.site-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.label { display: block; font-size: 11px; color: #666; margin-bottom: 3px; }
.host { display: block; font-size: 13px; word-break: break-all; }
.badge {
  font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px;
  background: #f0f0f0; color: #666; flex-shrink: 0;
}
.badge.on { background: #dcfce7; color: #15803d; }
.field { display: flex; flex-direction: column; gap: 4px; }
.field select, .add-row input {
  width: 100%; padding: 7px 9px; border: 1px solid #d4d4d4; border-radius: 7px;
  background: #fff; color: #161616; font-size: 12px;
}
.add-row { display: flex; gap: 6px; }
.host-list {
  list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 4px;
  max-height: 110px; overflow: auto;
}
.host-list li {
  display: flex; align-items: center; justify-content: space-between;
  padding: 5px 8px; background: #f8f8f8; border-radius: 6px; font-size: 12px;
}
.del {
  border: 0; background: transparent; cursor: pointer; color: #737373; padding: 2px; display: inline-flex;
}
.del:hover { color: #b42318; }
.del-icon { width: 14px; height: 14px; }
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  padding: 7px 12px; border-radius: 8px; font-size: 12px; font-weight: 500;
  cursor: pointer; border: 1px solid transparent;
}
.btn.full { width: 100%; }
.btn.primary { background: #161616; color: #fff; }
.btn.primary:hover { background: #333; }
.btn.secondary { background: #f4f4f5; color: #161616; border-color: #e4e4e7; }
.btn.secondary:hover { background: #e8e8ec; }
.btn-icon { width: 14px; height: 14px; }
.hint { margin: 0; font-size: 11px; color: #666; line-height: 1.45; }
.diag { margin: 0; font-size: 11px; padding: 6px 8px; border-radius: 6px; line-height: 1.45; }
.diag.ok { background: #f0fdf4; color: #166534; border: 1px solid #bbf7d0; }
.diag.warn { background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; font-weight: 500; }
.notice {
  margin: 0; padding: 6px 10px; border-radius: 7px; font-size: 12px;
  background: #dcfce7; color: #166534; text-align: center;
}
.privacy-foot { margin: 0; font-size: 11px; color: #737373; text-align: center; line-height: 1.4; }
</style>
