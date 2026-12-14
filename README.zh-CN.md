# Alizarin

[English](README.md) · 简体中文

[![Alizarin 中排版后的 Markdown 草稿，包含标题、海湾插图和左侧的工作区文件列表](docs/screenshots/markdown-writing.webp)](docs/screenshots/markdown-writing.webp)

*用 Markdown 写作，随时从侧栏访问工作区文件。*

| 按标题跳转 | 搜索目录正文 |
| :---: | :---: |
| <a href="docs/screenshots/document-outline.webp"><img src="docs/screenshots/document-outline.webp" alt="大纲侧栏列出当前草稿的各级标题" width="390"></a> | <a href="docs/screenshots/folder-search.webp"><img src="docs/screenshots/folder-search.webp" alt="目录搜索列出多个 Markdown 文件中匹配的正文片段" width="390"></a> |

Alizarin 是一款用于 Markdown 写作的桌面编辑器。打开就能开始写，页面会随输入即时呈现排版效果。每篇文档都是普通的本地 `.md` 或 `.markdown` 文件。

- 从空白文档开始写作。Alizarin 会在工作区中为文档创建文件，并自动保存后续编辑。默认工作区为 `Documents/Alizarin`。如果无法定位或创建该目录，Alizarin 会尝试使用主目录中的 `Alizarin` 文件夹。在设置中选择其他文件夹后，下次启动时生效。
- 支持标题、列表、复选框、链接、表格、代码和图片。通过 **显示 → 源码模式** 直接编辑 Markdown，或通过 **编辑 → 查找** 和 **替换** 在当前文档中操作。
- 打开侧栏即可查看 **文件** 或 **大纲**。通过 **文件 → 最近打开** 回到已有名称的文档。打开已在使用中的文件时，会切换到该文件所在的窗口。
- 在 **设置 → 语言** 中选择 **跟随系统**、**简体中文** 或 **English**。语言设置会应用到所有已打开的窗口。选择跟随系统时，系统首选语言为中文就使用简体中文，其余情况使用英语。
- 如果文件在 Alizarin 之外发生更改，可以将自己的编辑另存为副本，也可以继续编辑。会话意外中断后，Alizarin 可以提供恢复的编辑内容。
- 可用相对路径、绝对路径或本机 `file://` 地址引用图片。在 Alizarin 中跨目录另存或移动单篇 Markdown 时，可重算的相对图片引用会自动更新，图片文件留在原处。无法同时安全更新引用和保留文件属性时，可取消或保留原引用继续移动。文档成功换目录后，撤销和重做记录会重新开始。
- 通过 **文件 → 导出为 HTML…** 生成独立的 HTML 文件。**打印…** 和 **导出为 PDF…** 会打开系统打印界面。受支持的本机位图会嵌入输出，无法加载的图片会显示其替代文本。

## 下载

