export function isExtensionProtocol(protocol: string | undefined): boolean {
  return protocol === 'chrome-extension:' || protocol === 'moz-extension:'
}

/** 解析本地 OCR 运行时目录，同时兼容 Web 站点与 Edge/Chromium 扩展独立页。 */
export function resolveOcrRuntimeBase(): string {
  const baseUrl = import.meta.env.BASE_URL || '/'
  if (isExtensionProtocol(location.protocol)) {
    return new URL('/ocr-runtime/', location.origin).href
  }
  return new URL(baseUrl.replace(/\/?$/, '/') + 'ocr-runtime/', location.origin).href
}

/** 探测本地 OCR 静态资产是否存在，兼容扩展协议与常规 HTTP(S) 服务。 */
export async function probeOcrAsset(url: string, signal: AbortSignal): Promise<void> {
  if (isExtensionProtocol(new URL(url).protocol)) {
    const response = await fetch(url, { method: 'GET', mode: 'same-origin', signal })
    const contentType = response.headers.get('content-type')
    await response.body?.cancel().catch(() => undefined)
    if (!response.ok || contentType?.includes('text/html')) {
      throw new Error('OCR_UNAVAILABLE')
    }
    return
  }
  const response = await fetch(url, { method: 'HEAD', mode: 'same-origin', signal })
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')
    || response.headers.get('content-length') === '0') {
    throw new Error('OCR_UNAVAILABLE')
  }
}
