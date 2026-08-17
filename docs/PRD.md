# Alizarin — Product Requirements Document

Status: **Approved product baseline for Tauri v1**

R8 Product / UIUX additions in Draft PR #54 are **PROPOSED — awaiting Product/UIUX review**. They are not Architecture or implementation approval.

Alizarin is a local-first, Markdown-first desktop editor for quiet, reliable daily writing.

> open Alizarin, start writing, and forget the editor is there.

Alizarin combines a low-friction Markdown document home with an open filesystem. It is not a database workspace, IDE, CMS, or block workspace.

## 1. Product principles

1. **Open and write.** A new or opened document is ready for typing immediately.
2. **The document is the product.** Application chrome and editing controls recede until needed.
3. **Progressive disclosure.** Formatting/navigation controls appear only in relevant context.
4. **Markdown remains ordinary files.** `.md` / `.markdown` files stay readable and editable outside Alizarin.
5. **One logical document.** WYSIWYG and Source Mode are representations of the same Markdown document, never parallel stores.
6. **File safety outranks convenience.** Dirty content, external changes, stale async work, and duplicate writers must not cause silent loss.
7. **Editing must feel native.** Chinese pinyin IME, selection, undo/redo, punctuation, paste, keyboard navigation, and mixed Chinese/English editing are release requirements.
8. **Do less by default.** Permanent controls, concepts, panels, block handles, command surfaces, or configuration require clear user value.
9. **Default Workspace is a home, not a mode.** Alizarin may use a Default Workspace as its internal default document home without requiring users to choose, switch, or understand a Workspace mode before writing.

The first release goal is not a feature-rich Markdown platform. It is a trustworthy writing surface with excellent everyday Markdown behavior.

## 2. Supported platforms — v1

Alizarin v1 officially targets:

- **Windows 11** using the Evergreen Microsoft Edge WebView2 runtime;
- **macOS 14+** using the system WKWebView;
- **Linux is deferred** and is not part of the v1 release/acceptance matrix.

Rules:

- support recent platform/webview versions rather than broad legacy OS compatibility;
- do not pin a Chromium/WebView2 version unless a real API requirement needs a minimum runtime;
- Windows and macOS may use platform-appropriate native window chrome; product behavior and editor semantics must remain equivalent;
- editor-sensitive changes are accepted only after the Windows WebView2 and macOS WKWebView compatibility gate defined in `ARCHITECTURE.md` / `IMPLEMENTATION_PLAN.md`;
- Linux support requires a future explicit scope decision and its own WebKitGTK/distribution test matrix.

## 3. Window and document model

Each editor window has exactly one active logical document and, from R6 onward, zero or one folder context.

Normal app-internal navigation switches the active document inside the same window. Additional windows support explicit side-by-side work and OS-originated document opens that must preserve an existing working window. Tabs are not required for v1.

`Workspace Window`, `External File Window`, and external FolderContext are product-scenario names for the same Editor Window surface in different contexts. Product/UIUX does not require separate technical window classes or duplicated lifecycle/document/command systems; the technical model belongs to Architecture.

One canonical file may have at most one active Alizarin editing authority. Opening a file already active elsewhere focuses its owner window instead of creating a competing writer.

Product principle:

> **App-internal navigation is single-window-first; OS-originated document opens preserve existing work and open independently.**

## 4. Initial baseline scope

### 4.1 Document lifecycle

Required:

- New Document
- New Window
- Open File
- Open Folder
- Save
- Save As
- dirty-document protection
- external-change conflict protection
- OS-originated `.md` / `.markdown` opens
- focus existing owner for an already-active canonical file

R8 proposed routing baseline:

