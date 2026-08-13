# Alizarin — Product Requirements Document

Status: **Approved product baseline for the Tauri rewrite**

Alizarin is a local-first, Markdown-first desktop editor focused on fast, quiet, reliable daily writing.

## 1. Product principles

- Markdown files remain ordinary `.md` / `.markdown` files on disk.
- Core use requires no account, cloud service, database, or proprietary document format.
- WYSIWYG and Source Mode are two editing representations of one logical Markdown document.
- The document surface receives visual priority; permanent application chrome stays minimal.
- File safety outranks convenience: dirty content, external changes, stale async results, and duplicate write ownership must never cause silent loss.
- Chinese pinyin IME, selection, undo/redo, punctuation, paste, and mixed Chinese/English editing are release requirements.

The first product goal is a complete everyday Markdown-writing baseline. Differentiated Alizarin-specific features come after that baseline is stable.

## 2. Window and document model

Each editor window has exactly one active logical document and zero or one folder context.

Normal navigation switches the active document inside the same window. Additional windows support side-by-side work. Tabs are not required for the initial release.

One canonical file may have at most one active Alizarin editing authority. Opening a file already active elsewhere focuses its owner window instead of creating a competing writer.

## 3. Initial baseline scope

### 3.1 Document lifecycle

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

### 3.2 WYSIWYG Markdown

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

Editor UI must not expose controls for constructs the production parse/serialize pipeline cannot preserve safely.

### 3.3 Source Mode

- Edits the same logical Markdown document as WYSIWYG mode.
- Switching modes must not lose content.
- WYSIWYG and Source Mode must never become independent document stores.
- Source Mode state is window-local.

### 3.4 Files sidebar and folder context

The sidebar is collapsed by default and contains Files and Outline.

Files is a lightweight Markdown navigator, not a general-purpose IDE workspace.

Folder-context rules:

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

Outline derives headings from the active document and never stores a second full-document copy.

### 3.5 Find and replace

Baseline editing includes find in current document, previous/next match, replace current match, replace all, and platform-appropriate shortcuts. Search state must not alter Markdown serialization.

### 3.6 Contextual formatting

A floating formatting toolbar may appear for a valid selection. Keep the baseline small: Bold, Italic, Link, Inline code. Formatting routes through editor commands, not separate Markdown manipulation.

### 3.7 Themes and settings

First-party themes:

1. Pure — default
2. Paper
3. Dark
4. Pompon

Initial settings:

- theme
- editor font size
- optional word count display
- sidebar-state persistence

Preferences are application-level unless explicitly documented otherwise.

### 3.8 Export

After Markdown fidelity is proven, baseline export should support HTML and a reliable PDF/print flow where the desktop runtime supports it. Export is derived output and must never mutate source Markdown.

### 3.9 OS integration

Alizarin should register as able to open `.md` and `.markdown`, but should not claim generic `.txt` or intentionally force itself as the default application.

OS open routing:

- already-active canonical file → focus owner;
- otherwise → open in an appropriate editor window;
- never unexpectedly replace unrelated dirty work in the focused window;
- establish an implicit parent folder context when appropriate.

## 4. Default state

First clean launch:

- Pure theme
- one editor window
- untitled document
- sidebar collapsed
- no permanent bottom status bar
- no permanent formatting toolbar
- no account/cloud UI
- editor surface receives focus and visual priority

## 5. Initial non-goals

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

Math, diagrams, advanced export, plugin architecture, publishing, and other extensions require separate approval after the baseline workflow is stable.

## 6. File-safety acceptance criteria

A release candidate is blocked if any of the following occurs:

- a supported fixture loses semantic content after open/edit/save;
- external material modification is silently overwritten;
- Save conflict can be bypassed by stale renderer metadata;
- two windows can own the same canonical file for writing;
- switching/opening/new silently discards dirty content;
- failed Save/Save As appears successful;
- a stale async operation replaces a newer document;
- relative image/link paths are rewritten into machine-specific absolute paths;
- Chinese IME composition duplicates, drops, or prematurely commits characters;
- undo/redo corrupts composition or document state.

## 7. UX acceptance criteria

- Pure remains the default theme.
- Default editor canvas is `#FFFFFF`.
- Sidebar is collapsed by default.
- Accent color is a precise state/brand signal, not a large decorative fill.
- No permanent bottom status bar.
- Titlebar stays minimal.
- Formatting UI remains contextual.
- File navigation feels like document navigation, not project management.
- Every editor window uses the same Alizarin visual language.

## 8. Success definition

The initial Alizarin baseline is successful when it can be trusted as a daily local Markdown editor: editing feels natural, file transitions are predictable, Markdown is preserved, conflicts are safe, Chinese input works well, and ordinary writing does not require understanding the application’s internal model.
