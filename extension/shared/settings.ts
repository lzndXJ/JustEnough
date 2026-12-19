import type { Purpose } from '../../src/contracts/index.ts'

export type SiteMode = 'allowlist' | 'all'
export type DisplayMode = 'auto' | 'window'

/** 仅保存纯功能配置，绝不存储任何图片、文件名或 OCR 文本。 */
export interface ExtensionSettings {
  readonly enabled: boolean
  readonly siteMode: SiteMode
  readonly allowedHosts: readonly string[]
  readonly blockedHosts: readonly string[]
  /** 父域暂停时单独恢复的主机名，不向下级域名继承。 */
  readonly resumedHosts: readonly string[]
  readonly defaultPurpose: Purpose
  readonly displayMode: DisplayMode
}

export const SETTINGS_STORAGE_KEY = 'justenough.edge.settings.v1'

export const DEFAULT_SETTINGS: ExtensionSettings = Object.freeze({
  enabled: true,
  siteMode: 'allowlist',
  allowedHosts: Object.freeze(['taobao.com', 'tmall.com', 'jd.com']),
  blockedHosts: Object.freeze([]),
  resumedHosts: Object.freeze([]),
  defaultPurpose: 'customer_support',
  displayMode: 'auto',
})

const VALID_PURPOSES = new Set<Purpose>(['public_post', 'recommend', 'customer_support', 'custom'])

