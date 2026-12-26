# JustEnough

网页版用于处理截图并下载 PNG 副本。Edge 扩展在网页选图上传时打开同一个编辑器，确认后将处理过的副本填回上传框。Android 端将同一套页面与离线 OCR 资源打包进安装包，支持从系统相册分享导入或应用内选图，确认后可将副本保存到相册或直接分享给接收应用。

网页版可以使用示例订单，或读取一张本地 JPEG/PNG 图片。可按分享用途自动勾选、画框、移动和调整大小，按住对比原图，最后预览并确认交付 PNG。图片在本机处理，无需后端、账号或密钥。

**范围说明**　示例订单是虚构数据，使用固定字段与坐标。三个入口均对外部图运行本地 OCR，根据当前用途自动勾选可定位字段。识别中或失败时仍可手动画框。原图模式支持整项遮挡、保留和手动画框。信息卡仅绘制获准展示的文字和照片选区，可预览并确认输出。文件校验无法发现未指定的敏感区域，请在确认前检查有无遗漏。

## 本地启动

使用 Node.js 24 和 npm。首次克隆后进入仓库根目录，执行以下命令。

```sh
npm ci
npm run dev
```

打开终端显示的本地地址，默认端口为 5173。开发服务只监听本机，端口被占用时以终端输出为准。

