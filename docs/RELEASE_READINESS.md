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
