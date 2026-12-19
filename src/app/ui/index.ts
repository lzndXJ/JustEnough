// 两个入口共用的浏览器界面。会话的 index.ts 保持纯 TypeScript，便于 Node 直接测试。
export { default as Workspace } from '../Workspace.vue'
export { sampleOrder } from '../sample.ts'
export { default as ImagePicker } from './ImagePicker.vue'
export { default as CopyPreview } from './CopyPreview.vue'
export { default as PurposeTemplateDialog } from './PurposeTemplateDialog.vue'
export { default as headphones } from './headphones.webp'
export { fileSize } from './fileSize.ts'