打开[截图处理页](http://127.0.0.1:5173/)，导入本地截图或选择「使用示例订单」。选择内置分享用途或创建自定义模板，调整遮挡并预览，确认后下载 PNG。未保存的编辑在重新选图或刷新时会触发提醒。

网页版支持选择、拖入或粘贴单张 JPEG / PNG 图片。解码前检查文件头，文件最多 15 MB，长边最多 12,000 像素，总像素最多 1,200 万。换图时，若有未保存的编辑，会在新图片读取成功后再确认替换。读取失败或取消时保留原编辑。

### 编辑与核对

- **三步引导与自定义模板**　打开独立页先进入选图界面（支持选择、拖入、粘贴或试用示例订单），选图后进入分享用途模板选择页（提供「公开晒单」「推荐朋友」「联系客服」「自己选择」四项内置模板），选定后再进入微调编辑。支持新建、编辑、删除自定义自动遮挡模板并由用户自由命名，勾选需要自动识别并遮挡的信息类型；自定义模板仅保存名称与字段类型配置，不写入任何图片或识别正文。
- **自动勾选**　识别完成或切换用途时，原图会按当前用途（含自定义模板）自动勾选可完整定位的字段。可随时取消或重新勾选。切换用途时替换自动勾选，保留手动勾选和画框；「自己选择」取消自动勾选。无法完整定位的字段不列入勾选列表。编辑区和预览会单独提醒字段名，请在原图逐处检查并手动框选。
- **画布**　选「框选」后拖动添加遮挡。工作台右侧「框选显示」默认选中「中空线框」（绿色实线框透出原文），也可随时切换为「遮挡」（编辑态实心深黑覆盖）；无论哪种显示模式，预览、下载和扩展回填的副本中都会遮成纯黑。鼠标悬停在右侧信息栏目（或手机端长按信息栏目）时，左侧对应遮挡位置显示黄色边框、右侧信息栏文字同步变色联动，且手机端长按松手不会误改勾选。点击遮挡框先选中，再拖动、调整边缘或用浮动工具取消。手机默认浏览，双指缩放，放大后可拖动平移。工具栏提供一键「自适应」按钮（`Ctrl+0` 复位，大图完整适配视口、小图上限 100%），缩放百分比菜单提供「自适应大小」「适应宽度」和「原始大小」，也支持 `Ctrl + 滚轮` 缩放。按住对比按钮临时查看原图。
- **局部识别建卡**　新增或调整手动遮挡框后，本地 OCR 会识别框内的文字。纯图片或低置信度噪点不会建卡。同一位置的重复文字只展示一个字段。框内金额即使缺少货币符号，也会与对应标价一起核对。整图或局部识别中有一方标记地址文字不可靠时，展示全文前需要先核对。
- **来源框与预览**　明确授权后，字段自身的来源框允许该字段按所选范围展示。其他重叠手动框仍会阻止展示。卡片全文被拦截时，该行立即隐藏，保留手选的展示上限和同一来源的修正文字。下次调整字段范围或修正文字时会清除这次提示。即使勾选其他字段或删掉冲突框，也需要单独重新授权该行。例如，地址中含有未授权的姓名时，之后勾选收件人只会展示姓名，不会带出门牌号。删除、移动遮挡框或重新识别整图后，会重新核对剩余来源。来源变化时，原图和信息卡都会撤回该字段过期的保留决定、全文许可和文字修正。撤销画框不会恢复已失效的授权。识别结果使旧预览失效时，界面会关闭旧预览并提示重新预览。
- **重复金额**　如果已为手动框内的金额选择区间，整图识别或重试确认同一位置的金额相同后，原图会遮住该金额的全部已知位置。卡片需要重新授权。其他位置碰巧相同的数字不会单独触发关联。
- **原图遮挡**　在「选择要遮挡的内容」里勾选字段，或点铅笔选择「遮挡」或「保留」。手机上的铅笔在「选择遮挡项」旁。若选项为灰色，表示至少一处位置不可靠，请用「框选」手动遮挡。清除无效选择时会保留已有手动框。
- **识别名称**　宽屏截图使用自动分栏识别。地址没有标签时，系统根据行政区、街道和门牌号查找收货地址，不保证覆盖签收消息里的取件地点。金额和时间通过可选的 `Field.labels` 传递已知名称，同类型同值的多个位置仍联动遮挡。原图面板显示数值和重复次数，信息卡只展示授权后的内容。
- **信息卡**　点击「信息卡」后，弹窗会显示通过安全检查的预计展示项数。确认进入后，系统按分享用途和手动限制生成卡片，无需另选同步开关。「公开晒单」展示商品和价格区间，「推荐朋友」展示商品和实际金额，「联系客服」再加订单编号和时间，「自己选择」从空卡开始。收件人、手机号、地址、手动隐藏项、手动画框内的字段、修正值及待核对的内容不会自动勾选。
- **只查看信息卡**　同一张图、用途和识别来源不变时，直接返回原图会保留原来的勾选、逐处保留和手动框的位置与大小。例如「推荐朋友」的商品和价格仍可见，「自己选择」只画一个框时，回来仍只有这个框。卡片未推荐或暂时无法展示的字段，不会因此被设为手动隐藏。
- **在卡片上修改**　主动隐藏字段或选择部分展示后，原图会遮住所有已知位置。例如选择「精细区间」后，两处 ¥649.00 都会遮住，再进卡片仍显示「约 600–700 元」。移动或缩小原图遮挡框后，新框可单独编辑，原位置若仍受保护会标为「信息卡自动遮挡」。卡片全文许可仅用于卡片。要公开原图中的完整内容，需在原图选择「保留」并检查手动框。
- **再次进入信息卡**　同一用途下保留有效的手选范围、排序、修正文字和通过安全检查的照片。原图的自动遮挡与卡片的用途推荐分别计算。在原图手动遮挡后，卡片不会自动展示这一项。可只在卡片内重新授权，之后若在原图再次选择遮挡，旧卡片许可随之撤回。改用途时按新用途重算两边的推荐，保留手动遮挡和卡片上限，清除原图的保留例外与卡片的全文许可。
- **展示范围**　手选的脱敏档位随撤销和重做一起变化。例如在「公开晒单」中保留自动推荐的宽泛价格区间，切到「推荐朋友」会显示实际金额。如果主动选择「精细区间」，两种用途都只显示精细区间。当前用途不推荐的字段暂停展示，切回兼容用途后仍受手选限制。只有在卡片中选择全文并通过检查后，才会解除该限制。若全文被拦截，在原图或卡片中切换用途都会保持该行隐藏并保留原有上限，排除冲突后需重新选择展示范围。在原图明确选择「保留」只对当前用途生效，不会清除卡片的手选上限。修正文字、来源变更后需要重新核对，换图不会带入旧选择。
- **商品照片**　示例订单进入信息卡时可随商品展示耳机照片。自己的截图需要点「添加照片」，拖动框选并确认。整图识别完成后才可生成含照片的副本。识别失败时请移除照片，继续使用文字卡片。选区不能与已定位字段或手动遮挡框重叠，请自行检查人脸、二维码和漏识别文字。照片独立于商品名，可点击照片移除或重新框选。切换用途会清除照片，导出至少需要一个文字字段。
- **调整信息卡**　点击预览中的字段可直接选择隐藏或展示档位，点「更多」核对文字。左右两侧都能拖动字段排序，触屏长按后拖动。右侧勾选框获得焦点时也可按 Alt + ↑ / ↓ 调序。照片固定在顶部。手动勾选默认展示全文。修改后预览自动更新，确认前请核对内容。存在撤销或重做记录时，返回原图需确认。取消切换会保留当前编辑和历史。确认切换会清空撤销与重做记录，旧预览和确认文件随即失效。
- **键盘**　Ctrl / ⌘ + Z 撤销，加 Shift 重做，也可用 Ctrl + Y。选框选工具后聚焦画布，按回车添加框。选中框时方向键移动，Shift + 方向键调整大小，Delete 或 Backspace 删除，Esc 取消选中。在文本框中保留原生输入行为。
- **预览**　默认等比显示整张图片。点「原始大小」可逐段查看，点「适应窗口」回到全图。预览会同时核对整项隐藏、逐处选择和手动框。点击带下划线的字段可返回编辑器核对。多位置字段会提示可见数量，默认目标已被遮住时不提供跳转。「自己选择」不提供模板建议，预览仍提醒检查已识别的个人信息和订单号。识别中、识别不可用或没有找到字段时仍可手动遮挡。外部图的提示仅供核对，不能保证识别完整。确认前不会下载或回填副本。

执行 `npm test` 检查 TypeScript 和 Vue 组件类型并运行测试。执行 `npm run build` 构建到 `dist/`，再用 `npm run preview` 预览构建结果。运行测试无需联网。安装依赖后，本地页面无需联网。

[PNG 输出回归测试](tests/output.test.mjs) 在 Chromium、Firefox 和 WebKit 上分别检查原图与信息卡的预览和实际下载。首次完整复测请联网执行一次 `npx playwright-core install chromium firefox webkit`。已有 Edge 或 Chrome 可用作 Chromium，也可通过 `CHROMIUM_PATH` 指定路径。缺少某个引擎时，`npm test` 会标明跳过对应组。单独运行 `node --test tests/output.test.mjs` 时无需手动启动开发服务。

[编辑交互测试](tests/editor-ui.test.mjs) 同样使用本地浏览器。[字段状态测试](tests/field-state.test.mjs) 用虚构的多位置字段检查权限、手动框、用途切换和重新识别。[编辑器回归](tests/editor-browser.test.mjs) 覆盖手柄位移、弹窗快捷键、无效选择、连续五次模式往返与跨模式授权隔离。编辑器复用 B 的[坐标](src/editor/masks.ts)、[历史](src/editor/history.ts)、[字段](src/editor/fields.ts)与[卡片](src/editor/card.ts)模块，每次变更只向会话提交一份 `Edits` 快照。

### 信息卡成图与文件校验

在示例上选择「信息卡」→「进入信息卡」→「自己选择」→「编辑手机号码」→「仅留后四位」。在同一列表设置展示范围和顺序，预览会自动更新。卡片应只列出 `*******0268`。选择其他展示项后可以调整顺序。空卡片需要先授权，遇到冲突可点「核对字段」修改或隐藏相应内容。确认后，网页版下载 `JustEnough-card.png`，扩展则将确认后的信息卡填回上传框。

- [卡片排版](src/output/card.ts) 按规则返回的行顺序绘制，逐项标注「人工修正」，并注明「信息整理，非正式凭证」。宽度为 960 像素，长内容自动换行，高度超过 12,000 像素时需减少展示内容。不会自动截断文字或改用原图。
- [PNG 校验](src/output/png.ts) 在 sRGB 画布绘制，先检查编码器生成的块及 CRC，再移除 Firefox 的 `deBG` 和 WebKit 的 `sBIT`、`iCCP`。macOS WebKit 附加的 `eXIf` 仅在符合固定的 68 字节布局、只含 sRGB 和匹配的画布尺寸时才会被识别并移除。其他 EXIF 一律拒绝。最终文件仅允许单帧 8 位 RGB/RGBA 和可选 sRGB 标记。校验文件签名、尺寸、块顺序、CRC 和结尾后，重新解码同一份文件，逐像素比对绘制结果并核对遮挡区为不透明纯黑。异常时保留编辑，可重新预览。
- [预览与下载](src/output/index.ts) 通过 Web Crypto 计算 `Preview.sha256`，需使用本机地址或 HTTPS。摘要只在内存中用于核对文件字节。即使摘要相同，也只有当前预览对象能确认一次。确认后直接下载或交还宿主，不再编码。浏览器只能报告是否发起下载，无法判断文件是否已保存。若启动失败，请检查下载设置后重新预览并确认。

执行 `node --test tests/output*.test.mjs` 可单独运行文件结构、过期请求、下载重试和网页输出测试。

### 本地识别自测

运行 `npm run dev` 后，打开[浏览器自测](http://127.0.0.1:5173/tests/ocr-browser.html)。程序绘制虚构订单，调用真实识别器，核对两处号码的遮挡像素、预览与确认文件的一致性、卡片仅保留后四位，以及修正号码后旧许可是否失效。该页仅用于开发。字体和图像质量会影响结果。

首次 `npm ci` 会从 PaddleOCR 官方下载 PP-OCRv6 small 检测和识别模型（共约 31 MB），核对 SHA-256 后通过临时文件原子写入已忽略的 `public/ocr-runtime/`。安装脚本会移除校验失败的缓存，下载失败时提示改用 Tesseract。如果安装时没有网络，或安装时禁用了脚本，请在构建前联网执行 `npm run prepare:models`。启动和构建时，`npm run prepare:ocr` 从锁定的依赖复制 Worker、ONNX Runtime Web 和 Tesseract.js 中英文识别资源。识别时仅加载同源资源，图片不上传。

整图识别按[运行环境](src/ocr/local.ts)选择本地引擎。

- **网页**　默认优先使用 [PaddleOCR](src/ocr/paddle.ts)。Android 手机、iPhone 和 iPad（含桌面模式）即使报告内存不超过 4 GiB，也先尝试 PaddleOCR。仅当桌面浏览器明确报告 `deviceMemory <= 4` 时直接使用 Tesseract.js。
- **Android 应用**　有同源原生端口时用 ONNX Runtime Android 在本机 CPU 执行 PaddleOCR，失败或无有效字段时按下文条件回退。没有原生端口的旧 WebView 保留包内 Web 引擎策略。
- **Edge 扩展**　受 Manifest V3 脚本限制，始终使用 Tesseract.js。

网页首次识别本地图片时会按需加载同源 Worker、模型和 WASM，移动网络下可能较慢。PaddleOCR 先用 HEAD 请求检查两个模型（限时 3 秒），探测失败、加载或初始化出错、识别失败或未提取出字段时，在剩余时间内回退到 Tesseract.js。成功提取字段后不会再启动整图备用引擎。两者共用 45 秒总时限，取消、总超时或图片尺寸不符时直接停止。

Web 引擎在一次任务中复用一个 Worker 逐片识别，长边超过 3000 像素时[重叠分片](src/ocr/tiles.ts)，按检测框中心去重并映射回原图。PaddleOCR 最多选两个低分文字区域放大、增强对比度后重试。识别期间可立即手动画框，局部识别独立使用 Tesseract.js。整图识别完成会保留手动遮挡。两种引擎都不可用时仍可手动遮挡、预览和交付 PNG。

本地开发与预览服务设置了跨源隔离响应头，支持的浏览器最多使用三个 WASM 线程。部署静态站点时，可为同源应用配置 `Cross-Origin-Opener-Policy: same-origin` 和 `Cross-Origin-Embedder-Policy: require-corp`。开启隔离后，Worker 命中缓存的 304 响应也要保留相同的隔离策略，避免 WebKit 再次识别时阻止加载。宿主不支持隔离时自动使用单线程，识别可能较慢。

可用 `node tests/ocr-compare.mjs` 对本地 `figures/` 中的图片逐张运行两个引擎，也可在命令末尾指定 `local-data/`。需要本机 Chromium、Chrome 或 Edge。脚本分别调用两种引擎，使用当前的提取规则，只输出序号、耗时、候选数量、可定位数量及类型。请勿提交个人图片。数量只能反映候选覆盖情况，判断内容是否正确、遮挡是否完整仍需对照原图。

- A 在创建会话时按宿主选择整图识别器，支持原生端口的 Android 传入 `createAndroidRecognizer`，其他外部图片传入 `recognizer: localRecognizer`，示例继续用 `sampleRecognizer`。识别过程中仍能画框，失败时保留手动编辑。外部图片的字段 ID 仅用于当前批次。重试成功后保留手动框，清空旧的字段选择、排序、建议拒绝记录及关联的撤销历史，避免按识别顺序继承旧授权。
- B 用 `suggestions` 展示建议。仅 `hide` 可自动勾选，`review` 需核对具体原因。原图用 `getFieldMasks(field)` 判断能否整项遮挡，返回 `null` 时引导手动画框。
- C 在 [local.ts](src/ocr/local.ts) 调度识别，[layout.ts](src/ocr/layout.ts) 配对同排标签和值，[fields.ts](src/ocr/fields.ts) 提取手机号、订单编号、收件人、地址、商品名称、人民币价格和日期。推测的商品名、无标签长编号等候选进入信息卡前需要核对。检测框同时包含多个字段时，共用实际框，可能会多遮同一行的内容。模糊图片、复杂排版或缺少标签可能导致误识别或漏识别。

### 字段编辑与信息卡

从 [rules/index.ts](src/rules/index.ts) 导入以下函数。B 将返回的完整 `Edits` 通过 `update:edits` 交给 A，A 调用 `session.update(next)` 使旧预览失效。每步都用最新的 `session.editorProps()` 作为 `context`。可参考[会话测试](tests/privacy.test.mjs)。

| 操作 | 接口与约定 |
| --- | --- |
| 原图用途建议 | `getPurposeAdvice(purpose, kind)` 返回 `hide`、`optional`、`keep` 或 `custom`。三种预设均建议遮挡收件人、手机和地址。推荐朋友还遮挡订单号和时间，公开晒单再加金额。自己选择关闭模板建议。用户手选的卡片上限仍生效。仅自动勾选可定位项。建议不授予展示许可 |
| 信息卡自动勾选 | `applyCardPurpose(context, manuallyHidden)` 仅在进入信息卡或切换用途时重建推荐项。`Edits.cardLimits` 在任务内按字段记录手选上限及其来源，约束卡片推荐和原图遮挡，不单独授予展示许可。整图识别完成时保留仍有效的手动选择，清空旧卡片的撤销历史，已有预览须重新核对生成 |
| 切换模式 | `changeMode(context, mode)` 只在当前会话内保存非活动模式的 `originalDraft` 或 `cardDraft`。原图恢复有效决定并补上新限制，卡片将同来源手选项与用途推荐联合检查。传入最新 `session.editorProps()` 以核对用途、识别就绪状态和照片范围。切换不重启整图 OCR，确认后清空跨模式历史 |
| 修正或还原 | `correctField(context, id, value)` 修正，省略第三个参数还原。两者均先隐藏字段。修正值用于卡片，不会改写原图像素或 OCR 坐标 |
| 重新授权 | 用 `visibilityOptions(kind, mode)` 列出选项，用户确认后调用 `setFieldVisibility(context, id, visibility)`。卡片全文未通过检查时，`FieldChoice.visibility` 立即转为 `hidden`。可选的 `blockedFull` 只记录本次冲突原因，不授予展示权限，也不随模式草稿恢复。原图仅支持 `hidden` 和 `full`，不从字符数推算局部坐标 |
| 生成卡片数据 | `basicRules.resolve(context)` 仅输出明确授权的 `{ label, text, corrected }` 行。按 `cardOrder` 中的字段 ID 排序，其余授权行按识别顺序追加。D 不接收原图、坐标或未获准显示的原文 |

在工具栏点「信息卡」，再点字段旁的铅笔修正识别内容或设置展示范围。文字修正只在信息卡中进行，不会改写原图。修正或还原后需重新选择展示范围。百分比表示展示详略，未授权的值不会进入卡片。

| 字段 | 33% | 66% | 100% |
| --- | --- | --- | --- |
| 地址 | 上海市 | 上海市嘉定区 | 详细地址 |
| 金额 | 约 0–10 元、约 500–1000 元 | 约 3–5 元、约 600–700 元 | ¥3.20、¥649.00 |
| 手机号、订单编号 | 后两位 | 后四位 | 完整号码 |
| 姓名 | 仅首字 | 首尾字（至少三字） | 完整姓名 |
| 时间 | 年月 | 年月日 | 原始精度 |

人民币区间含下限、不含上限，按金额量级调整。10 元以下的细档分界为 0、1、3、5、10 元。减免金额单独标注。区县只匹配所属城市的本地行政区划，匹配失败需修正或改选城市。商品名称等自由文本仅支持隐藏或全文。

编辑器和输出共用规则入口的 `checkCardText`、`reviewCardFields` 和 `rectsOverlap`。信息卡布局只显示逐行审核通过的文本。被手动框、无效格式或敏感内容冲突拦截的行不能为其他行提供授权。生成卡片数据时如有冲突，整次生成失败。

空卡片报 `EMPTY_CARD`。粒度不匹配或无法可靠格式化时报 `UNSUPPORTED_VISIBILITY` 或 `INVALID_FIELD_VALUE`。位置冲突、其他手动框与授权字段重叠、文字夹带受保护内容等情况报 `REVIEW_FIELD`，需要核对后重新预览。定位缺失时，仅在没有来源框以外的手动框且用户已修正并重新授权后，才允许用修正值生成卡片。

同一手机号可使用空格、连字符、点号或斜线分组，按每次出现的词框分别遮挡。带有电话标签和区号的固定电话也可以单独遮挡。多个号码挤在同一词框时需要手动核对。地址末尾的手机号和商品名旁的「单价（元）」会单独识别。共用一个词框时，原图遮挡整个词框，卡片按字段分别授权。

信息卡会检查其他行是否带出未授权的金额、日期或时刻，包括修正前的值。商品名里有明确标注的金额时，只有匹配的价格字段也获得有效的全文授权才能展示。商品和金额共用位置时，还会检查没有货币符号的同值数字。地址全文仍含电话时，请修正地址或改选「仅留城市」。这些检查也适用于手动修正的文本。切换用途会保留手动隐藏的选择，主动重新勾选后才恢复推荐。

「仅留城市」按本地 [province-city-china](https://github.com/uiwjs/province-city-china) 省市表匹配地址开头，遇到姓名前缀、未收录的地名或省市不符时请先修正地址。

## 四个人分别改哪些代码

| 负责人 | 维护目录 | 建议的第一份 PR | 后续负责 |
| --- | --- | --- | --- |
| A · `Jdeciderz23` | [app](src/app/index.ts)、[host](src/host/index.ts) | 在解码前检查图像尺寸预算，为换图、移动端和错误恢复补充交互 | 整体视觉设计与公共样式、选图页、预览与确认按钮和宿主接口 |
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
│  ├─ app/         A  选图页、共享会话和工作台
│  ├─ host/        A  扩展使用的 open 接口
│  ├─ editor/      B  编辑器视图、交互与历史
│  ├─ ocr/         C  从本地图片提取文字、字段和位置
│  ├─ rules/       C  把用途、字段与明确选择转换成允许输出的内容
│  └─ output/      D  文件生成、校验和交付
├─ tests/             公共接口示例和跨模块测试
├─ android/           Android 原生 WebView 工程、系统相册导入与保存/分享出口
├─ extension/         Edge 扩展、工具栏菜单和编辑弹窗
├─ scripts/           Edge 扩展打包与 Android 离线资源同步脚本
├─ public/            本地静态资源
├─ AGENTS.md          AI 协作与提交前检查
├─ vite.config.ts     Vue 构建和本地开发配置
├─ package.json       依赖与检查命令
├─ package-lock.json  锁定依赖版本
└─ tsconfig.json      TypeScript 严格检查配置
```

[公共类型](src/contracts/index.ts) 只描述数据。[网页入口](src/main.ts) 加载截图处理页。网页版、[Edge 扩展](extension/editor/ExtensionEditor.vue) 与 [Android 容器](android/app/src/main/java/com/justenough/gallery/MainActivity.kt) 复用 [Workspace](src/app/Workspace.vue) 和预览弹窗（Android 通过 [android.ts](src/app/android.ts) 接入分块桥接与 [AndroidActions.vue](src/app/ui/AndroidActions.vue) 双出口操作），[app](src/app/index.ts) 中的 `createSession` 接入 B、C、D。当前开发入口包括 [Editor.vue](src/editor/Editor.vue)、[本地识别](src/ocr/local.ts)、[示例识别](src/ocr/demo.ts)、[用途规则](src/rules/basic.ts) 和 [PNG 生成](src/output/png.ts)。`tests/fixtures.ts` 中的文件仅用于接口测试，与网页示例分离。

## 接口怎么接

| 交接 | 接口及约定 |
| --- | --- |
| 页面 → 会话 | 两个入口都调用 `readImage(file)` 得到 `SourceImage`，再调用 `createSession(image, purpose, services)`。一张图一个会话，换图前调用 `close()` |
| 会话 ↔ 编辑器 | A 将 `session.editorProps()` 交给 B。B 触发 `update:edits` 时提交新的完整 `Edits`，A 调用 `session.update(next)`。B 触发 `preview` 时由 A 请求生成。编辑、撤销和重做都用新快照。页面通过编辑器入口的 `editsEqual` 比较快照，切换用途但编辑内容不变时不会误报未保存 |
| 会话 ↔ 识别 | A 在后台启动 `session.recognize()`，C 实现 `recognize(image, signal)`。用户可立即画框。结果到达后刷新编辑器数据，失败时仍可手动编辑 |
| 规则 → 编辑器 | `suggest(context)` 提供可选建议。B 负责按钮和字段表单，按用途自动勾选或手动修改后更新 `choices` 或 `rejectedSuggestionIds`。系统自动勾选标为 `FieldChoice.automatic`，用户主动改选会去掉此标记。只有 C 解释字段和用途规则 |
| 规则 → 输出 | `resolve(context)` 在原图模式返回追加的遮挡区域，由 A 与手动框合并。卡片模式只传允许显示的 `CardRow[]`，D 不接收整张原图或识别原文 |
| 输出 → 页面 | D 实现 `renderAndVerify(input)`。A 调用 `session.preview()`，展示返回的 `shown.file`。用户确认时调用 `session.confirm(shown)`，立即把结果交给 D 的 `download` 或返回给宿主，禁止二次编码 |

**坐标**统一按已解码原图的像素表示，左上角为原点。B 与 C 输出的矩形都要在图片范围内。若 800 像素宽的原图缩到 400 像素显示，距图左边缘 50 像素的位置对应原图的 `x = 100`。C 对定位不可靠的字段返回 `rect: null`，引导用户手动处理。

长地址整行可定位但文字置信度低时，字段会带上可选标记 `needsTextReview`。原图可以整行遮挡。信息卡展示区县或全文前需核对或修正，确认无误时 `correctedValue` 可与原文相同。核对后仍需另行授权。

带星号的手机和姓名只使用可见字符。姓名文字不可靠但收件上下文和位置明确时，字段以空值和可选的 positionOnly（name 或 maskedName）记录区域，手动修正前无法用于信息卡。

**用途**取 `public_post`（公开晒单）、`recommend`（推荐朋友）、`customer_support`（联系客服）或 `custom`（自己选择）。保留决定仅在当前用途内有效。`rejectedSuggestionIds` 用字段 ID 记录整项保留，用包含出现位置和原图坐标的 `spot:` 标识记录逐处保留。切换用途时，原图重新计算自动勾选，信息卡撤销已有展示授权并按新用途重新勾选。卡片改为全文只解除卡片上限，`originalMaskIds` 保留当前用途仍需补遮的原图位置。手动遮挡和修正文本保留，旧预览失效，撤销和重做记录清空。

**预览**只接受当前会话最新一份文件。返回编辑时调用 `backToEdit()`。改动、重新生成、收到新的识别结果或关闭会话都会让旧预览失效。`createOutput` 会向 `renderAndVerify(input, signal?)` 传入取消信号，已有单参数实现仍可使用。遇到 `STALE_PREVIEW` 时丢弃旧结果，用户重新预览后再确认。生成失败时保留编辑内容。

## 在购物网站使用 Edge 扩展

1. 运行 `npm run build:extension`，在 Edge 的 `edge://extensions/` 页面打开开发人员模式，选择「加载解压缩的扩展」并选中 `dist-extension/`。更新后重新构建并在扩展管理页重新加载。
2. 打开购物网站的图片上传页面，点击工具栏的 JustEnough，确认当前站点显示「保护中」。默认启用淘宝、天猫、京东及其子域，其他站点可点击「保护此站点」。扩展可独立运行，无需启动本地服务器。
3. 点击「下载示例订单」，在网站上传框中选择这张图片。检查遮挡结果，点「确认并填入网页」将 PNG 副本填回上传框。网站可能立即上传收到的文件，请使用虚构图片。多图逐张处理，取消或失败时清空本次选择。
4. 本机回环地址（如 `127.0.0.1`、`localhost` 和 `[::1]`）始终跳过拦截。自动化测试用 `node --test tests/extension.test.mjs` 在浏览器内模拟上传框，无需访问真实购物网站。

当前 PaddleOCR 依赖的 OpenCV 绑定需要动态生成代码。为保留 Manifest V3 的脚本限制，扩展只打包本地 Tesseract 及中英文语言包，整图和局部识别均使用该引擎。网页版在部分设备上优先使用 PaddleOCR，识别结果可能与扩展不同。确认回填前请逐项核对。

[扩展编辑器](extension/editor/ExtensionEditor.vue) 通过 [createJustEnough](src/host/index.ts) 管理一次编辑。宿主只接收状态为 `confirmed` 的非空副本，拒绝原图对象。取消和错误均无文件。并发打开返回 `BUSY`，无效图片返回 `INVALID_IMAGE`，其他终止性错误返回 `PROCESSING_FAILED`。

## 在 Android 系统相册使用本地遮挡

1. 在仓库根目录执行 `npm run prepare:android`，依次校验/准备 PaddleOCR 模型、构建 `dist/` 并运行 [prepare-android.mjs](scripts/prepare-android.mjs)，将页面及两套离线 OCR 资源同步至 `android/app/build/generated/justEnough/web/`（`.traineddata.gz` 映射为不压缩 `.bin`，防止 APK 打包工具自动解压）。 [native-models.mjs](scripts/native-models.mjs) 用锁定的 `js-yaml` 校验模型配置、生成 `ocr-index.properties` 和 `ocr-dict.txt`。
2. 在已配置 JDK 17 与 Android SDK（`compileSdk 35`、`minSdk 29`）的环境中运行 `npm run build:android`。该命令使用项目自带的 Gradle Wrapper，无需全局安装 Gradle。也可以用 Android Studio 打开 `android/` 执行 `:app:assembleDebug`。`preBuild` 会自动调用 `prepare:android`。装好后无需连接电脑或开启本地服务器，可全程断网使用。 首次构建需从 Maven Central 获取 ONNX Runtime Android `1.24.3`、OpenCV `4.12.0` 等依赖。通用调试包输出到 `android/app/build/outputs/apk/debug/app-debug.apk`。仅打包 ARM64 真机时，可在 macOS/Linux 运行 `ORG_GRADLE_PROJECT_justEnoughAbi=arm64-v8a npm run build:android`，路径相同。
3. **发给朋友（二次系统分享）**：在手机系统相册打开截图点「分享」，选择「JustEnough · 本地遮挡」（`ACTION_SEND`，支持单张 JPEG 或 PNG，沿用 15 MB、长边 12,000 像素、总计 1,200 万像素预算；也可直接打开应用点「从相册选择图片」调起系统 `PickVisualMedia` 选图器）。选择分享用途、核对遮挡并预览后，点「确认并分享」。原生只读 [CopyProvider](android/app/src/main/java/com/justenough/gallery/CopyProvider.kt) 在内存中向接收应用授予该确认副本的临时读取权限并拉起系统分享菜单（自动排除 JustEnough 自身），不传递原图地址，也不自动向相册写入文件。
4. **发给客服（保存副本后选图）**：若系统分享菜单没有目标客服会话，可在预览核对后点「保存副本」。[Gallery.kt](android/app/src/main/java/com/justenough/gallery/Gallery.kt) 通过 `MediaStore`（`IS_PENDING = 1`）写入系统相册 `Pictures/JustEnough/`，随后重新打开输入流逐字节回读并核对文件长度与 `Preview.sha256` 一致后才发布为可见图片；中途取消或校验失败会立即删除未发布记录，不产生半张图片、不覆盖原图。

[MainActivity.kt](android/app/src/main/java/com/justenough/gallery/MainActivity.kt) 使用 `WebViewAssetLoader` 将内置页面与离线资源统一映射到 `https://appassets.androidplatform.net`，关闭明文流量、本地文件与外部 `content://` 直接加载，仅向该顶层来源开放 `JustEnoughAndroid` 交付端口和 `JustEnoughOcr` 识别端口。[GalleryBridge.kt](android/app/src/main/java/com/justenough/gallery/GalleryBridge.kt) 与 [android.ts](src/app/android.ts) 采用带任务编号和偏移回执的 256 KiB 二进制分块协议（[PngTransfer.java](android/app/src/main/java/com/justenough/gallery/PngTransfer.java) 复用原始分块帧校验 PNG 签名与 SHA-256），避免整张长图 Base64 膨胀；换图、返回取消或拒绝替换时丢弃旧任务并保留已有编辑。

无需真机即可执行 `node --test tests/android-bridge.test.mjs tests/android-browser.test.mjs tests/native-ocr*.test.mjs` 验证双向分块协议、Java `PngTransfer` 摘要与随机读取回读，以及手机视口下离线资源的真实导入、重复金额联动遮挡、保存与二次分享流程。

### Android 原生 OCR

- [前端入口](src/app/androidOcr.ts) 在图片通过校验、进入用途选择页时请求预热。预热不发送图片。进入编辑时通过独立的 WebMessage 端口发送同一个 File 的分块，每次收到偏移回执再发下一块。旧版端口不支持 ArrayBuffer 时逐块编码。禁止传文件路径或 URI。原生层返回任务编号、方向校正后的尺寸、文本、置信度、原图矩形及核对标记。前端校验后复用 `layoutLines`、`extractFields` 和既有规则。切模式或换用途不重复识别。
- [原生调度](android/app/src/main/java/com/justenough/gallery/NativeOcrBridge.kt) 只开一个后台队列。初始化时低内存设备或最多两核用 1 线程，中度以上热状态或不足六核用 2 线程，其余用 3 线程。OpenCV 和模型间并行度均为 1。预热与识别共用一对会话，空闲 60 秒、退后台、内存压力或销毁时释放。短暂打开系统选图器时取消任务，只保留会话最多 30 秒。每张图单独持有输入、取消标志和缓冲区。主动停止时中断推理，旧回调不能写入新任务。
- [推理核心](android/app/src/main/java/com/justenough/gallery/ocr/Paddle.java) 直接映射 APK 中原有的未压缩 tar 内 ONNX 区段，加载前校验模型和字典摘要。Android ImageDecoder 处理方向，OpenCV 完成 DB 轮廓提取和透视裁剪。检测输入为 BGR、NCHW 浮点，长边上限 1024。识别高度 48，按裁剪宽高比分组，通常两个一批，长行单独处理。CTC 使用 18,708 项原字典、空格和空白类。长图沿用网页分片、重叠与中心归属规则。保留低分重试和核对标记。随包附带[组件许可说明](android/app/src/main/assets/NATIVE-OCR-NOTICES.txt)。
- 原生有有效字段就结束。仅原生不可用、失败或没有有效字段时在剩余 45 秒预算内尝试一次整图 Tesseract.js。取消、超时、尺寸或坐标异常直接停止并提示人工核对。缺少安全端口时才沿用 WebView PaddleOCR 与 Tesseract.js 的原策略。手动画框仍可独立使用局部 OCR。重新识别成功会保留手动框及之前已遮住的位置，旧字段授权和预览失效。
- 先运行 `npm ci` 和 `npm run prepare:android`，再按[虚构订单对照步骤与记录](tests/android/README.md)测试宿主机速度、字段和 PNG 像素。在 `android/` 执行 `./gradlew :app:testDebugUnitTest :app:assembleDebugAndroidTest`。连接授权测试机后运行 `./gradlew :app:connectedDebugAndroidTest` 验证 APK 模型加载、EXIF、坐标、取消和复用。断网分别用选图器及系统分享导入，复测连续选图、取消、模式切换、保存和分享。
- 调试包的 `adb logcat -s JustEnoughOCR` 可查看预热加载和会话耗时。在调试 WebView 的控制台打开详细日志，筛选 `JustEnough OCR` 查看各阶段毫秒数、尺寸、框数、分片、线程、复用和回退。通信耗时是扣除读文件与原生处理后的估计值，包含排队。仅记录数值、布尔值和引擎名。用 `adb shell dumpsys meminfo com.justenough.gallery` 比较冷启动、连续任务峰值及空闲后内存，同时记录机型、系统、WebView、热状态及每组中位数和最慢值。宿主机结果不能代替真机验收。

## 首次联调与合并

第一次联调用虚构订单图，依次完成选图、手动画框、生成预览、确认下载。重新打开下载文件检查遮挡，再改动画框确认旧预览不可用。也可上传虚构订单检查识别和信息卡授权。个人测试图片仅放在已忽略的 `local-data/`，不记录识别正文，仓库测试仅用虚构样例。

每人使用一个 `dev/<GitHub 账号>` 长期分支，具体对应关系见 [AGENTS.md](AGENTS.md)。首次克隆后用 `git switch dev/你的GitHub账号` 切到自己的分支。开始新任务前，在自己的分支运行 `git fetch origin` 和 `git merge origin/main` 与主分支同步。

提交前运行 `npm test`、`npm run build` 并核对改动。推送个人分支，向 `main` 提 PR，说明本次完成的功能、复测步骤和限制。[主分支规则](https://github.com/lzndXJ/JustEnough/rules/29787215) 要求至少一名其他成员批准。补推代码后重新审核，建议使用 **Create a merge commit** 并保留个人分支。
