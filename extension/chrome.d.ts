/** Microsoft Edge / Chromium Manifest V3 扩展最小类型声明（零外部依赖）。 */
declare namespace chrome {
  namespace runtime {
    interface MessageSender {
      readonly id?: string
      readonly tab?: tabs.Tab
      readonly frameId?: number
      readonly url?: string
    }

    interface Port {
      readonly name: string
      readonly sender?: MessageSender
      postMessage(message: unknown): void
      disconnect(): void
      readonly onMessage: {
        addListener(callback: (message: unknown, port: Port) => void): void
        removeListener(callback: (message: unknown, port: Port) => void): void
      }
      readonly onDisconnect: {
        addListener(callback: (port: Port) => void): void
        removeListener(callback: (port: Port) => void): void
      }
    }

    const id: string
    const lastError: { readonly message?: string } | undefined
    function getURL(path: string): string
    function connect(connectInfo?: { readonly name?: string }): Port
    function sendMessage<T = unknown>(message: unknown): Promise<T>
    const onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | void,
      ): void
      removeListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | void,
      ): void
    }
    const onConnect: {
      addListener(callback: (port: Port) => void): void
      removeListener(callback: (port: Port) => void): void
    }
    const onInstalled: {
      addListener(callback: () => void): void
    }
  }

  namespace storage {
    interface StorageChange {
      readonly oldValue?: unknown
      readonly newValue?: unknown
    }
    interface StorageArea {
      get(keys?: string | readonly string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>
      set(items: Record<string, unknown>): Promise<void>
      remove(keys: string | readonly string[]): Promise<void>
    }
    const local: StorageArea
    const onChanged: {
      addListener(callback: (changes: Record<string, StorageChange>, areaName: string) => void): void
      removeListener(callback: (changes: Record<string, StorageChange>, areaName: string) => void): void
    }
  }

  namespace tabs {
    interface Tab {
      readonly id?: number
      readonly url?: string
      readonly title?: string
      readonly active?: boolean
      readonly windowId?: number
    }
    function query(queryInfo: { readonly active?: boolean; readonly currentWindow?: boolean }): Promise<Tab[]>
    function create(createProperties: { readonly url: string }): Promise<Tab>
    function sendMessage<T = unknown>(tabId: number, message: unknown): Promise<T>
  }

  namespace windows {
    interface Window {
      readonly id?: number
    }
    function create(createData: {
      readonly url: string
      readonly type?: 'normal' | 'popup' | 'panel'
      readonly width?: number
      readonly height?: number
      readonly focused?: boolean
    }): Promise<Window>
    function remove(windowId: number): Promise<void>
    const onRemoved: {
      addListener(callback: (windowId: number) => void): void
      removeListener(callback: (windowId: number) => void): void
    }
  }

  namespace action {
    function setBadgeText(details: { readonly text: string; readonly tabId?: number }): Promise<void>
    function setBadgeBackgroundColor(details: { readonly color: string; readonly tabId?: number }): Promise<void>
    function setTitle(details: { readonly title: string; readonly tabId?: number }): Promise<void>
  }

  namespace scripting {
    function executeScript(injection: {
      readonly target: { readonly tabId: number; readonly allFrames?: boolean }
      readonly files: readonly string[]
      readonly world?: 'ISOLATED' | 'MAIN'
    }): Promise<unknown[]>
  }
}
