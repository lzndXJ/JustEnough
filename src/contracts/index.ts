/** 四个模块共享的纯数据。不要在此导入 Vue、OCR 引擎或业务实现。 */
export type Purpose = 'public_post' | 'recommend' | 'customer_support' | 'custom'
export type Mode = 'original' | 'card'

/** 用户自定义的自动遮挡模板，仅保存模板名称与需要自动遮挡的字段类型。 */
export interface CustomPurposeTemplate {
  readonly id: string
  readonly name: string
  readonly hideKinds: readonly FieldKind[]
}

/** 只有输出模块能在用户确认有效预览后授予此类型。运行时仍检查文件身份。 */
declare const confirmed: unique symbol
export type ConfirmedFile = File & { readonly [confirmed]: true }

/** A 校验后提供。宽高和后续绘制均使用同一解码方向。 */
export interface SourceImage {
  readonly file: File
  readonly width: number
  readonly height: number
}

/** 原图像素，左上为 (0, 0)，向右、下为正。缩放、滚动、设备像素比不进入此类型。 */
export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface MaskRegion extends Rect {
  readonly id: string
}

export type FieldKind =
  | 'recipient' | 'phone' | 'address' | 'order_id'
  | 'product' | 'price' | 'date' | 'other'

/** C 输出的候选。同一字段可能出现多次，位置不可靠时禁止猜测坐标。 */
export interface Field {
  readonly id: string
  readonly kind: FieldKind
  readonly value: string
  /** 只能确定姓名所在区域时 value 为空，不用猜测的文字生成信息卡。 */
  readonly positionOnly?: 'name' | 'maskedName'
  /** 位置可用不代表识别文字可靠。用于信息卡全文前要先核对。 */
  readonly needsTextReview?: boolean
  /** 同值合并后保留各处识别出的标准金额或时间名称。 */
  readonly labels?: readonly string[]
  readonly occurrences: readonly {
    readonly id: string
    readonly rect: Rect | null
    /** 该次出现关联的手动遮挡来源框标识（仅排除自身来源框，其余重叠框仍须拦截）。 */
    readonly sourceMaskId?: string
  }[]
  /** 由手动遮挡框局部 OCR 提取并用于建立信息卡的来源框标识。 */
  readonly sourceMaskId?: string
}

export type Visibility = 'hidden' | 'full' | 'last_two' | 'last_four' | 'city' | 'district'
  | 'masked_name' | 'name_edges' | 'price_range' | 'price_band' | 'month_only' | 'date_only'
  | 'order_two' | 'order_four'

/** 仅记录用户的明确决定。修正值后应重新选择可见范围，旧许可不沿用。 */
export interface FieldChoice {
  readonly fieldId: string
  readonly visibility: Visibility
  /** 明确修正或核对的文本。确认原文无误时可与 field.value 相同。 */
  readonly correctedValue?: string
}

export interface Edits {
  readonly mode: Mode
  readonly masks: readonly MaskRegion[]
  readonly choices: readonly FieldChoice[]
  /** 手选上限约束卡片推荐和原图遮挡，不授予展示许可。绑定本任务内的识别证据，随快照撤销。 */
  readonly cardLimits?: ReadonlyMap<string, { readonly source: Field; readonly visibility: Exclude<Visibility, 'full'> }>
  /** 本次信息卡获准使用的独立照片选区，使用原图像素坐标。 */
  readonly cardPhoto?: Rect | undefined
  /** 仅控制卡片布局，字段能否展示仍由规则模块判断。 */
  readonly cardOrder: readonly string[]
  readonly rejectedSuggestionIds: readonly string[]
}

export interface EditContext {
  readonly purpose: Purpose
  readonly customTemplate?: CustomPurposeTemplate
  readonly fields: readonly Field[]
  readonly edits: Edits
}

export interface Suggestion {
  readonly id: string
  readonly fieldId: string
  readonly action: 'hide' | 'review'
  readonly reason: string
}

/** 卡片渲染仅使用获准的展示文本，不能让输出模块再从 OCR 原文取值。 */
export interface CardRow {
  readonly label: string
  readonly text: string
  readonly corrected: boolean
}
