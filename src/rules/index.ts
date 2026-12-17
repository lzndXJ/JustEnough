import type { CardRow, EditContext, Edits, Rect, Suggestion } from '../contracts/index.ts'

export { basicRules, getFieldMasks } from './basic.ts'

/** 换用途时保留已有遮挡。保守起见，之前允许公开的字段须按新用途重新核对。 */
export function resetForPurpose(edits: Edits): Edits {
  return {
    ...edits,
    rejectedSuggestionIds: [],
    choices: edits.choices.map(choice => ({ ...choice, visibility: 'hidden' })),
  }
}

/** 原图分支只补充规则要求的遮挡。手动画框由 A 保留并合并，不允许被建议覆盖。 */
export type ResolvedContent =
  | { readonly mode: 'original'; readonly extraMasks: readonly Rect[] }
  | { readonly mode: 'card'; readonly rows: readonly CardRow[] }

export interface RuleEngine {
  /** 建议只供界面展示，未采纳不代表用户同意公开或修改。 */
  suggest(context: EditContext): readonly Suggestion[]
  /** 根据现有决定计算输出。卡片排除未核对的敏感冲突项，无法安全生成时抛错。 */
  resolve(context: EditContext): ResolvedContent
}
