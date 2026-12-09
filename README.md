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

The first release target is **Apple Silicon on macOS 14 or later**. When a
version is published, download the `Alizarin-vX.Y.Z-macos-arm64-adhoc.zip`
asset from [GitHub Releases](https://github.com/sharebravery/alizarin/releases)
and extract `Alizarin.app`. The ZIP and `SHA256SUMS` appear together.
The app is ad hoc signed and has no Developer ID or Apple notarization.
macOS may warn that it cannot verify the developer or prevent the download
from opening. See [Apple's guidance on downloaded apps](https://support.apple.com/en-us/102445)
or build from source below.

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
| macOS 14 or later on Apple Silicon | Local arm64 production builds and WKWebView checks have run on macOS 26.6. Intel and macOS 14 runtime acceptance are pending. |
| Windows 11 with Evergreen WebView2 | Manual native CI runs Rust tests. Real Windows 11 / WebView2 acceptance and installer signing are pending. |
| Linux | Release support is deferred. |

See [CI and release instructions](docs/RELEASING.md) for workflow triggers and
release checks. See the [local release evidence](docs/RELEASE_READINESS.md) and the
[historical R8 report](docs/R8_ACCEPTANCE_GATE_REPORT.md) for verification
details. The [implementation plan](docs/R8_IMPLEMENTATION_PLAN.md) and
[architecture reconciliation](docs/R8_ARCHITECTURE_RECONCILIATION.md) govern
development.
