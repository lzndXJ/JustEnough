import { isLoopbackHost } from '../shared/settings.ts'

/**
 * 运行于网页 MAIN World 的极简兼容钩子。
 * 处理“动态创建但未插入 DOM 树即触发选图”的 <input type="file">
 * （涵盖 click()、showPicker() 与 dispatchEvent(MouseEvent('click'))），
 * 将其临时挂入隐藏容器，确保 Isolated World 拦截器能在捕获阶段接管选图事件。
 * 本脚本不读取任何图片数据，也不向页面暴露任何扩展内部对象。
 */
(() => {
  if (isLoopbackHost(location.hostname)) return
  const MARK = Symbol.for('justenough.edge.detachedHook.v1')
  const globalObj = window as unknown as Record<symbol, boolean>
  if (globalObj[MARK]) return
  globalObj[MARK] = true

  const HOST_ATTR = 'data-justenough-detached-host'
  const nativeClick = HTMLInputElement.prototype.click
  const nativeShowPicker = (HTMLInputElement.prototype as HTMLInputElement & { showPicker?: () => void }).showPicker
  const nativeDispatchEvent = EventTarget.prototype.dispatchEvent

  function ensureHost(): HTMLDivElement | null {
    const parent = document.body ?? document.documentElement
    if (!parent) return null
    let host = parent.querySelector<HTMLDivElement>(`div[${HOST_ATTR}]`)
    if (!host) {
      host = document.createElement('div')
      host.setAttribute(HOST_ATTR, '1')
      host.style.cssText = 'position:fixed;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none;'
      parent.appendChild(host)
    }
    return host
  }

  function attachIfDetachedFileInput(el: unknown) {
    try {
      if (!(el instanceof HTMLInputElement) || el.type !== 'file' || el.isConnected) return
      const host = ensureHost()
      if (!host) return
      host.appendChild(el)
      window.setTimeout(() => {
        if (el.parentElement === host && !el.files?.length) {
          el.remove()
        }
      }, 120_000)
    } catch {
      // 保持与原生行为一致，不阻断页面正常交互。
    }
  }

  HTMLInputElement.prototype.click = function patchedFileInputClick(this: HTMLInputElement) {
    attachIfDetachedFileInput(this)
    return nativeClick.call(this)
  }

  if (typeof nativeShowPicker === 'function') {
    ;(HTMLInputElement.prototype as HTMLInputElement & { showPicker?: () => void }).showPicker =
      function patchedShowPicker(this: HTMLInputElement) {
        attachIfDetachedFileInput(this)
        return nativeShowPicker.call(this)
      }
  }

  EventTarget.prototype.dispatchEvent = function patchedDispatchEvent(this: EventTarget, event: Event) {
    if (event?.type === 'click') {
      attachIfDetachedFileInput(this)
    }
    return nativeDispatchEvent.call(this, event)
  }
})()
