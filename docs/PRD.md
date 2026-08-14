# Alizarin — Product Requirements Document

Status: **Approved product baseline for the Tauri rewrite**

Alizarin is a local-first, Markdown-first desktop editor for quiet, reliable daily writing.

The product model is simple:

> open a Markdown file, start writing, and forget the editor is there.

Alizarin is closer to Typora than to Notion, an IDE, a CMS, or a block workspace.

## 1. Product principles

1. **Open and write.** A new or opened document should be ready for typing immediately with no setup, mode choice, workspace ceremony, or onboarding required.
2. **The document is the product.** Application chrome and editing controls recede until they are actually needed.
3. **Progressive disclosure.** Formatting/navigation controls appear only in relevant context; hidden capability must not create constant visual or cognitive load.
4. **Markdown remains ordinary files.** `.md` / `.markdown` files stay readable and editable outside Alizarin.
5. **One logical document.** WYSIWYG and Source Mode are representations of the same Markdown document, never parallel stores.
6. **File safety outranks convenience.** Dirty content, external changes, stale async work, and duplicate writers must never cause silent loss.
7. **Editing must feel native.** Chinese pinyin IME, selection, undo/redo, punctuation, paste, keyboard navigation, and mixed Chinese/English editing are release requirements.
8. **Do less by default.** Features that add permanent controls, concepts, panels, block handles, command surfaces, or configuration require clear user value.

The first release goal is not “a feature-rich Markdown platform.” It is a trustworthy writing surface with excellent everyday Markdown behavior.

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

The WYSIWYG surface is built with `@milkdown/kit` + Milkdown/ProseMirror and Alizarin-owned UI/interaction. Crepe is not the final product UI layer.

Editing behavior rules:

- ordinary typing needs no visible editing controls;
- Markdown syntax and standard shortcuts remain first-class input paths;
- a compact selection toolbar may appear only for a meaningful text selection;
- link editing may use a contextual popover;
- task-list checkboxes remain directly interactive;
- table controls appear only while a table is active and remain visually restrained;
- no permanent rich-text toolbar;
- no default block drag handle or always-visible `+` control;
- no slash-command menu in the baseline unless later usability testing proves it is needed;
- editor UI must not expose constructs the production parse/serialize pipeline cannot preserve safely.

### 3.3 Source Mode

- Edits the same logical Markdown document as WYSIWYG mode.
- Switching modes must not lose content.
- WYSIWYG and Source Mode must never become independent document stores.
- Source Mode state is window-local.
- Source Mode is an explicit secondary capability, not a choice the user must make before writing.

### 3.4 Files sidebar and folder context

The sidebar is collapsed by default and contains Files and Outline.

Files is a lightweight Markdown navigator, not a project-management or IDE workspace.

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

For a meaningful text selection, Alizarin may show one small floating toolbar with only high-frequency actions:

- Bold
- Italic
- Link
- Inline code

Formatting routes through Milkdown commands. The toolbar is hidden at rest and must never become a permanent formatting strip.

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

The first-run experience does not ask the user to configure these before writing.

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
- editor focused and ready for typing
- sidebar collapsed
- no startup dialog or workspace chooser
- no permanent bottom status bar
- no permanent formatting toolbar
- no block handles or persistent insertion controls
- no account/cloud UI
- editor surface receives visual priority

The user should be able to launch Alizarin and type immediately.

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
- Notion-style persistent block controls
- baseline slash-command palette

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

## 8. Success definition

The initial Alizarin baseline is successful when a user can open it and simply write: the editing surface feels calm and natural, useful controls appear only when needed, file transitions are predictable, Markdown is preserved, conflicts are safe, and ordinary writing requires no understanding of the application's internal model.
