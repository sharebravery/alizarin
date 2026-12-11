# 快速新建、目录搜索和本地插图

- Files 中 Workspace 标题右侧的「＋」、File → New 和 Cmd/Ctrl+N 共用现有新建命令。外部目录工具行把该按钮标为 Workspace / 工作区。浏览大纲或收起侧栏时可用菜单和快捷键。主窗口先保护正在编辑的稿件。文件窗口把新建请求交给 Workspace，首次实际编辑时保存到默认工作区。文件夹和根目录右键新建写入选中的目录。
- 侧栏分隔线的透明命中区域为 16 CSS px。拖动预览按帧更新，松手时记录最终宽度。聚焦分隔线后可用左右方向键调整，或用 Home 和 End 到达当前窗口的两端。
- 快速打开（Cmd/Ctrl+Shift+O）按文件名和相对路径查找。空查询按最近打开顺序显示当前目录内仍可用的文档。搜索目录正文（Cmd/Ctrl+Shift+F）按原文搜索，显示相对父目录、摘要和行列。↑、↓、Enter 和 Esc 由共享弹层处理。Cmd/Ctrl+F 继续查找当前文档。
- 每个查询绑定来源窗口实例和目录版本。扫描启动时使用当前 FolderContext 或有效 Workspace，跳过符号链接和重解析点，并限制并发、目录深度、条目、读取字节和结果数。达到扫描上限时，空列表也会注明结果可能不完整，并提示缩小目录或在单篇文档内查找。打开结果走已有窗口路由。正文定位等待目标会话提交，再由目标编辑器查找可唯一识别的匹配。链接地址、标记语法等在可视模式中无法定位的匹配会保留打开的文档并显示匹配已更改。应用自身保存造成的原子替换可通过同一活跃 FileSession 的已保存基线确认。
- 粘贴或拖入本地栅格后，Alizarin 验证实际图像，在文档目录的 `assets/` 下以独占名称发布已完整写入的文件，再通过一次可撤销的编辑事务插入相对引用。一次手势支持最多四张图片，共 8 MiB。有效图片可触发 Untitled 首写。处理期间可以继续在同一稿件输入，图片跟随原插入点，光标留在新的输入位置。若原选区改变、插入点消失或文件切换，迟到的结果不会插入。仍在原稿时，取消会提示再次粘贴或拖入。
- 应用自己的拖放通道只发送一次性令牌和落点坐标。从原生窗口事件取得的路径留在 Rust 中。Tauri 自身也会发布携带系统路径的内置拖放事件并扩充其文件系统作用域，Alizarin 的应用权限配置没有授予前端文件系统读取权限。
- 正常撤销会删除 Markdown 引用，已发布的图片留在磁盘。文档可通过相对路径（含 `../`）、本机绝对路径或本机 `file://` 地址预览操作系统允许读取的受支持位图。相对路径以已保存文档的目录为起点，远程地址显示替代文本。
- 在 Alizarin 中跨目录另存或从 Files 移动单篇 Markdown 时，可重算的相对图片引用会自动指回原位置。另存保留原稿，图片文件也保持原位。跨盘无法表示为相对路径，或图片与普通链接共用同一引用定义时，可取消或保留当前引用继续。恢复、冲突和防覆盖保护仍适用于这些操作。
- 同一稿件呼出打开或另存面板时，已显示的图片保持原位。源码和可视模式切换时尽量保留光标、选区和正在阅读的段落。快速打开和目录搜索保留列表区域，中文组字结束后再查询。Files 和 Outline 分别记住当前窗口中的滚动位置。

## 可视编辑器排版

同一份双语样稿在 macOS WKWebView 内测量，单位为 CSS px。

| 16px 正文 | 前 | 后 |
| --- | ---: | ---: |
| H1 后距 | 28 | 15 |
| 普通段落到 H2 的间距 | 42 | 24 |
| H2 后距 | 13 | 8 |
| 普通段落到 H3 的间距 | 31 | 18 |
| H3 后距 | 10 | 6 |
| 两段正文间距 | 17 | 11 |
| 正文段内行高 | 28.48 | 28.48 |

标题与段落间距随编辑器字号缩放。24px 正文的段内行高为 42.72px。表格、代码块、引用和列表继续使用自身的块样式，CSS 外边距折叠可使代码块后的间距由相邻块中较大的值决定。Markdown 空行仍由编辑器处理，HTML 和 Print/PDF 继续使用独立的中性样式。

- [16px 改前](../test-results/writing-flow/evidence/before-16px.png)和 [16px 改后](../test-results/writing-flow/evidence/after-16px.png)
- [24px 窄窗改前](../test-results/writing-flow/evidence/before-24px.png)和 [24px 窄窗改后](../test-results/writing-flow/evidence/after-24px.png)
- [24px 窄窗表格与代码](../test-results/writing-flow/evidence/after-24px-table-code.png) · [窄窗侧栏新建按钮](../test-results/writing-flow/sidebar-new/evidence/after-minimum-en.png) · [外部目录中的中文新建提示](../test-results/writing-flow/sidebar-new/evidence/after-minimum-zh-external.png) · [窄窗中文全文搜索](../test-results/writing-flow/evidence/folder-search-zh-720.png)
- [改前测量](../test-results/writing-flow/evidence/before-measurements.json)和 [改后测量](../test-results/writing-flow/evidence/after-measurements.json)

