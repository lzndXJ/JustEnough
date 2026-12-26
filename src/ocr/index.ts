import type { Field, Rect, SourceImage } from '../contracts/index.ts'

export { orderRows, rowTop, sampleProduct, sampleRecognizer } from './demo.ts'
export { localRecognizer, tesseractRecognizer } from './local.ts'
export { layoutLines } from './layout.ts'
export { extractFields, extractRegionFields, type OcrWord } from './fields.ts'

/** C 在本地识别。无结果返回 []，失败时 reject。不得上传图片或记录识别正文。 */
export interface Recognizer {
  recognize(image: SourceImage, signal: AbortSignal): Promise<readonly Field[]>
  /** 对单个手动遮挡区域执行局部 OCR 识别，仅当包含有效文字时返回用于信息卡的字段，图片区域返回 []。 */
  recognizeRegion?(image: SourceImage, rect: Rect, maskId: string, signal: AbortSignal): Promise<readonly Field[]>
}
