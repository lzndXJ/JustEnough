import type { Field, SourceImage } from '../contracts/index.ts'

export { orderRows, rowTop, sampleRecognizer } from './demo.ts'
export { localRecognizer } from './local.ts'
export { extractFields, type OcrWord } from './fields.ts'

/** C 在本地识别。无结果返回 []，失败时 reject。不得上传图片或记录识别正文。 */
export interface Recognizer {
  recognize(image: SourceImage, signal: AbortSignal): Promise<readonly Field[]>
}
