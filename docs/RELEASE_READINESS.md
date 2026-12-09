# Alizarin 写作体验与本地发布验收

2026-12-09，macOS 26.6 arm64，WKWebView，隔离工作区 `alizarin-release-experience`，起点 `main@5845d5e`。原仓库的 `.vscode/settings.json` 保留本地修改。

## 实现范围

- 把立即起笔、文章优先和低干扰当作本次产品假设。沿用已批准的 R8 界面、窗口路由、文件冲突策略和四种主题。中文空白提示来自已批准的设计稿，予以保留。
- Markdown 图像按协调方批准的契约处理。Rust 根据调用窗口的当前 FileSession 限定读取目录，逐段从目录句柄打开，拒绝路径穿越、符号链接、Windows 重解析点和超限或不匹配的栅格。返回结果还需匹配原会话及路径。编辑器预览绑定当前节点引用，切换文档和活动文件移动后重新解析。原始引用留在 Markdown 中。
- HTML 和 Print/PDF 共用生产 Markdown 渲染与中性样式。有效本地图、内嵌栅格随输出保留，失效图和远程图以替代文本呈现。macOS 打印增加单项 Tauri 权限，并处理打印请求 Promise 失败。输出错误通过可读状态提示呈现。
- 同目录原子保存改用短临时名。保留独占创建、同步、权限、替换以及已有冲突判定。
- Find/Replace 为两个输入补充可访问名称，IME 组合输入优先处理 Enter 和 Escape，关闭后沿用编辑器焦点。侧栏展开和收起遵循减少动态效果偏好。

## 功能验收矩阵

| 功能 | macOS 证据与待验项 |
| --- | --- |
| 首次写入和持久化 | 原生启动后未点击编辑区，首键进入正文。隔离 WDIO 流程另验证首次写入最终完整落盘。 |
| 常见 Markdown 结构 | WKWebView 样稿包含标题、粗斜体、引文、表格和任务列表。编辑器 E2E 和 45 项初轮定向用例补充粘贴、选区、表格及往返证据。 |
| 本地相对图片和失效图 | 现象由 `tauri://localhost/figure.png`、宽度 0 变为已解码的 256 像素图。切换到缺图文档时，AX 正文显示替代文本。Rust 测试覆盖调用方、会话、同目录和子目录、编码空格、缺失、越界、符号链接及大小。 |
| Source / WYSIWYG 和查找替换 | 同一份样稿完成 Source 往返，磁盘 Markdown 保留原始相对引用。720×480 展开侧栏时，查找替换面板留在编辑器区域，Escape 返回编辑器焦点。Vitest 覆盖实际替换事务和组合键事件。 |
| Undo / Redo、粘贴、选区和 IME | `editor.spec.ts` 共 12 项通过。原生输入法完整中文选词、提交和撤销仍待实机输入验收，合成键与合成 IME 事件仅作为自动化证据。 |
| 命名、保存、另存 | 原生键入后保存 243 字节文件名，检查磁盘内容且无残留临时文件。原生 Save As 的副本和源稿字节比对一致。 |
| 外部冲突和恢复 | WDIO 使用真实文件验证外部修改保留、保存冲突以及再次呈现。真实冲突后终止独立测试进程，重启从 Recover Changes 打开未保存稿，磁盘上的外部版本仍完整保留。独立的恢复报错 E2E 验证 fail-closed 只读路径。 |
| 新开、关闭、Quit | 新文档、主窗口关闭重建及回到 Workspace 由共享 E2E 覆盖。原生 Quit 菜单实际结束测试应用。 |
| 多窗口与已打开文件聚焦 | WDIO 覆盖多窗口、已打开文件所有权和焦点路径。原生 Recent 选中外部稿件后进入该稿的文件窗口。 |
| OS 文件关联与单实例 | 包的 Info.plist 包含 `.md` 和 `.markdown`。通过 LaunchServices 指定测试包打开这两类文件，观察到实际稿件。重复打开同一稿件维持原测试进程。默认关联及强制第二实例竞争仍待验。 |
| Files 导航和管理 | 原生 Files 新建 Markdown 和子文件夹，活动文档重命名保持标题与焦点连续，回收站操作处理了临时稿，Finder Reveal 选中测试文件。移动与防覆盖由 Rust 和组件测试覆盖。系统级真实拖拽和侧栏拖动未在用户桌面执行。 |
| Recent、主题、字号、字数和 Workspace | 原生 Recent 已打开历史稿件。共享 WKWebView E2E 覆盖双窗口主题、字号、字数投影。原生 Workspace Change 打开目录面板，Cancel 返回设置。下一次启动切换 Workspace 由 Rust 用例验证。 |
| HTML、Print 和 PDF | 两个原生 File 菜单入口均出现系统打印面板。通过系统 PDF 保存，实际文件解析出正文、表格和图片。通过原生 HTML Save 在另一个目录创建独立文件，解码后的嵌入图字节与本地原图一致。无打印设备，未发送实体打印任务。 |
| 视口与布局 | WKWebView 在 1260×824、1000×700、720×480 截图并测量。共享响应式 E2E 通过。窗口几何恢复由 Rust 回归覆盖。 |

