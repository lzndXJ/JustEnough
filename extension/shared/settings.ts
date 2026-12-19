import type { Purpose } from '../../src/contracts/index.ts'

export type SiteMode = 'allowlist' | 'all'
export type DisplayMode = 'auto' | 'window'

/** 仅保存纯功能配置，绝不存储任何图片、文件名或 OCR 文本。 */
export interface ExtensionSettings {
  readonly enabled: boolean
  readonly siteMode: SiteMode
  readonly allowedHosts: readonly string[]
  readonly blockedHosts: readonly string[]
  readonly defaultPurpose: Purpose
  readonly displayMode: DisplayMode
}

export const SETTINGS_STORAGE_KEY = 'justenough.edge.settings.v1'

export const DEFAULT_SETTINGS: ExtensionSettings = Object.freeze({
  enabled: true,
  siteMode: 'allowlist',
  allowedHosts: Object.freeze(['127.0.0.1', 'localhost', 'taobao.com', 'tmall.com', 'jd.com']),
  blockedHosts: Object.freeze([]),
  defaultPurpose: 'customer_support',
  displayMode: 'auto',
})

/** 提取适合全站白名单的主域名（如 rate.taobao.com -> taobao.com；IP/localhost 保持原样）。 */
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

const VALID_PURPOSES = new Set<Purpose>(['public_post', 'recommend', 'customer_support', 'custom'])

/** 将 URL 或主机名规范化为小写主机名（不含端口与路径）。 */
export function normalizeHost(input: string): string {
  const trimmed = input.trim().toLowerCase()
  if (!trimmed) return ''
  try {
    const parsed = trimmed.includes('://') ? new URL(trimmed) : new URL('https://' + trimmed)
    return parsed.hostname.toLowerCase()
  } catch {
    return trimmed.replace(/\/.*$/, '').replace(/:\d+$/, '').toLowerCase()
  }
}

function sanitizeHosts(value: unknown, fallback: readonly string[]): readonly string[] {
  if (!Array.isArray(value)) return [...fallback]
  const unique = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const host = normalizeHost(item)
    if (host) unique.add(host)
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
  return {
    enabled,
    siteMode,
    allowedHosts,
    blockedHosts,
    defaultPurpose,
    displayMode,
  }
}

/** 判断当前主机名是否命中规则（支持精确匹配，且填写主域名如 taobao.com 时自动匹配其子域名）。 */
function hostMatchesRule(host: string, rule: string): boolean {
  return host === rule || host.endsWith('.' + rule)
}

/** 判断指定主机名当前是否处于隐私拦截保护中。 */
export function isHostProtected(settings: ExtensionSettings, rawHost: string): boolean {
  if (!settings.enabled) return false
  const host = normalizeHost(rawHost)
  if (!host) return false
  if (settings.siteMode === 'all') {
    return !settings.blockedHosts.some(rule => hostMatchesRule(host, rule))
  }
  return settings.allowedHosts.some(rule => hostMatchesRule(host, rule))
}

/** 切换某个站点在当前策略下的启用/暂停状态。 */
export function toggleHostProtection(
  settings: ExtensionSettings,
  rawHost: string,
  enable: boolean,
): ExtensionSettings {
  const host = normalizeHost(rawHost)
  if (!host) return settings
  if (settings.siteMode === 'all') {
    const blocked = enable
      ? settings.blockedHosts.filter(item => item !== host)
      : settings.blockedHosts.includes(host) ? settings.blockedHosts : [...settings.blockedHosts, host]
    return { ...settings, blockedHosts: blocked }
  }
  const allowed = enable
    ? (settings.allowedHosts.includes(host) ? settings.allowedHosts : [...settings.allowedHosts, host])
    : settings.allowedHosts.filter(item => item !== host)
  return { ...settings, allowedHosts: allowed }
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
