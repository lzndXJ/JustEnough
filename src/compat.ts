// 为内置 Chromium 版本低于 116 的 Android 系统 WebView 补齐标准 API 垫片。
if (typeof Object.hasOwn !== 'function') {
  Object.hasOwn = (target: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(target, key)
}

for (const Proto of [Array.prototype, String.prototype, Uint8Array.prototype] as Array<{ at?: (index: number) => unknown; length?: number }>) {
  if (typeof Proto.at !== 'function') {
    Object.defineProperty(Proto, 'at', {
      configurable: true,
      writable: true,
      value(this: ArrayLike<unknown>, index: number) {
        const n = Math.trunc(index) || 0
        const k = n < 0 ? this.length + n : n
        return k < 0 || k >= this.length ? undefined : this[k]
      },
    })
  }
}

if (typeof AbortSignal !== 'undefined') {
  if (typeof AbortSignal.prototype.throwIfAborted !== 'function') {
    AbortSignal.prototype.throwIfAborted = function throwIfAborted(this: AbortSignal) {
      if (this.aborted) {
        throw this.reason ?? new DOMException('The operation was aborted.', 'AbortError')
      }
    }
  }

  if (typeof AbortSignal.timeout !== 'function') {
    AbortSignal.timeout = (ms: number): AbortSignal => {
      const controller = new AbortController()
      setTimeout(() => {
        controller.abort(new DOMException('The operation timed out.', 'TimeoutError'))
      }, ms)
      return controller.signal
    }
  }

  if (typeof AbortSignal.any !== 'function') {
    AbortSignal.any = (signals: Iterable<AbortSignal>): AbortSignal => {
      const list = Array.from(signals)
      const controller = new AbortController()
      for (const item of list) {
        if (item.aborted) {
          controller.abort(item.reason)
          return controller.signal
        }
      }
      const cleanup: Array<() => void> = []
      for (const item of list) {
        const onAbort = () => {
          for (const off of cleanup) off()
          cleanup.length = 0
          controller.abort(item.reason)
        }
        item.addEventListener('abort', onAbort, { once: true })
        cleanup.push(() => item.removeEventListener('abort', onAbort))
      }
      return controller.signal
    }
  }
}

export {}
