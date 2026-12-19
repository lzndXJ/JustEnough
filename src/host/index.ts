import type { ConfirmedFile, Purpose } from '../contracts/index.ts'

export interface OpenOptions {
  readonly image: File
  readonly suggestedPurpose?: Purpose
}

export type OpenResult =
  | { readonly status: 'confirmed'; readonly file: ConfirmedFile }
  | { readonly status: 'cancelled'; readonly file?: never }
  | {
      readonly status: 'error'
      readonly code: 'BUSY' | 'INVALID_IMAGE' | 'PROCESSING_FAILED'
      readonly message: string
      readonly file?: never
    }

/** A 负责的宿主边界。调用方只依赖 open，无需接触编辑器内部数据。 */
export interface JustEnough {
  open(options: OpenOptions): Promise<OpenResult>
}

export function createJustEnough(run: JustEnough['open']): JustEnough {
  let busy = false
  return {
    async open(options) {
      if (busy) return { status: 'error', code: 'BUSY', message: '请先结束当前编辑。' }
      busy = true
      try {
        const result = await run(options)
        if (result.status === 'cancelled') return { status: 'cancelled' }
        if (result.status === 'error') {
          const messages = {
            INVALID_IMAGE: '请选择可读取的 JPEG 或 PNG 图片。',
            BUSY: '请先结束当前编辑。',
            PROCESSING_FAILED: '图片处理未完成。',
          }
          const { code } = result
          if (typeof code !== 'string' || !Object.hasOwn(messages, code)) throw new Error('INVALID_OUTPUT')
          return { status: 'error', code, message: messages[code] }
        }
        // 接入方可能未使用 TypeScript，只有明确确认才能交付副本。
        if (result.status !== 'confirmed') throw new Error('INVALID_OUTPUT')
        const { file } = result
        if (!(file instanceof File) || !file.size || file === options.image) throw new Error('INVALID_OUTPUT')
        // 显式构造，避免把内部任务、原图或识别内容透传给宿主。
        return { status: 'confirmed', file }
      } catch {
        return { status: 'error', code: 'PROCESSING_FAILED', message: '图片处理未完成。' }
      } finally {
        busy = false
      }
    },
  }
}
