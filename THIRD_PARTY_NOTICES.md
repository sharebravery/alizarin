# Third-party notices

Alizarin's own source is covered by the [project MIT license](LICENSE).
Third-party code and assets retain their upstream terms.

## Current desktop app

- The UI primitives in `src/components/ui/` and supporting shadcn adaptations
  use upstream MIT-licensed shadcn/ui code. The copyright notice also covers
  the shadcn stylesheet imported by the renderer.
  [Upstream shadcn v4.18.0 license](https://github.com/shadcn-ui/ui/blob/d4fc45b1fbabfccb7a6a4333d8004cf19481caa9/LICENSE.md) · [License text](licenses/SHADCN.txt)
- The renderer uses [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss)
  and [tw-animate-css](https://github.com/Wombosvideo/tw-animate-css). Their
  notices come from the locked npm packages. The ZIP also includes the Vite
  report of bundled packages, including the Lucide icons and their upstream
  icon attribution. The separate [format 0.2.2 notice](licenses/FORMAT.txt)
  supplies the MIT text for that package's legacy metadata.
  [format 0.2.2 source](https://github.com/samsonjs/format/blob/4f898096759776b7c84fa7a25b13c923dadfe46e/format.js)
- The packaged Alizarin mark comes from the project's
  [brand artwork](designs/alizarin/brand/Alizarin%20Brand%20v1.html) and
  [icon source](build/icon.svg). The application uses system font stacks.
- Each platform ZIP includes license texts and versioned source links for its
  native dependencies. The links include the corresponding source for
  unmodified MPL-2.0 dependencies.
- The Windows installer uses NSIS 3.11 and Tauri's NSIS utilities 0.5.3.
  The Windows ZIP includes their license texts and uses Microsoft's
  Evergreen WebView2 Runtime.
  [NSIS 3.11 source](https://sourceforge.net/projects/nsis/files/NSIS%203/3.11/nsis-3.11-src.tar.bz2/download) · [NSIS license](licenses/NSIS.txt) · [Tauri utilities source](https://github.com/tauri-apps/nsis-tauri-utils/tree/13d9edd27b69310e108d6fbd49f90992f8a05390) · [Tauri utilities license](licenses/NSIS-TAURI-UTILS.txt)

The downloadable ZIPs contain the app or setup executable, the project license
and a Third-Party-Notices directory with renderer and native notices.

## Historical Electron template

The early Electron source used electron-vite/electron-vite-react. Its MIT
copyright and permission notice applies to that historical source. The current
Tauri ZIP contains the current-app notices listed above.
[Upstream license at a pinned revision](https://github.com/electron-vite/electron-vite-react/blob/18d31d5dcfe6637aa1dd6699babcab1849c83f98/LICENSE) · [License text](licenses/ELECTRON-VITE-REACT.txt)