- normal app launch → one Workspace Window, Untitled document, Default Workspace context;
- New Window → a new Workspace Window, Untitled document, Default Workspace context;
- Workspace Sidebar file click → current window switches document;
- File → Open File… → current window uses the existing Open lifecycle and keeps its current FolderContext;
- File → Open Folder… → current window changes FolderContext and keeps the current document;
- Open in New Window → explicit new-window action;
- already-owned canonical target → focus existing owner;
- Finder / Explorer / OS-originated open → do not replace the user's current working window; open independently by default;
- OS-open of an already-owned target → focus owner;
- OS-open cold start → open only the target-file window, not an extra empty Workspace Window;
- an external-file window may use the target parent as an implicit FolderContext.

### 4.2 WYSIWYG Markdown

Required baseline constructs:

- paragraphs
- H1–H6
- bold, italic, strikethrough
- inline code
- fenced code blocks
- links
- images
- blockquotes
- ordered and unordered lists
- task lists
- tables
- horizontal rules

The WYSIWYG surface is built with `@milkdown/kit` + Milkdown/ProseMirror and Alizarin-owned UI/interaction. Crepe is not the final product UI layer.

Editing behavior:

- ordinary typing needs no visible editing controls;
- Markdown syntax and standard shortcuts remain first-class input paths;
- a compact selection toolbar appears only for a meaningful text selection;
- link editing uses contextual UI;
- task-list checkboxes remain directly interactive;
- table controls appear only while a table is active and remain visually restrained;
- no permanent rich-text toolbar;
- no default block drag handle or persistent `+` control;
- no baseline slash-command palette;
- editor UI must not expose constructs the production parse/serialize pipeline cannot preserve safely.

### 4.3 Source Mode

- Edits the same logical Markdown document as WYSIWYG mode.
- Switching modes must not lose content.
- WYSIWYG and Source Mode must never become independent document stores.
- Source Mode state is window-local.
- Source Mode is an explicit secondary capability, not a prerequisite for writing.

### 4.4 Default Workspace, Files sidebar and folder context

The sidebar is collapsed by default and contains Files and Outline.

`Default Workspace` is Alizarin's internal default Markdown document home:

- normal launch enters Default Workspace context;
- New Window enters Default Workspace context;
- ordinary Alizarin-created documents materialized by quiet persistence default to the Workspace;
- Sidebar `Files` browses the real Workspace file tree in the default context;
- the UI does not require a permanent `Workspace` heading, chooser, switcher, settings surface, or mode selector.

Files remains a lightweight Markdown navigator, not a project-management or IDE workspace.

R6 established the existing FolderContext behavior and remains unchanged as a historical binding plan. The R8 Product/UIUX proposal refines the user-facing routing baseline without rewriting that document:

1. `Open Folder…` sets or changes the current FolderContext and does not force a document switch.
2. app-internal `Open File…` keeps the current FolderContext unchanged, including when the current context is empty;
3. Sidebar file navigation keeps the current FolderContext stable;
4. OS-originated external-file opens may use the target file parent as an implicit FolderContext;
5. saving/materializing an Untitled document continues to follow the already-established quiet-persistence behavior.

This R8 proposal therefore supersedes only the app-internal single-file routing presentation where older R6 wording could otherwise imply that `Open File…` always adopts a parent folder. `docs/R6_FOLDER_SIDEBAR.md` itself remains unchanged.

Initial Files behavior:

- recursively show relevant `.md` / `.markdown` files;
- exclude irrelevant heavy/generated/hidden directories by policy;
- indicate the active document;
- click to switch the current window through the existing lifecycle;
- provide Open in New Window;
- focus an existing owner window instead of opening the same canonical file twice.

R8 context-menu baseline:

Markdown file:

- Open
- Open in New Window
- Show in Finder / Show in File Explorer

Folder:

- Show in Finder / Show in File Explorer

Editor body uses normal Cut / Copy / Paste / Select All editing semantics.

R8 v1 does not add Pin/Favorites, in-app Delete/Trash, rename, move, duplicate, drag/drop, bulk file operations, or Sidebar search. Finder / File Explorer is the file-management escape hatch.

Outline derives headings from the active editor and never stores a second full-document copy.

### 4.5 Find and replace