/** 将 URL 或主机名规范化为小写主机名（不含端口与路径）。 */
export function normalizeHost(input: string): string {
  const value = input.trim()
  if (!value || /[\\\s]/.test(value)) return ''
  try {
    // 裸 IPv6 只有补上方括号后才能交给 URL 解析，不能把末段当成端口截掉。
    const authority = value.split(/[/?#]/, 1)[0]!
    const bareIPv6 = !authority.startsWith('[') && authority.split(':').length > 2
    const address = bareIPv6 ? '[' + authority + ']' : value
    const url = new URL(address.includes('://') ? address : 'https://' + address)
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return ''
    const host = url.hostname.replace(/\.$/, '')
    if (host.startsWith('[')) return host
    if (host.length > 253 || !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return ''
    return host
  } catch {
    return ''
  }
}

/** 无论历史白名单或全站设置如何，都让本机工具自行处理选图。 */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return host === '0.0.0.0' || host === '::' || host === '[::]' || host === '::1'
    || host === 'localhost' || host.endsWith('.localhost')
    || /^127(?:\.\d{1,3}){3}$/.test(host) || host === '[::1]'
}

/** 提取适合主域规则的根域名（如 rate.taobao.com -> taobao.com；IP/localhost 保持原样）。 */
export function toRegistrableHost(rawHost: string): string {
  const host = normalizeHost(rawHost)
  if (!host || host === 'localhost' || /^\d+(?:\.\d+){3}$/.test(host)) return host
  const parts = host.split('.').filter(Boolean)
  if (parts.length <= 2) return host
  const lastTwo = parts.slice(-2).join('.')
  if (['com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'co.uk'].includes(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.')
  }
  return lastTwo
}

function sanitizeHosts(value: unknown, fallback: readonly string[]): readonly string[] {
  if (!Array.isArray(value)) return [...fallback]
  const unique = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const host = normalizeHost(item)
    if (host && !isLoopbackHost(host)) unique.add(host)
  }
  return [...unique]
}

/** 校验并归一化从存储中读取的配置，防止脏数据导致拦截失效。 */
export function sanitizeSettings(raw: unknown): ExtensionSettings {
  if (!raw || typeof raw !== 'object') return DEFAULT_SETTINGS
  const record = raw as Record<string, unknown>
  const enabled = typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_SETTINGS.enabled
  const siteMode: SiteMode = record.siteMode === 'all' || record.siteMode === 'allowlist'
    ? record.siteMode
    : DEFAULT_SETTINGS.siteMode
  const defaultPurpose: Purpose = typeof record.defaultPurpose === 'string'
    && VALID_PURPOSES.has(record.defaultPurpose as Purpose)
    ? (record.defaultPurpose as Purpose)
    : DEFAULT_SETTINGS.defaultPurpose
  const displayMode: DisplayMode = record.displayMode === 'window' || record.displayMode === 'auto'
    ? record.displayMode
    : DEFAULT_SETTINGS.displayMode
  const allowedHosts = sanitizeHosts(record.allowedHosts, DEFAULT_SETTINGS.allowedHosts)
  const blockedHosts = sanitizeHosts(record.blockedHosts, DEFAULT_SETTINGS.blockedHosts)
  const resumedHosts = sanitizeHosts(record.resumedHosts, DEFAULT_SETTINGS.resumedHosts)
    .filter(host => inheritsPause(host, blockedHosts))
  return {
    enabled,
    siteMode,
    allowedHosts,
    blockedHosts,
    resumedHosts,
    defaultPurpose,
    displayMode,
  }
}

/** 判断当前主机名是否命中规则（支持精确匹配，且填写主域名如 taobao.com 时自动匹配其子域名）。 */
function hostMatchesRule(host: string, rule: string): boolean {
  return host === rule || host.endsWith('.' + rule)
}

function inheritsPause(host: string, blockedHosts: readonly string[]): boolean {
  return !blockedHosts.includes(host) && blockedHosts.some(rule => host.endsWith('.' + rule))
}

/** 判断指定主机名当前是否处于隐私拦截保护中（支持子域局部暂停，不误伤同级子域）。 */
export function isHostProtected(settings: ExtensionSettings, rawHost: string): boolean {
  if (!settings.enabled) return false
  const host = normalizeHost(rawHost)
  if (!host || isLoopbackHost(host)) return false
  if (settings.siteMode === 'allowlist' && !settings.allowedHosts.some(rule => hostMatchesRule(host, rule))) return false
  return settings.resumedHosts.includes(host) || !settings.blockedHosts.some(rule => hostMatchesRule(host, rule))
}

/**
 * 统一按当前精确主机名切换保护状态：
 * - 暂停子域时绝不删除父域白名单规则，仅对当前精确子域记录暂停，避免误关同级子域；
 * - 恢复子域时只移除当前主机的暂停规则，保留父域暂停并按需记录精确例外。
 */
export function toggleHostProtection(
  settings: ExtensionSettings,
  rawHost: string,
  enable: boolean,
): ExtensionSettings {
  const host = normalizeHost(rawHost)
  if (!host || isLoopbackHost(host)) return settings

  let allowedHosts = settings.allowedHosts
  if (settings.siteMode === 'allowlist') {
    if (!enable) {
      allowedHosts = allowedHosts.filter(rule => rule !== host)
    } else if (!allowedHosts.some(rule => hostMatchesRule(host, rule))) {
      allowedHosts = [...allowedHosts, host]
    }
  }

  const blockedHosts = settings.blockedHosts.filter(rule => rule !== host)
  const covered = settings.siteMode === 'all' || allowedHosts.some(rule => hostMatchesRule(host, rule))
  if (!enable && covered && !inheritsPause(host, blockedHosts)) {
    blockedHosts.push(host)
  }

  // 父域恢复时清理不再需要的例外，避免下次暂停父域时意外生效。
  const resumedHosts = settings.resumedHosts.filter(item => item !== host && inheritsPause(item, blockedHosts))
  if (enable && inheritsPause(host, blockedHosts)) resumedHosts.push(host)
  return { ...settings, allowedHosts, blockedHosts, resumedHosts }
}

/** 从 chrome.storage.local 读取扩展配置。 */
export async function loadSettings(): Promise<ExtensionSettings> {
  try {
    const result = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    return sanitizeSettings(result[SETTINGS_STORAGE_KEY])
  } catch {
    return DEFAULT_SETTINGS
  }
}

/** 保存扩展配置到 chrome.storage.local。 */
export async function saveSettings(settings: ExtensionSettings): Promise<ExtensionSettings> {
  const normalized = sanitizeSettings(settings)
  await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: normalized })
  return normalized
}
