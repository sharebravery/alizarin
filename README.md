# Alizarin

Alizarin is a desktop editor for writing in Markdown. Open it and start typing.
The page shows your formatting as you write, and every document is an ordinary
local `.md` or `.markdown` file.

- Start writing in a blank document. Alizarin creates a file for it in your
  Workspace and saves subsequent edits automatically. The default Workspace is
  `Documents/Alizarin`. Choose another folder in Settings to use it on the next launch.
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
- Use **File → Export as HTML…** for standalone HTML. **Print…** and **Export as
  PDF…** open the system print flow. Supported relative raster images are
  resolved from the saved Markdown file's directory and embedded in the output.
  Unavailable images are shown with their alternative text.

## Download

The macOS preview is available for **Apple Silicon**. It targets macOS 14
or later. Desktop testing has been on macOS 26.6.
Download the macOS arm64 ZIP and `SHA256SUMS` from the same release, run
`shasum -a 256 -c SHA256SUMS`, then extract `Alizarin.app` from the ZIP.
[GitHub Releases](https://github.com/sharebravery/alizarin/releases)

The app is ad hoc signed and has no Developer ID or Apple notarization.
macOS may warn that it cannot verify the developer or prevent the download
from opening. You can also build from source with the steps below.
[Apple's guidance on downloaded apps](https://support.apple.com/en-us/102445)

### Ubuntu preview

The Linux preview targets **Ubuntu 24.04 Desktop on x86_64 (amd64)**. Download
the `.deb` and `SHA256SUMS` together from the private Ubuntu preview workflow.
[Ubuntu preview runs](https://github.com/sharebravery/alizarin/actions/workflows/ubuntu-preview.yml)

```sh
sha256sum -c SHA256SUMS
sudo apt install ./Alizarin-v0.1.0-ubuntu-24.04-amd64.deb
```

Use **Open With → Alizarin** for local Markdown files. The default Workspace is
`Alizarin` inside your Documents folder when available, or `~/Alizarin` otherwise.
Use **Settings → Workspace Folder** to choose a different folder for the
next launch. To uninstall the app, run
`sudo apt remove alizarin`.

Desktop verification uses real Ubuntu 24.04 packages and WebKitGTK 4.1 on an
Xvfb X11 display with D-Bus. The preview verifies installation, first writing
and text paste, Workspace fallback, cold and warm Markdown opens in Thunar,
external image drag-in, file reveal and XDG Trash. The run's desktop logs
record the package and interaction checks.

Image clipboard import failed on Ubuntu's WebKitGTK 2.52.6. Upstream released
an in-memory image clipboard fix in WebKitGTK 2.54.1. GNOME Wayland and IME
acceptance remain pending. [WebKitGTK 2.54.1 release notes](https://webkitgtk.org/2026/10/02/webkitgtk2.54.1-released.html)

## Preview or run locally

Open the [editor design preview](designs/alizarin/Alizarin%20Prototype%20v6.html)
or [desktop interaction preview](designs/alizarin/Alizarin%20R8%20Prototype%20v6.html)
in a browser. These interactive design references use sample documents.

To build and run the editor, install Node.js 24, pnpm 10.34.5, and Rust 1.88 or
later. On macOS, install the Xcode command line tools. On Windows, development
requires the Microsoft C++ build tools and Evergreen WebView2.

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
| Windows 11 with Evergreen WebView2 | Manual native CI runs Rust tests. Real Windows 11 / WebView2 acceptance and installer signing are pending. |
| Ubuntu 24.04 Desktop x86_64 | Private `.deb` preview. See the Actions run for package, install and X11 desktop evidence. |

For workflow triggers and verification, see the [release instructions](docs/RELEASING.md).

## License

Alizarin is distributed under the MIT license. Third-party components retain
their respective licenses. [Project license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