Baseline editing includes find in current document, previous/next match, replace current match, replace all, and platform-appropriate shortcuts. Search state must not alter Markdown serialization.

### 4.6 Contextual formatting

For a meaningful text selection, Alizarin may show one small floating toolbar with only:

- Bold
- Italic
- Link
- Inline code

Formatting routes through Milkdown commands. The toolbar is hidden at rest.

### 4.7 Themes and settings

First-party themes planned for R8:

1. Pure — default
2. Paper
3. Dark
4. Pompon

R3.5B ships the production **Pure** editor presentation and theme-token architecture. Paper/Dark/Pompon runtime implementation remains R8 scope.

R8 proposed Settings UX is one compact single-page dialog, entered from native menu, titlebar overflow, Sidebar footer, or `Cmd/Ctrl+,`. Changes live-apply and the dialog has no Apply / Save / Reset controls.

Initial settings:

- theme;
- editor text size — default `16px`, min `13px`, max `24px`, step `1px`; affects only WYSIWYG, Source Mode and derived heading scale;
- optional word count — off by default;
- remember sidebar state — on by default.

Remember sidebar state stores only:

- visible / collapsed;
- Sidebar width;
- Files / Outline active tab.

It does not store tree expansion, Sidebar scroll position, selected row, external FolderContext, or external-folder history.

The first-run experience does not require configuration.

### 4.8 Word count

Word count is off by default.

When enabled:

- show it in the titlebar right-side metadata area immediately before overflow;
- narrow windows hide word count before higher-priority titlebar information;
- conflict/error and saving presentation outrank word count;
- no permanent status bar is added.

### 4.9 Export / Print

R8 proposed File-menu commands are separate:

- Export as HTML…
- Export as PDF…
- Print…

No unified Export configuration dialog is required for v1.

Export is derived output:

- use a neutral presentation rather than the active Pure / Paper / Dark / Pompon writing theme;
- never mutate source Markdown.

Export customization, custom CSS and DOCX require separate future scope.

### 4.10 Open Recent

R8 keeps `File → Open Recent` as automatic file recall without adding Sidebar history.

Include:

- recently successfully opened or saved named Markdown files;
- Workspace and external files;
- canonical-file deduplication;
- most-recent-first ordering;
- maximum 10 items;
- cross-restart retention;
- `Clear Recent` at the submenu bottom.

Exclude:

- Untitled documents;
- folders;
- Sidebar Recent;
- recent folders.

### 4.11 Native menu IA

macOS top level:

- Alizarin
- File
- Edit
- View
- Window
- Help

Windows top level:

- File
- Edit
- View
- Window
- Help

File:

- New Document
- New Window
- Open File…
- Open Folder…
- Open Recent
- Save
- Save As…
- Export as HTML…
- Export as PDF…
- Print…
- Close Window

Edit retains normal editing plus the R7 Find / Replace commands.

View contains:

- Toggle Sidebar
- Files
- Outline
- Source Mode

macOS Settings belongs in the Alizarin app menu. Windows Settings belongs in File. Windows About belongs in Help.

### 4.12 OS integration

Alizarin should register as able to open `.md` and `.markdown`, but should not claim generic `.txt` or force itself as the default application.

OS-open routing follows §4.1:

- already-active canonical file → focus owner;
- otherwise → open independently so existing work is not replaced;
- cold-start OS-open → target-file window only;
- establish an implicit parent FolderContext when appropriate.

The technical single-instance/window routing implementation is deferred to R8 Architecture / Technical Design.

## 5. Default state

First clean launch:

- Pure theme;
- one Workspace Window;
- Untitled document;
- Default Workspace context;
- editor focused and ready for typing;
- sidebar collapsed;
- no startup dialog or workspace chooser;
- no permanent bottom status bar;
- no permanent formatting toolbar;
- no block handles or persistent insertion controls;
- no account/cloud UI;
- editor surface receives visual priority.

New Window uses the same Default Workspace / Untitled baseline.

## 6. Initial non-goals

