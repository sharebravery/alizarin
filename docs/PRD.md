# Alizarin — Product Requirements Document

Status: **Approved product baseline for Tauri v1**

Alizarin is a local-first, Markdown-first desktop editor for quiet, reliable daily writing.

> open a Markdown file, start writing, and forget the editor is there.

Alizarin is closer to Typora than to Notion, an IDE, a CMS, or a block workspace.

## 1. Product principles

1. **Open and write.** A new or opened document is ready for typing immediately.
2. **The document is the product.** Application chrome and editing controls recede until needed.
3. **Progressive disclosure.** Formatting/navigation controls appear only in relevant context.
4. **Markdown remains ordinary files.** `.md` / `.markdown` files stay readable and editable outside Alizarin.
5. **One logical document.** WYSIWYG and Source Mode are representations of the same Markdown document, never parallel stores.
6. **File safety outranks convenience.** Dirty content, external changes, stale async work, and duplicate writers must not cause silent loss.
7. **Editing must feel native.** Chinese pinyin IME, selection, undo/redo, punctuation, paste, keyboard navigation, and mixed Chinese/English editing are release requirements.
8. **Do less by default.** Permanent controls, concepts, panels, block handles, command surfaces, or configuration require clear user value.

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

Normal navigation switches the active document inside the same window. Additional windows support side-by-side work. Tabs are not required for v1.

One canonical file may have at most one active Alizarin editing authority. Opening a file already active elsewhere focuses its owner window instead of creating a competing writer.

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

### 4.4 Files sidebar and folder context

The sidebar is collapsed by default and contains Files and Outline.

Files is a lightweight Markdown navigator, not a project-management or IDE workspace.

Folder-context rules, implemented in R6:

1. Open Folder sets an explicit folder root.
2. Opening a single file with no explicit context establishes its parent as an implicit context.
3. Opening another file inside an explicit context keeps the explicit root.
4. Saving an untitled document may establish its parent as implicit context when no explicit root exists.
5. Sidebar switching keeps the current folder context stable.

Initial Files behavior:

- recursively show relevant `.md` / `.markdown` files;
- exclude irrelevant heavy/generated/hidden directories by policy;
- indicate the active document;
- click to switch the current window after dirty guard succeeds;
- provide Open in New Window;
- focus an existing owner window instead of opening the same canonical file twice.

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

Initial settings, implemented in R8:

- theme
- editor font size
- optional word count display
- sidebar-state persistence

The first-run experience does not require configuration.

### 4.8 Export

After Markdown fidelity is proven, baseline export should support HTML and a reliable PDF/print flow where the desktop runtime supports it. Export is derived output and must never mutate source Markdown.

### 4.9 OS integration

Alizarin should register as able to open `.md` and `.markdown`, but should not claim generic `.txt` or force itself as the default application.

OS-open routing:

- already-active canonical file → focus owner;
- otherwise → open in an appropriate editor window;
- never unexpectedly replace unrelated dirty work in the focused window;
- establish an implicit parent folder context when appropriate.

## 5. Default state

First clean launch:

- Pure theme
- one editor window
- untitled document
- editor focused and ready for typing
- sidebar collapsed
- no startup dialog or workspace chooser
- no permanent bottom status bar
- no permanent formatting toolbar
- no block handles or persistent insertion controls
- no account/cloud UI
- editor surface receives visual priority

## 6. Initial non-goals

Do not add before the baseline editor is complete and safe:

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
- multi-root workspaces
- tabs as a substitute for the approved window + sidebar model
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
- opening a file lands directly in its writing surface;
- no mandatory onboarding, workspace setup, or editor-mode decision blocks writing;
- Pure remains the default theme with `#FFFFFF` editor canvas;
- sidebar is collapsed by default;
- accent color is a precise state/brand signal, not a large decorative fill;
- no permanent bottom status bar;
- titlebar stays minimal;
- formatting UI remains contextual;
- hidden controls do not unexpectedly appear during ordinary caret movement;
- file navigation feels like document navigation, not project management;
- every editor window uses the same Alizarin visual language.

## 9. Platform compatibility acceptance

For editor-sensitive releases/upgrades, both supported engines must pass the shared compatibility corpus:

- Windows 11 / WebView2;
- macOS 14+ / WKWebView.

At minimum this covers typing, Chinese IME, composition, click/drag/double-click selection, keyboard selection, clipboard, undo/redo, headings, lists/tasks, links, tables, code, images, contextual UI, readonly and document replacement.

Automation is required where reliable; real-device mouse/IME acceptance remains required where WebDriver cannot faithfully represent native behavior.

## 10. Success definition

Alizarin v1 is successful when a user on supported Windows or macOS can open it and simply write: the editing surface feels calm and natural, controls appear only when needed, file transitions are predictable, Markdown is preserved, conflicts are safe, and ordinary writing requires no understanding of the application's internal model.
