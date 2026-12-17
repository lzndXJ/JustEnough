import type { CardRow, ConfirmedFile, Rect, SourceImage } from '../contracts/index.ts'

export { download, encodePng, renderAndVerify } from './png.ts'

export type RenderInput =
  | { readonly mode: 'original'; readonly source: SourceImage; readonly masks: readonly Rect[] }
  | { readonly mode: 'card'; readonly rows: readonly CardRow[] }

/** D 编码后重新解码，校验通过才返回新文件。失败要抛错，不能用原图兜底。 */
export type RenderAndVerify = (input: RenderInput) => Promise<File>
export type Download = (file: ConfirmedFile) => void

export interface Preview {
  readonly file: File
  readonly requestId: number
}

/** 每个任务一个实例。即使内容相同，也只接受最后一次生成的文件。 */
export function createOutput(renderAndVerify: RenderAndVerify) {
  let serial = 0
  let current: Preview | undefined

  function invalidate() {
    serial++
    current = undefined
  }

  async function preview(buildInput: () => RenderInput): Promise<Preview> {
    invalidate()
    const requestId = serial
    const input = buildInput()
    const file = await renderAndVerify(input)
    if (requestId !== serial) throw new Error('STALE_PREVIEW')
    if (!(file instanceof File) || !file.size || (input.mode === 'original' && file === input.source.file)) {
      throw new Error('INVALID_OUTPUT')
    }
    current = Object.freeze({ file, requestId })
    return current
  }

  function confirm(shown: Preview): ConfirmedFile {
    if (!current || current !== shown) throw new Error('STALE_PREVIEW')
    const file = current.file
    invalidate()
    return file as ConfirmedFile
  }

  return { preview, confirm, invalidate }
}