从同一个发布版本下载安装包和 `SHA256SUMS`。安装前，计算安装包的 SHA-256，并与 `SHA256SUMS` 中对应的值核对。各平台的安装包均附带 MIT 许可证和第三方声明。
[GitHub Releases](https://github.com/sharebravery/alizarin/releases)

- **Apple Silicon 芯片的 Mac，macOS 14 或更高版本**。下载 `macos-arm64.dmg`，运行 `shasum -a 256 ./Alizarin-v1.0.0-macos-arm64.dmg` 计算哈希值。打开磁盘映像，将 `Alizarin.app` 拖入「应用程序」。应用使用 ad hoc 签名，没有 Developer ID 签名或 Apple 公证，Gatekeeper 可能会提示或阻止打开。
  [Apple 关于打开下载应用的说明](https://support.apple.com/en-us/102445)
- **Windows 11 x64**。下载 `Alizarin-v1.0.0-windows-x64-setup.exe`，先在 PowerShell 中运行 `Get-FileHash -LiteralPath ./Alizarin-v1.0.0-windows-x64-setup.exe -Algorithm SHA256` 计算哈希值，再打开安装程序，为当前账户安装。如果缺少 Microsoft Evergreen WebView2 Runtime，安装程序需要联网安装它。安装程序未签名，SmartScreen 可能会发出警告。
  [Microsoft WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)

请将以上命令中的版本号换成实际下载的版本。

### Ubuntu 预览

预览面向 **Ubuntu 24.04 Desktop x86_64（amd64）**。从同一个发布版本下载 `.deb` 和 `SHA256SUMS`。示例中的 `v1.0.0` 请换成实际下载的版本。
[GitHub Releases](https://github.com/sharebravery/alizarin/releases)

```sh
sha256sum --ignore-missing -c SHA256SUMS
sudo apt install ./Alizarin-v1.0.0-ubuntu-24.04-amd64.deb
```

在文件管理器中用 **打开方式 → Alizarin** 打开本地 Markdown 文件。默认工作区优先使用「文档」文件夹下的 `Alizarin`，不可用时使用 `~/Alizarin`。可在 **设置 → 工作区文件夹** 中选择下次启动时使用的目录。运行 `sudo apt remove alizarin` 卸载。

实测在带 D-Bus 的 Xvfb X11 环境中使用 Ubuntu 24.04 的原生软件包和 WebKitGTK 4.1，覆盖安装与卸载、首次写入与 Ctrl+S 保存、重启后从文件侧栏打开稿件、纯文本粘贴、工作区回退、通过 Thunar 冷启动或在运行中打开 Markdown、拖入图片、定位文件、移到 XDG 回收站和打印到 PDF。桌面日志记录了安装包和交互检查的结果。

Ubuntu 的 WebKitGTK 2.52.6 无法向编辑器提供剪贴板 PNG 文件，此时 Alizarin 会提示并保留文档。图片文件可从文件管理器拖入编辑器。上游的内存图片粘贴修复随 WebKitGTK 2.54.1 发布。真实 GNOME Wayland 和输入法尚未验证。 [WebKitGTK 2.54.1 发布说明](https://webkitgtk.org/2026/10/02/webkitgtk2.54.1-released.html)

## 预览或本地运行

下载或克隆仓库后，在浏览器中打开[编辑器设计预览](designs/alizarin/Alizarin%20Prototype%20v6.html)或[桌面交互预览](designs/alizarin/Alizarin%20R8%20Prototype%20v6.html)。这两个交互式设计预览使用示例文档。

要构建并运行编辑器，请安装 Node.js 24、pnpm 10.34.5 和 Rust 1.88 或更高版本。macOS 需要安装 Xcode 命令行工具。Windows 开发环境需要 Microsoft C++ 生成工具和 Evergreen WebView2。Ubuntu 24.04 需要 WebKitGTK 4.1 等系统构建依赖。 [Tauri Linux 开发环境](https://v2.tauri.app/start/prerequisites/#linux)

```sh
pnpm --version
pnpm install --frozen-lockfile
pnpm tauri dev
```

项目固定使用 pnpm 10.34.5，与 CI 保持一致。pnpm 12.16.1 对依赖构建脚本执行更严格的策略，遇到未经审核的脚本时可能中止安装。请使用固定版本运行上述命令。要在本地生成生产构建，请运行 `pnpm tauri build`。

## 平台验证

| 平台 | 验证状态 |
| --- | --- |
| Apple Silicon | 部署目标为 macOS 14。已在 macOS 26.6 上执行生产构建和 WKWebView 检查。 |
| Windows x64（Evergreen WebView2） | 发布 CI 在托管的 Windows Server 2025 上检查原生 Cargo 目标，静默运行生产版安装程序，并验证安装后的可执行文件。如果运行器有交互式桌面，工作流还会检查 WebView2 编辑器窗口和正常退出。实体 Windows 11 设备的验收尚未进行。 |
| Ubuntu 24.04 Desktop x86_64 | 在 GitHub Releases 提供 `.deb` 预览。安装与 X11 实测证据见发布工作流。 |

工作流触发条件和验证方式见[发布说明](docs/RELEASING.md)。

## 许可证

Alizarin 按 MIT 许可证分发。第三方组件保留各自的许可证。[项目许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
