/** 串联四个模块的最小示例。仅在测试里模拟用户画框和点击确认。 */
import { createSession, type ReadImage, type Services } from '../src/app/index.ts'
import type { EditorEmits } from '../src/editor/index.ts'
import type { Download } from '../src/output/index.ts'
import { mask } from './fixtures.ts'

export async function simulateManualFlow(
  selectedFile: File,
  readImage: ReadImage,
  services: Services,
  download: Download,
) {
  const image = await readImage(selectedFile)
  const session = createSession(image, 'public_post', services)
  try {
    const { edits } = session.editorProps()
    const event: EditorEmits['update:edits'] = [{ ...edits, masks: [mask] }]
    session.update(...event)

    const shown = await session.preview()
    const confirmed = session.confirm(shown)
    download(confirmed)
    return shown.file
  } finally {
    session.close()
  }
}
