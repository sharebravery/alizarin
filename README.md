# Alizarin

English · [简体中文](README.zh-CN.md)

[![Alizarin showing a formatted Markdown draft with a heading, a harbor illustration, and the Workspace file sidebar](docs/screenshots/markdown-writing.webp)](docs/screenshots/markdown-writing.webp)

*Write in Markdown with your Workspace files beside the draft.*

| Navigate by heading | Search across a folder |
| :---: | :---: |
| <a href="docs/screenshots/document-outline.webp"><img src="docs/screenshots/document-outline.webp" alt="The Outline sidebar lists the headings in the current draft" width="390"></a> | <a href="docs/screenshots/folder-search.webp"><img src="docs/screenshots/folder-search.webp" alt="Search in Folder shows matching text from several Markdown files" width="390"></a> |

Alizarin is a desktop editor for writing in Markdown. Open it and start typing.
The page shows your formatting as you write, and every document is an ordinary
local `.md` or `.markdown` file.

- Start writing in a blank document. Alizarin creates a file for it in your
  Workspace and saves subsequent edits automatically. The default Workspace is
  `Documents/Alizarin`. If that directory cannot be resolved or created, Alizarin can use the
  `Alizarin` folder in your home directory. Choose another folder in Settings
  to use it on the next launch.
- Write with headings, lists, checkboxes, links, tables, code and images. Use
  **View → Source Mode** to edit the Markdown directly or **Edit → Find** and
  **Replace** to work across the current document.
- Open the sidebar for **Files** or **Outline**. Use **File → Open Recent** to
  return to a named document. Opening an already active file focuses its window.
- Choose **Follow System**, **简体中文**, or **English** under **Settings → Language**.
  Language changes apply across open windows. Follow System uses Simplified
  Chinese when the preferred system language is Chinese and English otherwise.
- If the file changes outside Alizarin, you can save your edits as a separate
  copy or keep editing. Alizarin can offer recovered edits after an interrupted
  session.
- Link to a local image with a relative path, an absolute path, or a local
  `file://` URL. Saving a copy or moving a Markdown file to another folder
  within Alizarin updates its relative image links when possible. The image files
  stay where they are. If a move cannot safely update the links while preserving
  file properties, you can cancel or move the file with its existing links.
  Undo and redo start fresh after a successful change of document folder.
- Use **File → Export as HTML…** for standalone HTML. **Print…** and **Export as
  PDF…** open the system print flow. Supported local raster images are embedded
  in the output. Unavailable images are shown with their alternative text.

## Download

Download your platform's installer and `SHA256SUMS` from the same release.
Compare your download's SHA-256 with its line in `SHA256SUMS` before installing.
Each package includes the MIT license and third-party notices.
[GitHub Releases](https://github.com/sharebravery/alizarin/releases)

- **macOS 14+ on Apple Silicon**. Download the `macos-arm64.dmg` asset.
  Compute the hash with `shasum -a 256 ./Alizarin-v1.0.1-macos-arm64.dmg`.
  Open the disk image and drag `Alizarin.app` to Applications. The app is
  ad hoc signed without Developer ID or Apple notarization, so Gatekeeper
  may warn or block it.
  [Apple's guidance on downloaded apps](https://support.apple.com/en-us/102445)
- **Windows 11 x64**. Download `Alizarin-v1.0.1-windows-x64-setup.exe`.
  Compute its hash in PowerShell with
  `Get-FileHash -LiteralPath ./Alizarin-v1.0.1-windows-x64-setup.exe -Algorithm SHA256`.
  Open the installer to install for your account.
  Setup needs an internet connection to install Microsoft's Evergreen WebView2
  Runtime if it is missing. The installer is unsigned, so SmartScreen may warn.
  [Microsoft WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)

Use your download's version in the filenames above.

### Ubuntu preview

The Linux preview targets **Ubuntu 24.04 Desktop on x86_64 (amd64)**. Download
the `.deb` and `SHA256SUMS` from the same release. In this example, change
`v1.0.1` to match the version you downloaded.
[GitHub Releases](https://github.com/sharebravery/alizarin/releases)

```sh
sha256sum --ignore-missing -c SHA256SUMS
sudo apt install ./Alizarin-v1.0.1-ubuntu-24.04-amd64.deb
```

Use **Open With → Alizarin** for local Markdown files. The default Workspace is
`Alizarin` inside your Documents folder when available, or `~/Alizarin` otherwise.
Use **Settings → Workspace Folder** to choose a different folder for the
next launch. To uninstall the app, run
`sudo apt remove alizarin`.

Desktop verification uses real Ubuntu 24.04 packages and WebKitGTK 4.1 on an
Xvfb X11 display with D-Bus. The preview verifies installation and uninstall,
first writing and Ctrl+S, the Files sidebar after relaunch, plain-text paste,
Workspace fallback, cold and warm Markdown opens in Thunar, image drag-in,
file reveal, XDG Trash, and printing to PDF.
The run's desktop logs record the package and interaction checks.

Ubuntu's WebKitGTK 2.52.6 cannot supply clipboard PNG files to the editor.
Alizarin shows a notice and preserves the document when these images are pasted.
The preview supports dragging image files into the editor. Upstream released
an in-memory image clipboard fix in WebKitGTK 2.54.1. GNOME Wayland and IME
acceptance remain pending. [WebKitGTK 2.54.1 release notes](https://webkitgtk.org/2026/10/02/webkitgtk2.54.1-released.html)

## Preview or run locally

Download or clone the repository, then open the [editor design preview](designs/alizarin/Alizarin%20Prototype%20v6.html)
or [desktop interaction preview](designs/alizarin/Alizarin%20R8%20Prototype%20v6.html)
in a browser. These interactive design references use sample documents.

To build and run the editor, install Node.js 24, pnpm 10.34.5, and Rust 1.88 or
later. On macOS, install the Xcode command line tools. On Windows, development
requires the Microsoft C++ build tools and Evergreen WebView2. For Ubuntu
24.04, install WebKitGTK 4.1 and the other system build dependencies.
[Tauri Linux prerequisites](https://v2.tauri.app/start/prerequisites/#linux)

```sh
pnpm --version
pnpm install --frozen-lockfile
pnpm tauri dev
```

The project pins pnpm 10.34.5 to match CI. pnpm 12.16.1 applies a stricter
dependency build-script policy and can stop at unreviewed scripts. Use the pinned
version for the commands above. For a local production build, run
`pnpm tauri build`.

## Platform evidence

| Platform | Status |
| --- | --- |
| Apple Silicon | macOS 14 deployment target. Production builds and WKWebView checks have run on macOS 26.6. |
| Windows x64 with Evergreen WebView2 | Windows Server 2025 hosted release CI checks native Cargo targets, runs the production installer silently and verifies the installed executable. The workflow checks the WebView2 editor window and clean exit when the runner has an interactive desktop. Physical Windows 11 acceptance is pending. |
| Ubuntu 24.04 Desktop x86_64 | `.deb` preview in GitHub Releases. See the release workflow for installation and X11 desktop evidence. |

For workflow triggers and verification, see the [release instructions](docs/RELEASING.md).

## License

Alizarin is distributed under the MIT license. Third-party components retain
their respective licenses. [Project license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