## 参考与以后可评估的细节

本轮用 Typora 的临时文件检索、相对图像以及行距和段距的区分作为交互参考。MarkText 的最近项顺序与 iA Writer 的键盘入口也提供了对照。 [Typora 搜索](https://support.typora.io/Search/) · [Typora 图像](https://support.typora.io/Images/) · [Typora 间距](https://support.typora.io/Line-Spacing/) · [MarkText 基础](https://marktext.me/docs/basics) · [iA Writer 导航](https://ia.net/writer/support/library/navigation) · [iA Writer 设置](https://ia.net/writer/support/basics/settings?platform=mac)

- 大目录里如果字面匹配噪声较多，可评估在临时面板内提供区分大小写或全词匹配。 [Typora 搜索](https://support.typora.io/Search/)
- 长稿经常回到某一节时，可评估把当前文档大纲接入键盘导航入口。 [iA Writer 导航](https://ia.net/writer/support/library/navigation)

## 本地验证文件

[验证日志](../test-results/writing-flow/logs/)与[取证截图](../test-results/writing-flow/evidence/)位于本工作区。生产应用使用 bundle ID `com.alizarin.editor`，实机取证使用不同的 bundle ID、临时 Workspace 和独立的嵌入式 WebDriver 应用。

WKWebView 的真实拖放在 Retina 下复现了落点缩小一半。Wry 0.55.1 的 AppKit 路径提供逻辑点，Alizarin 在该路径保留坐标值。WebView2 路径按 Windows 客户区像素换算，GTK 路径使用控件坐标。 [Wry WKWebView 实现](https://github.com/tauri-apps/wry/blob/wry-v0.55.1/src/wkwebview/drag_drop.rs#L80-L93) · [Wry WebView2 实现](https://github.com/tauri-apps/wry/blob/wry-v0.55.1/src/webview2/drag_drop.rs#L225-L242)

| 已完成验证 | 证据 |
| --- | --- |
| 冻结锁与类型 | `pnpm install --frozen-lockfile`、`pnpm typecheck` 通过。pnpm 和 Cargo 锁文件均沿用基线。 |
| 前端全量 | 39 个测试文件，704 项通过。 |
| Rust 全量 | 407 项单元测试、7 项文件保真测试和 4 项窗口几何测试通过。 |
| 定向 WKWebView 回归 | 两种搜索模式、中英文件名、同名相对路径、目录切换和失效结果、目标窗口定位、从外部窗口新建与 Workspace 实际落盘均通过。各自定向运行的编辑器、菜单及 Files 规格也通过。 |
| 共享 macOS WKWebView 回归 | 最终 13 个规格、46 项通过。首轮菜单用例仍断言六个命令，已补上两个搜索入口。首轮窗口关闭切换和 Files Esc 检查随后通过定向复测与第二轮共享回归。 |
| 原生输入 | 使用系统剪贴板粘贴 PNG，复核自动落盘、字节一致、撤销保留附件和普通文本粘贴。真实 AppKit 拖放覆盖可视、源码、单独文件窗口和标题栏外部落点。替换为符号链接的 `assets/` 拒绝写入，稿件和外部目录得到保留。真实右键打开 Files 根菜单，Esc 回到编辑器后可直接粘贴。 |
| 侧栏新建 | macOS 实机在 720×480 窗口、200 px 侧栏上复核了原生窗控、拖窗、侧栏调整、键盘焦点和触发、收起后新建、外部目录提示及首次编辑保存位置。目录右键新建仍写入所选目录。 [实机日志](../test-results/writing-flow/sidebar-new/logs/native-wdio.log) |
| 生产包 | macOS arm64 App 本机 ad hoc 签名，原包与 ZIP 解压副本均通过 `codesign --verify --deep --strict`，并分别启动、显示窗口和正常退出。新版 App 为 16,123,214 字节，ZIP 为 4,500,573 字节。 [签名和启动日志](../test-results/writing-flow/sidebar-new/logs/package-verification.log) · [体积对比](../test-results/writing-flow/sidebar-new/logs/package-comparison.txt) |
| Windows | Windows 文件句柄、无重解析点遍历及独占重命名实现通过单独的 Windows 目标编译。WebView2 窗口和实际拖放待 Windows 实机验证。 |

[共享桌面回归](../test-results/writing-flow/logs/wdio-shared-final.log) · [本地生产应用](<../src-tauri/target/release/bundle/macos/Alizarin.app>) · [本地生产 ZIP](../test-results/writing-flow/Alizarin-macOS-arm64.zip) · [包隔离检查](../test-results/writing-flow/logs/package-isolation.log) · [原生输入日志](../test-results/writing-flow/logs/wdio-native-handoff-2.log) · [剪贴板截图](../test-results/writing-flow/evidence/native-screenshot-pasted.png) · [源码落图](../test-results/writing-flow/evidence/native-source-drop.png) · [独立窗口落图](../test-results/writing-flow/evidence/native-secondary-drop.png)