## 命令与结果

| 命令 | 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile` | 无 `node_modules` 安装成功。Node 24.22.1，pnpm 10.34.5。依赖构建脚本警告保留。原始锁文件在独立目录用 pnpm 12.16.1 复现 `ERR_PNPM_IGNORED_BUILDS`。 |
| `pnpm typecheck` | 两个 TypeScript 配置通过。 |
| `pnpm test` | 39 文件，697 项通过。 |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | 399 项 Rust 单元测试、7 项文件保真、4 项窗口几何，共 410 项通过。 |
| `cargo +1.88.0 check --locked --manifest-path src-tauri/Cargo.toml` | arm64 macOS 通过。macOS 和 Windows 锁定依赖元数据均指向 Rust 1.88。 |
| `pnpm build` 和 `pnpm tauri build --ci --bundles app` | Vite 和原生 arm64 生产包成功。Vite 保留约 1.68 MB 的入口 chunk 警告。 |
| WDIO embedded driver，隔离 bundle id 和临时 Workspace | 最终共享 12 个 spec 全部通过，共 42 项。首次运行的设置目录选择器受终端 System Events 权限阻挡，后来通过应用定向 AX 验证打开与取消。三份 macOS 专用 spec 保留在默认 macOS 配置中。 |
| `cargo check --locked --target x86_64-pc-windows-msvc` | 下载目标并推进到 Tauri 资源编译。宿主缺少 `llvm-rc`，完整 Windows 交叉检查未完成。单独的临时编译项目检查了实际图像模块的 Windows 分支，Windows 真实 WebView2 和安装包仍待验。 |
| `pnpm audit --prod --json` | 11 条降到 3 条。已移除 prosemirror-view 和 DOMPurify 告警，锁定为 1.42.3 和 3.5.1。剩余 KaTeX、source-map-js 和 Vue server renderer 仍在生产依赖审计树中。本地 Vite sourcemap 没有发现它们的源文件进入 renderer bundle。 |

## 测试和文件清理

- 用共享片段渲染和样式替代分别初始化、序列化输出的重复实现。保留 HTML 内容断言、Print/PDF 原生菜单映射和真实面板证据。
- 删除独立打印片段的重复断言。等价的内容检查移到调用真实打印入口前的 surface 检查，另覆盖原生 Promise 拒绝和失败后清理。
- 删除 Find/Replace 没有消费者的 `onOpenReplace` 参数。保留快捷键、模式转换、替换和恢复焦点测试。输入断言改为验证用户和辅助技术使用的名称。
- 命令用例隔离各自的计时器。并行运行时曾观察到先前用例的自动保存写入后续用例的 mock，显式 Save 断言仍要求原有次数。自动保存继续由专用时钟用例覆盖。
- 将 macOS System Events 的 Workspace 选择器从共享 Settings spec 移出，限定到独立测试进程，撤销全局按键 fallback。保留系统拖拽、窗口生命周期、冲突、恢复及过期拖拽保护。
- 保留旧原型、阶段文档和独立的设计资料。它们仍被设计索引引用，或用于回查已批准交互与阶段边界。

## 证据和发布待办

本地证据在 [test-results/release-experience](../test-results/release-experience/)。其中包括前后三种视口截图、[窄窗口查找替换](../test-results/release-experience/after-find-replace-720x480.png)、[独立 HTML](../test-results/release-experience/field-note.html)、[系统导出 PDF](../test-results/release-experience/field-note-native.pdf) 和命令日志。新用户可从 [README](../README.md) 打开设计预览或运行本地应用。

生产 `Alizarin.app` 使用 Xcode 工具链的 linker ad hoc 签名。没有 Team ID、Developer ID 或公证票据，严格 `codesign --verify` 与 Gatekeeper 分发评估没有通过。Windows 11 实机、Windows 安装包签名、macOS 签名公证和真实系统级输入仍属发布待办。仓库许可继续由所有者处理。

## 界面、品牌和语言复验

2026-12-09，沿用隔离工作区，从 `03e2ed8` 继续。协调方批准了原生窗口与控件对齐、外部品牌标记、低干扰动效，以及「跟随系统 / 简体中文 / English」设置。标题栏、侧栏和正文延续 Alizarin 主题。界面布局采用 4 px 间距基准，复验普通按钮至少 24×24 CSS px 的点击区域和例外间距。参考 [Apple Layout](https://developer.apple.com/design/human-interface-guidelines/layout)、[Fluent 2 Layout](https://fluent2.microsoft.design/layout)、[Material Spacing](https://m2.material.io/design/layout/spacing-methods.html) 与 [WCAG 2.2 Target Size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum)。

- Settings 共用 shadcn/Base UI Dialog 和 Switch。原生 Tab、Shift+Tab、Esc 和菜单触发器焦点恢复均经测试。嵌入式 WebDriver 的合成 Tab 不触发 WebKit 默认遍历，因此桌面回归检查初始焦点、背景控件隔离、Esc 和关闭后的焦点，原生遍历另外实测。生命周期对话框继续由控制器处理后续焦点和原生面板。
- 菜单借助 Base UI 的可用区域限制高度和宽度。文件和文件夹在同一深度使用共同的文字起点、图标区和点击行高。查找替换输入与按钮等高，对话框长错误标题可换行。共享弹层用短透明度过渡，并通过 `prefers-reduced-motion` 响应系统偏好。
- 侧栏开合一次改变布局。当前 WKWebView 不支持 CSS 滚动锚定，窄窗口长文关闭侧栏时首个可见段落索引曾从 35 跳到 42。修正后开合前后均为 35。补偿只读编辑器公开视图坐标，且只应用于发起调整时的编辑器和文档。原生文件窗口中，点击侧栏按钮后编辑器仍有焦点。
- Rust 持久化语言选项，按次序发布偏好事件，并在主线程以最新偏好刷新原生菜单。老偏好缺字段时采用跟随系统。macOS 读取首选语言，Windows 使用首选 UI 语言。中文首选项采用简体，其他首选项回退英语。更改系统首选项将在下次启动读取。[Apple NSLocale](https://developer.apple.com/documentation/foundation/nslocale/preferredlanguages?language=objc) · [Microsoft Win32](https://learn.microsoft.com/en-us/windows/win32/api/winnls/nf-winnls-getuserpreferreduilanguages)
- 文案切换沿用同一编辑器实例、文件会话和偏好投影。共享桌面 E2E 在两窗口验证语言立即变化，检查正在编辑的原文、选区、滚动坐标和已输入查找词。中文重启后仍作用于原生菜单和空白页。在文件窗口通过真实语言下拉框选择「跟随系统」后，当前 macOS 环境回到英文。
- 新图标复用 [Alizarin Brand v1](../designs/alizarin/brand/Alizarin%20Brand%20v1.html) 的八瓣标记。源为 [build/icon.svg](../build/icon.svg)。用 `pnpm tauri icon build/icon.svg -o <临时目录>` 复生成，取 512 px PNG、ICNS 和 ICO 三项作为打包资源。ICO 中每张 PNG 的尺寸和像素头均已核对，包括 16、24、32、48、64、256 px。macOS 的 Info.plist 指向 `icon.icns`，Resources 内文件与源 ICNS 的 SHA-256 一致。

| 检查 | 证据与限制 |
| --- | --- |
| 中英文视口 | 720×480、1000×700、1260×824 的真实 WKWebView 截图均保存。前后使用同一份长标题双语样稿。覆盖侧栏展开、菜单组件点击命中、设置窗口、查找替换边界、段落换行和标题截断。额外以四个边角坐标触发文件树菜单，检查位置与点击命中。 |
| 原生窗口与对话框 | macOS 隔离应用的主窗口实测 Open、Save As、Print 均以 sheet 出现。取消回到原窗口，编辑身份保留。独立文件窗口的 Save As 显示当前文件名，取消后编辑区再次获得焦点。中文应用面板标题与英文系统按钮同时可见。实际缩放采用系统窗口控件。取证工具录屏时以紫色分享标记替代红黄绿，截图无法直接测量三个原生按钮中心。重复缩放后 ScreenCaptureKit 无法继续为隔离进程取证。拖动窗口与完整 IME 选词提交仍待系统级复验。 |
| 生命周期和编辑器 | 共享 macOS E2E 覆盖恢复、冲突、窗口、Undo/Redo、选区、源码往返和表格。系统级 Workspace 选择器、侧栏宽度拖动和文件拖拽仍作为独立 macOS 用例保留。桌面隔离运行排除全局鼠标和键盘输入，用应用定向操作证实选择器和 sheet 路径。 |
| Windows | 新的 Windows 原生语言模块可用 `x86_64-pc-windows-msvc` 交叉检查。应用整体检查到 Tauri 编译资源步骤需要宿主 `llvm-rc`。Windows 11 实机、图标在 Explorer 中的显示、WebView2、安装包和签名仍待验。 |
| 发布 | 本地 arm64 生产包使用 linker ad hoc 签名。没有 Team ID 或公证票据。严格签名校验和 Gatekeeper 分发评估仍未通过。导出只复验本轮涉及的文案及原生入口。 |

对比证据见 [本地截图与日志](../test-results/chrome-bilingual/)。可直接打开 [改前标题栏](../test-results/chrome-bilingual/before-native-titlebar.png)、[改前窄窗口](../test-results/chrome-bilingual/before-en-720x480.png)、[改后窄窗口](../test-results/chrome-bilingual/after-en-720x480.png)、[中文设置](../test-results/chrome-bilingual/after-zh-CN-720x480-settings.png)、[中文查找替换](../test-results/chrome-bilingual/after-zh-CN-720x480-find.png)、[32 px 图标](../test-results/chrome-bilingual/icon-32.png)。当时的 macOS 生产包位于本地 `src-tauri/target/release/bundle/macos/Alizarin.app`。临时取证脚本随日志保留。本段所列的本地证据和包产物均由 Git 忽略。

本轮验证保留原生保护、冲突和恢复测试。Settings 删除自管的 Tab/Shift+Tab 遍历与重复开关渲染，原生遍历和 Base UI 焦点行为已核对。移除只绑定旧菜单宽度、旧标题栏内边距的桌面断言，保留菜单样式、边界、点击区域及标题栏相对对齐检查。未删除历史设计、阶段文档或平台专用用例。

| 本轮命令 | 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile`、`pnpm typecheck` | 使用 pnpm 10.34.5 验证锁文件和两个 TypeScript 配置。安装保留原有依赖脚本提示。 |
| `pnpm test` | 39 文件，697 项通过。 |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | 400 项 Rust 单元测试、7 项文件保真和 4 项窗口几何，共 411 项通过。 |
| `cargo +1.88.0 check --locked --manifest-path src-tauri/Cargo.toml` | arm64 macOS 通过。 |
| 隔离包 `pnpm tauri build --debug --bundles app --features e2e`、嵌入式 WDIO | 12 个共享 spec、43 项通过。另有改前和改后两次视口取证，使用实际 WKWebView 和临时稿件。 |
| `pnpm tauri build --ci --bundles app` | Vite 与 arm64 应用构建成功。仍有约 1.69 MB 的入口 chunk 提示。最终包资源哈希已核对。 |

构建参数、截图脚本、应用观察和检验结果见 [本轮日志](../test-results/chrome-bilingual/logs/)。

### 桌面图标微调

桌面图标改用 `#FFFDFB` 暖白圆角底，保留透明外缘和 `#E32636` 八瓣花形。花形绕中心等比放大 7%。从最终包的 ICNS 提取并测量，红花在 32 px 帧中由 22 px 增至 24 px，在 64 px 帧中由 46 px 增至 50 px。同一矢量源再生成 PNG、ICNS 和包含六种尺寸的 ICO。

macOS arm64 生产包已重建。Info.plist 指向 `icon.icns`，包内资源与生成文件逐字节一致。对照图使用最终 ICNS 的原始尺寸帧，在亮底和暗底上与 TextEdit、Notes 及 macOS 图标服务从新包读取的图标并排观察。实时 Dock 取证超时，Windows 实机显示仍待验。[图标对照](../test-results/desktop-icon/before-after.png) · [像素和包资源记录](../test-results/desktop-icon/logs/) · [Apple App Icons](https://developer.apple.com/design/human-interface-guidelines/app-icons/)
