# JustEnough

用同一个编辑器处理订单截图。独立页让用户下载确认后的副本，模拟售后页将该副本加入附件栏，用户另行提交申请。

两个入口都能使用示例订单，或读取一张本地 JPEG/PNG 图片。可按分享用途自动勾选、画框、移动和调整大小，按住对比原图，最后预览并确认交付 PNG。图片在浏览器内处理，无需后端、账号或密钥。

**范围说明**　示例订单是虚构数据，使用固定字段与坐标。两个入口均对外部图运行本地 OCR，根据当前用途自动勾选可定位字段。识别中或失败时仍可手动画框。原图模式支持整项遮挡、保留和手动画框。信息卡仅绘制获准展示的文字，可预览、下载或添加为售后附件。文件校验无法发现未指定的敏感区域，请在确认前检查有无遗漏。

## 本地启动

使用 Node.js 24 和 npm。首次克隆后进入仓库根目录，执行以下命令。

```sh
npm ci
npm run dev
```

打开终端显示的本地地址，默认端口为 5173。开发服务只监听本机，端口被占用时以终端输出为准。

| 入口 | 可以怎样试用 |
| --- | --- |
| [截图处理](http://127.0.0.1:5173/) | 在示例上勾选字段或手动画框，点击预览，再确认下载。导入自己的图片后直接拖动画框 |
| [模拟售后](http://127.0.0.1:5173/demo/after-sales) | 选择示例订单或本地图片，处理后确认副本，检查附件并模拟提交。关闭未保存的图片编辑时需确认，取消替换会保留原附件 |

修改问题描述或添加凭证后，未提交就切换页面或在站内后退时会询问是否放弃草稿。取消离开可继续填写，提交后再修改会重新启用保护。草稿仅在当前页面的内存中保留，刷新或关闭标签页不能恢复。浏览器刷新提醒只针对尚未确认的图片编辑。

两个入口都支持选择、拖入或粘贴单张 JPEG / PNG 图片。解码前检查文件头，文件最多 15 MB，长边最多 12,000 像素，总像素最多 1,200 万。换图时，若有未保存的编辑，会在新图片读取成功后再确认替换。读取失败或取消时保留原编辑。

### 编辑与核对

- **自动勾选**　识别完成或切换用途时，原图会按当前用途自动勾选可完整定位的字段。可随时取消或重新勾选。切换用途时替换自动勾选，保留手动勾选和画框；「自己选择」取消自动勾选。无法完整定位的字段不列入勾选列表。编辑区和预览会单独提醒字段名，请在原图逐处检查并手动框选。
- **画布**　选「框选」后拖动添加遮挡。示例和导入的图片都用绿色实线框标记选区，编辑时框内内容可见，预览、下载和售后附件中才会遮成纯黑。点击遮挡框先选中，再拖动、调整边缘或用浮动工具取消。手机默认浏览，双指缩放，放大后可拖动平移。长图按宽度显示，点缩放百分比切换适应窗口或原始大小。按住对比按钮临时查看原图。
- **字段编辑**　在「选择要遮挡的内容」里勾选字段。电脑上用字段旁的铅笔编辑，手机上用「选择遮挡项」旁的铅笔。修正后需重新选择可见范围，图片文字保持原样。若选项为灰色，表示至少一处位置不可靠，请用「框选」手动遮挡。清除无效选择时会保留已有手动框。
- **识别名称**　宽屏截图使用自动分栏识别。地址没有标签时，系统根据行政区、街道和门牌号查找收货地址，不保证覆盖签收消息里的取件地点。金额和时间通过可选的 `Field.labels` 传递已知名称，同类型同值的多个位置仍联动遮挡。原图面板显示数值和重复次数，信息卡只展示授权后的内容。
- **信息卡**　点工具栏的「信息卡」，逐项授权、选择脱敏范围并排序。有效的修改会自动生成新预览，只有当前副本加载完成后才能确认。未授权、与手动框冲突或格式不可靠的内容不会进入展示计数。存在撤销或重做记录时，切换模式需确认。取消切换会保留当前预览、选择和历史。确认切换会清空历史并撤回展示许可。返回原图后，已定位字段默认全部遮挡，手动框仍在。
- **键盘**　Ctrl / ⌘ + Z 撤销，加 Shift 重做，也可用 Ctrl + Y。选框选工具后聚焦画布，按回车添加框。选中框时方向键移动，Shift + 方向键调整大小，Delete 或 Backspace 删除，Esc 取消选中。在文本框中保留原生输入行为。
- **预览**　预览会同时核对整项隐藏、逐处选择和手动框。点击带下划线的字段可返回编辑器核对。多位置字段会提示可见数量，默认目标已被遮住时不提供跳转。「自己选择」不显示编辑建议，预览仍提醒检查已识别的个人信息和订单号。识别中、识别不可用或没有找到字段时仍可手动遮挡。外部图的提示仅供核对，不能保证识别完整。点「原始大小」可逐段查看。确认前不会下载或添加附件。售后页默认发给客服，可以更改用途，点击附件缩略图可查看确认过的副本。

执行 `npm test` 检查 TypeScript 和 Vue 组件类型并运行测试。执行 `npm run build` 构建到 `dist/`，再用 `npm run preview` 预览构建结果。运行测试无需联网。安装依赖后，本地页面无需联网。

[PNG 输出回归测试](tests/output.test.mjs) 在 Chromium、Firefox 和 WebKit 上分别检查原图与信息卡的预览、实际下载和售后附件。首次完整复测请联网执行一次 `npx playwright-core install chromium firefox webkit`。已有 Edge 或 Chrome 可用作 Chromium，也可通过 `CHROMIUM_PATH` 指定路径。缺少某个引擎时，`npm test` 会标明跳过对应组。单独运行 `node --test tests/output.test.mjs` 时无需手动启动开发服务。

[编辑交互测试](tests/editor-ui.test.mjs) 同样使用本地浏览器。[字段状态测试](tests/field-state.test.mjs) 用虚构的多位置字段检查权限、手动框、用途切换和重新识别。[编辑器回归](tests/editor-browser.test.mjs) 覆盖手柄位移、弹窗快捷键、无效选择和跨模式撤权。编辑器复用 B 的[坐标](src/editor/masks.ts)、[历史](src/editor/history.ts)、[字段](src/editor/fields.ts)与[卡片](src/editor/card.ts)模块，每次变更只向会话提交一份 `Edits` 快照。

### 信息卡成图与文件校验

在示例上选择「信息卡」→「手机号码」→「仅留后四位」。在同一列表设置展示范围和顺序，预览会自动更新。卡片应只列出 `*******0268`。选择其他展示项后可以调整顺序。空卡片需要先授权，遇到冲突可点「核对字段」修改或隐藏相应内容。确认后，独立页下载 `JustEnough-card.png`，售后页将同一份已确认的卡片加入附件栏。

- [卡片排版](src/output/card.ts) 按规则返回的行顺序绘制，逐项标注「人工修正」，并注明「信息整理，非正式凭证」。宽度为 960 像素，长内容自动换行，高度超过 12,000 像素时需减少展示内容。不会自动截断文字或改用原图。
- [PNG 校验](src/output/png.ts) 在 sRGB 画布绘制，先检查编码器生成的块及 CRC，再移除 Firefox 的 `deBG` 和 WebKit 的 `sBIT`、`iCCP`。macOS WebKit 附加的 `eXIf` 仅在符合固定的 68 字节布局、只含 sRGB 和匹配的画布尺寸时才会被识别并移除。其他 EXIF 一律拒绝。最终文件仅允许单帧 8 位 RGB/RGBA 和可选 sRGB 标记。校验文件签名、尺寸、块顺序、CRC 和结尾后，重新解码同一份文件，逐像素比对绘制结果并核对遮挡区为不透明纯黑。异常时保留编辑，可重新预览。
- [预览与下载](src/output/index.ts) 通过 Web Crypto 计算 `Preview.sha256`，需使用本机地址或 HTTPS。摘要只在内存中用于核对文件字节。即使摘要相同，也只有当前预览对象能确认一次。确认后直接下载或交还宿主，不再编码。浏览器只能报告是否发起下载，无法判断文件是否已保存。若启动失败，请检查下载设置后重新预览并确认。

执行 `node --test tests/output*.test.mjs` 可单独运行文件结构、过期请求、下载重试和两个入口的输出测试。

### 本地识别自测

运行 `npm run dev` 后，打开[浏览器自测](http://127.0.0.1:5173/tests/ocr-browser.html)。程序绘制虚构订单，调用真实识别器，核对两处号码的遮挡像素、预览与确认文件的一致性、卡片仅保留后四位，以及修正号码后旧许可是否失效。该页仅用于开发，未加入正式路由。字体和图像质量会影响结果。

启动和构建时，`npm run prepare:ocr` 从已安装的依赖复制 Tesseract.js 引擎及简体中文、英文模型到 `public/ocr-runtime/`。这些生成文件无需提交。识别在本机浏览器运行，首次调用时加载同源资源。无需上传图片或设置 API 密钥。

- A 在创建会话时对外部图片传入 `recognizer: localRecognizer`，示例继续用 `sampleRecognizer`。识别过程中仍能画框，失败时保留手动编辑。外部图片的字段 ID 仅用于当前批次。重试成功后保留手动框，清空旧的字段选择、排序、建议拒绝记录及关联的撤销历史，避免按识别顺序继承旧授权。
- B 用 `suggestions` 展示建议。仅 `hide` 可自动勾选，`review` 需核对具体原因。原图用 `getFieldMasks(field)` 判断能否整项遮挡，返回 `null` 时引导手动画框。
- C 在 [local.ts](src/ocr/local.ts) 里运行识别，[fields.ts](src/ocr/fields.ts) 提取手机号、订单编号、收件人、地址、带标签的商品名称、人民币价格和日期。重复项与相邻地址续行保留各自的位置。模糊图片、复杂排版或缺少标签可能导致误识别或漏识别。

### 字段编辑与信息卡

从 [rules/index.ts](src/rules/index.ts) 导入以下函数。B 将返回的完整 `Edits` 通过 `update:edits` 交给 A，A 调用 `session.update(next)` 使旧预览失效。每步都用最新的 `session.editorProps()` 作为 `context`。可参考[会话测试](tests/privacy.test.mjs)。

| 操作 | 接口与约定 |
| --- | --- |
| 查看用途建议 | `getPurposeAdvice(purpose, kind)` 返回 `hide`、`optional`、`keep` 或 `custom`。三种预设均建议遮挡收件人、手机和地址。推荐朋友还遮挡订单号和时间，公开晒单再加金额。自己选择关闭建议。仅自动勾选可定位项。建议不授予展示许可 |
| 切换模式 | `changeMode(context, mode)` 保留手动框、修正值和排序，重置可见范围。回到原图时已识别项先全部遮挡。请同步清空跨模式撤销历史，不要只覆盖 `mode` |
| 修正或还原 | `correctField(context, id, value)` 修正，省略第三个参数还原。两者均先隐藏字段。修正值用于卡片，不会改写原图像素或 OCR 坐标 |
| 重新授权 | 用 `visibilityOptions(kind, mode)` 列出选项，用户确认后调用 `setFieldVisibility(context, id, visibility)`。原图仅支持 `hidden` 和 `full`，不从字符数推算局部坐标 |
| 生成卡片数据 | `basicRules.resolve(context)` 仅输出明确授权的 `{ label, text, corrected }` 行。按 `cardOrder` 中的字段 ID 排序，其余授权行按识别顺序追加。D 不接收原图、坐标或未获准显示的原文 |

卡片可对姓名用 `masked_name`（`张**`）、手机号用 `last_four`（`*******0268`）、地址用 `city`（杭州市）、人民币金额用 `price_range`（¥500–1000，每 500 元一档，含下限、不含上限）、时间用 `date_only`（2026-12-08）。

编辑器和输出共用规则入口的 `checkCardText`、`reviewCardFields` 和 `rectsOverlap`。信息卡布局只显示逐行审核通过的文本。被手动框、无效格式或敏感内容冲突拦截的行不能为其他行提供授权。生成卡片数据时如有冲突，整次生成失败。

空卡片报 `EMPTY_CARD`。粒度不匹配或无法可靠格式化时报 `UNSUPPORTED_VISIBILITY` 或 `INVALID_FIELD_VALUE`。位置冲突、手动框与授权字段重叠、文字夹带受保护内容等情况报 `REVIEW_FIELD`，需要核对后重新预览。定位缺失时，仅在没有手动框且用户已修正并重新授权后，才允许用修正值生成卡片。

同一手机号即使使用不同分隔符，也会按每次出现的词框分别遮挡。多个号码挤在同一词框时需要手动核对。信息卡会检查其他行是否带出未授权的金额、日期或时刻，包括修正前的值。「仅留城市」按本地 [province-city-china](https://github.com/uiwjs/province-city-china) 省市表匹配地址开头，遇到姓名前缀、未收录的地名或省市不符时请先修正地址。

## 四个人分别改哪些代码

| 负责人 | 维护目录 | 建议的第一份 PR | 后续负责 |
| --- | --- | --- | --- |
| A · `Jdeciderz23` | [app](src/app/index.ts)、[host](src/host/index.ts) | 在解码前检查图像尺寸预算，为换图、移动端和错误恢复补充交互 | 整体视觉设计与公共样式、独立页、预览与确认按钮、模拟售后页、弹窗、附件栏和单独提交 |
| B · `kinosakuraxuan` | [editor](src/editor/index.ts) | `Editor.vue` 可增删、移动、缩放遮挡框。画布显示比例改变后，同一遮挡框对应的原图区域不变 | 触控、撤销重做、建议面板、字段编辑、卡片布局和模式切换 |
| C · `lzndXJ` | [ocr](src/ocr/index.ts)、[rules](src/rules/index.ts) | 新增本地识别适配器，输出带坐标的号码、地址等候选。使用虚构样例验证定位不可靠时提示复核、失败可继续手动编辑 | OCR、重复字段关联、敏感字段表达、来源修正与跨模式保护 |
| D · `zqjiejie` | [output](src/output/index.ts) | 增补透明背景、超宽图、边缘和重叠遮挡的真实图片回归测试，验证预览和导出文件一致 | 信息卡成图、实际文件校验、预览版本、下载函数及失败重试 |

**界面分工**由 A 统一页面布局和样式，B 设计编辑器交互并展示识别状态、建议和核对提示。C 只负责识别与规则的 TypeScript 逻辑及测试，向界面提供字段、坐标、建议和可输出内容，无需编写 Vue 组件或 CSS。

四人平级，各自维护本模块的实现和测试。可直接对照[手动编辑示例](tests/manual-flow.ts)，用[模拟数据](tests/fixtures.ts)替代尚未完成的模块。新增文件放在对应目录，外部只从模块的 `index.ts` 引用。修改共享数据时，在同一份 PR 中更新受影响的调用和测试，优先请使用该接口的成员审核。

## 目录与依赖

```text
project/
├─ src/
│  ├─ contracts/   共享数据类型，四人共同维护
│  ├─ app/         A  两个入口共用的会话和页面
│  ├─ host/        A  对外的 open 接口和模拟售后业务
│  ├─ editor/      B  编辑器视图、交互与历史
│  ├─ ocr/         C  从本地图片提取文字、字段和位置
│  ├─ rules/       C  把用途、字段与明确选择转换成允许输出的内容
│  └─ output/      D  文件生成、校验和交付
├─ tests/             公共接口示例和跨模块测试
├─ public/            本地静态资源
├─ AGENTS.md          AI 协作与提交前检查
├─ vite.config.ts     Vue 构建和本地开发配置
├─ package.json       依赖与检查命令
├─ package-lock.json  锁定依赖版本
└─ tsconfig.json      TypeScript 严格检查配置
```

[公共类型](src/contracts/index.ts) 只描述数据。[路由](src/main.ts) 装配独立页和售后页。两个页面通过 [app/ui](src/app/ui/index.ts) 复用选图、[Workspace](src/app/Workspace.vue) 和预览弹窗，[app](src/app/index.ts) 中的 `createSession` 接入 B、C、D。当前开发入口包括 [Editor.vue](src/editor/Editor.vue)、[本地识别](src/ocr/local.ts)、[示例识别](src/ocr/demo.ts)、[用途规则](src/rules/basic.ts) 和 [PNG 生成](src/output/png.ts)。`tests/fixtures.ts` 中的文件仅用于接口测试，与网页示例分离。

## 接口怎么接

| 交接 | 接口及约定 |
| --- | --- |
| 页面 → 会话 | 两个入口都调用 `readImage(file)` 得到 `SourceImage`，再调用 `createSession(image, purpose, services)`。一张图一个会话，换图前调用 `close()` |
| 会话 ↔ 编辑器 | A 将 `session.editorProps()` 交给 B。B 触发 `update:edits` 时提交新的完整 `Edits`，A 调用 `session.update(next)`。B 触发 `preview` 时由 A 请求生成。编辑、撤销和重做都用新快照。页面通过编辑器入口的 `editsEqual` 比较快照，切换用途但编辑内容不变时不会误报未保存 |
| 会话 ↔ 识别 | A 在后台启动 `session.recognize()`，C 实现 `recognize(image, signal)`。用户可立即画框。结果到达后刷新编辑器数据，失败时仍可手动编辑 |
| 规则 → 编辑器 | `suggest(context)` 提供可选建议。B 负责按钮和字段表单，按用途自动勾选或手动修改后更新 `choices` 或 `rejectedSuggestionIds`。只有 C 解释字段和用途规则 |
| 规则 → 输出 | `resolve(context)` 在原图模式返回追加的遮挡区域，由 A 与手动框合并。卡片模式只传允许显示的 `CardRow[]`，D 不接收整张原图或识别原文 |
| 输出 → 页面 | D 实现 `renderAndVerify(input)`。A 调用 `session.preview()`，展示返回的 `shown.file`。用户确认时调用 `session.confirm(shown)`，立即把结果交给 D 的 `download` 或返回给宿主，禁止二次编码 |

**坐标**统一按已解码原图的像素表示，左上角为原点。B 与 C 输出的矩形都要在图片范围内。若 800 像素宽的原图缩到 400 像素显示，距图左边缘 50 像素的位置对应原图的 `x = 100`。C 对定位不可靠的字段返回 `rect: null`，引导用户手动处理。

长地址整行可定位但文字置信度低时，字段会带上可选标记 `needsTextReview`。原图可以整行遮挡。信息卡展示全文前需核对或修正，确认无误时 `correctedValue` 可与原文相同。核对后仍需另行授权。

带星号的手机和姓名只使用可见字符。姓名文字不可靠但收件上下文和位置明确时，字段以空值和可选的 positionOnly（name 或 maskedName）记录区域，手动修正前无法用于信息卡。

**用途**取 `public_post`（公开晒单）、`recommend`（推荐朋友）、`customer_support`（联系客服）或 `custom`（自己选择）。保留决定仅在当前用途内有效。`rejectedSuggestionIds` 用字段 ID 记录整项保留，用包含出现位置和原图坐标的 `spot:` 标识记录逐处保留。切换用途时，原图重新计算自动勾选，信息卡撤销已有展示授权。手动遮挡和修正文本保留，旧预览失效，撤销和重做记录清空。

**预览**只接受当前会话最新一份文件。返回编辑时调用 `backToEdit()`。改动、重新生成、收到新的识别结果或关闭会话都会让旧预览失效。`createOutput` 会向 `renderAndVerify(input, signal?)` 传入取消信号，已有单参数实现仍可使用。遇到 `STALE_PREVIEW` 时丢弃旧结果，用户重新预览后再确认。生成失败时保留编辑内容。

## 模拟售后页

A 使用 `createJustEnough(run)` 为整页创建一个实例，`run` 负责打开编辑弹窗并等到用户结束。以下是调用方示例，`selectedFile` 是用户刚选中的图片，`attachments` 是本地附件列表。

```ts
const result = await justEnough.open({
  image: selectedFile,
  suggestedPurpose: 'customer_support',
})

if (result.status === 'confirmed') {
  attachments.push(result.file)
}
```

宿主只接收明确返回 `confirmed` 的非空副本，拒绝原图对象。取消和错误均无文件。第二次并发打开返回 `BUSY`，无效图片返回 `INVALID_IMAGE`，终止性处理失败、未知状态或未知错误码统一返回 `PROCESSING_FAILED`。取消与失败都保留已有附件。可恢复的错误在弹窗中重试。

## 首次联调与合并

第一次联调用虚构订单图，依次完成选图、手动画框、生成预览、确认下载。重新打开下载文件检查遮挡，再改动画框确认旧预览不可用。也可上传虚构订单检查识别和信息卡授权。个人测试图片仅放在已忽略的 `local-data/`，不记录识别正文，仓库测试仅用虚构样例。

每人使用一个 `dev/<GitHub 账号>` 长期分支，具体对应关系见 [AGENTS.md](AGENTS.md)。首次克隆后用 `git switch dev/你的GitHub账号` 切到自己的分支。开始新任务前，在自己的分支运行 `git fetch origin` 和 `git merge origin/main` 与主分支同步。

提交前运行 `npm test`、`npm run build` 并核对改动。推送个人分支，向 `main` 提 PR，说明本次完成的功能、复测步骤和限制。[主分支规则](https://github.com/lzndXJ/JustEnough/rules/29787215) 要求至少一名其他成员批准。补推代码后重新审核，建议使用 **Create a merge commit** 并保留个人分支。