Do not add before the baseline editor is complete and safe, and do not add to R8 v1 without a separate approved scope change:

- accounts/authentication
- cloud sync
- collaboration/comments
- mobile/web versions
- AI chat/agent/autocomplete
- Git GUI
- graph/backlinks/database/canvas features
- CMS publishing
- plugin marketplace or arbitrary third-party JavaScript runtime
- custom sync service
- multi-root or multiple-workspace product UI
- Workspace chooser / switcher
- separate user-facing Workspace / External modes or product systems
- Pinned / Favorites
- Sidebar Recent
- recent folders
- external FolderContext persistence / external folder history
- tree expansion / Sidebar scroll-position persistence
- in-app Trash / Recycle Bin / Delete
- rename / move / duplicate / drag-drop / bulk file operations
- Sidebar search
- tags / collections / backlinks / database library
- tabs as a substitute for the approved window + sidebar model
- import / copy-to-workspace
- symlink management UI
- custom theme editor
- UI/chrome font-size settings
- Export customization / custom CSS / DOCX
- auto-updater UI
- language selector / full localization UI
- Notion-style persistent block controls
- baseline slash-command palette
- Linux release support

Math, diagrams, advanced export, plugin architecture, publishing, and other extensions require separate approval after the baseline workflow is stable.

## 7. File-safety acceptance criteria

A release candidate is blocked if any of the following occurs:

- a supported fixture loses semantic content after open/edit/save;
- a material external change observed by Alizarin's pre-write validation is intentionally bypassed or silently overwritten;
- Save conflict can be bypassed by stale renderer metadata;
- two windows can own the same canonical file for writing;
- switching/opening/new silently discards dirty content;
- failed Save/Save As appears successful;
- a stale async operation replaces a newer document;
- relative image/link paths are rewritten into machine-specific absolute paths;
- Chinese IME composition duplicates, drops, or prematurely commits characters;
- undo/redo corrupts composition or document state.

Cross-process filesystem changes can still occur in the unavoidable interval between validation and replacement; Alizarin does not claim a universal cross-platform filesystem compare-and-swap primitive.

## 8. UX acceptance criteria

- app launch/new document places the user directly in a writable editor;
- normal launch and New Window begin in Default Workspace context without asking the user to understand or choose a Workspace mode;
- opening a file lands directly in its writing surface;
- app-internal Open File / Sidebar navigation is single-window-first;
- OS-originated Markdown opens do not unexpectedly replace current work;
- no mandatory onboarding, workspace setup, or editor-mode decision blocks writing;
- Pure remains the default theme with `#FFFFFF` editor canvas;
- sidebar is collapsed by default;
- accent color is a precise state/brand signal, not a large decorative fill;
- no permanent bottom status bar;
- titlebar stays minimal;
- optional word count yields to lifecycle status and narrow-window constraints;
- formatting UI remains contextual;
- hidden controls do not unexpectedly appear during ordinary caret movement;
- file navigation feels like document navigation, not project management;
- every editor window uses the same Alizarin visual language regardless of product context.

## 9. Platform compatibility acceptance

For editor-sensitive releases/upgrades, both supported engines must pass the shared compatibility corpus:

- Windows 11 / WebView2;
- macOS 14+ / WKWebView.

At minimum this covers typing, Chinese IME, composition, click/drag/double-click selection, keyboard selection, clipboard, undo/redo, headings, lists/tasks, links, tables, code, images, contextual UI, readonly and document replacement.

Automation is required where reliable; real-device mouse/IME acceptance remains required where WebDriver cannot faithfully represent native behavior.

## 10. Success definition

Alizarin v1 is successful when a user on supported Windows or macOS can open it and simply write: the editing surface feels calm and natural, the Default Workspace quietly provides a document home, arbitrary Markdown files remain ordinary and editable in place, controls appear only when needed, file transitions are predictable, Markdown is preserved, conflicts are safe, and ordinary writing requires no understanding of the application's internal model.
