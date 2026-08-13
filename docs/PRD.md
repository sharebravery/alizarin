# Alizarin — Product Requirements Document

Status: **Approved for v0.1 implementation**  
Product: **Alizarin**  
Design reference: `designs/alizarin/Alizarin Prototype v5.html`

## 1. Product definition

Alizarin is a local-first, Markdown-first desktop editor focused on a quiet, polished writing experience.

The core experience is deliberately simple:

> Open → write → save.

Markdown files remain ordinary `.md` files on disk. Alizarin must not require an account, proprietary document format, cloud service, or backend to perform its core job.

Alizarin uses a **single application instance with a Typora-style hybrid document model**: a window edits one active document at a time, its Files sidebar provides fast switching among Markdown files in that window's folder context, and additional windows are available when the user wants documents or folders open side by side.

The product goal is not to reproduce every feature of a knowledge-management tool or IDE. The goal is to make everyday Markdown writing feel fast, safe, visually refined, and native to a desktop writing workflow.

## 2. Primary users

Alizarin is primarily for:

- developers writing README files, technical notes, documentation, and articles;
- technical writers and bloggers who prefer Markdown as the durable source format;
- users who want Typora-style live editing without turning their editor into a database, workspace platform, or AI application;
- Chinese-language users for whom IME quality and Chinese/English mixed typography are first-class requirements.

## 3. Product principles

### 3.1 Markdown is the source of truth

- The persisted document is Markdown text.
- Do not introduce a proprietary block JSON document format as the permanent source of truth.
- WYSIWYG state is an editing representation, not a replacement file format.

### 3.2 Local-first by default

- Core writing must work offline.
- No account is required.
- No cloud backend is required.
- User files stay on the local filesystem unless a future user-initiated feature explicitly says otherwise.

### 3.3 The document is the application

The default writing state should minimize application chrome. The user should perceive the document first and the software second.

### 3.4 File safety outranks convenience

Alizarin must never silently damage or overwrite user content.

- Saving must be explicit and reliable in v0.1.
- External file changes must not be silently overwritten.
- Markdown round-trip behavior must be tested with real fixtures.
- A failed save must be visible and recoverable.
- Switching files or windows must never discard a dirty document silently.
- Multiple windows must not weaken file authorization or conflict protection.

Autosave is **not required for v0.1**. `Cmd/Ctrl + S` is the primary save action. Autosave may be evaluated later after conflict handling is proven safe.

### 3.5 Chinese input is a release requirement

Chinese pinyin IME composition, undo/redo, selection, punctuation, and Chinese/English mixed editing are not secondary polish. Regressions here block release.

### 3.6 Window, document and folder-context model

v0.1 uses **one application instance with multiple BrowserWindows when useful**, but it does not force one file per window.

Each editor window has:

- exactly one active Markdown document/editor at a time;
- zero or one folder context used by the Files sidebar;
- window-local selection, undo/redo history, dirty/save/error state and Source Mode state.

Normal interaction:

- clicking another file in the Files sidebar switches the **active document in the same window** after the dirty-document guard succeeds;
- **Open File** normally opens/replaces the active document in the current window after the dirty-document guard succeeds;
- **Open in New Window** explicitly opens a sidebar file in another Alizarin window;
- **New Window** creates another independent editor window;
- OS-originated file opens should not unexpectedly replace work in the currently focused editor window; they should route to an existing owner window for that file or an appropriate new window.

One canonical file should have at most one active Alizarin editing authority in v0.1. If the same canonical file is already active in another window, Alizarin focuses that window instead of creating a competing editor.

The current early implementation's single `BrowserWindow` variable is temporary implementation debt, not a product constraint.

## 4. v0.1 scope

### 4.1 Document lifecycle

Must support:

- create a new Markdown document;
- create an additional editor window without quitting/restarting the application;
- open a local `.md` or `.markdown` file;
- open a local folder as a lightweight file context;
- switch among Markdown files in the current window's folder context;
- explicitly open a file in a new window;
- edit Markdown in live/WYSIWYG mode;
- save to the current file;
- Save As for a new/untitled document;
- detect a material external change before overwriting an already-open file;
- surface dirty/saving/error state without a permanent status bar.

The normal model is **one active document per window plus sidebar file switching**, with multi-window available for parallel work. Tabs are not required for v0.1.

### 4.2 WYSIWYG Markdown editing

The editor must support the baseline Markdown constructs represented in the approved prototype and test fixtures:

- paragraphs;
- H1–H6;
- bold and italic;
- strikethrough where supported by the Markdown pipeline;
- inline code;
- fenced code blocks;
- links;
- images using Markdown-compatible paths/URLs;
- blockquotes;
- ordered and unordered lists;
- task lists;
- tables;
- horizontal rules.

The UI must not expose unsupported formatting controls merely because a generic rich-text component offers them.

### 4.3 Source Mode

- Source Mode edits the same Markdown document as the WYSIWYG view in that window.
- Toggle via `Cmd/Ctrl + /` and the application overflow/menu command.
- Source Mode is not a permanently visible toolbar button.
- Switching modes must not lose content.
- Source Mode state is window-local.

### 4.4 Sidebar and folder context

The sidebar is optional and **collapsed by default on first run**.

It contains two views:

- Files
- Outline

The Files view is a lightweight folder navigator, not a recent-files list.

Folder-context rules:

1. **Open Folder** explicitly sets that window's folder context to the selected folder.
2. Opening a single file when the window has no explicit folder context sets the file's parent directory as the initial folder context.
3. If the current window already has an explicit folder context and a selected file is inside it, keep that context instead of shrinking it to the file's immediate parent directory.
4. Saving an untitled document may establish the save destination's parent directory as the folder context when the window does not already have one.
5. A window may have no folder context, for example a fresh untitled document before Save As.

Required v0.1 behavior:

- toggle sidebar with the titlebar control or `Cmd/Ctrl + Shift + L`;
- show `.md` / `.markdown` files and the necessary directory structure for that window's folder context;
- do not turn Files into a general-purpose code/project explorer in v0.1;
- indicate the active file with the approved accent-rule language;
- clicking another Markdown file switches the active document in the same window after the dirty-document guard;
- provide **Open in New Window** for a file when the user wants parallel viewing/editing;
- if a selected canonical file is active in another Alizarin window, focus that window instead of creating a second editing authority;
- derive Outline from that window's active document headings;
- clicking an Outline item navigates to the heading;
- optionally remember the user's last sidebar collapsed/expanded state.

Not required in v0.1:

- file drag/drop reordering;
- rename/move/delete UI;
- multi-root workspaces;
- advanced file conflict management UI.

### 4.5 Selection formatting toolbar

The floating formatting toolbar appears only when a valid text selection exists.

Initial actions should remain small and high-frequency, such as:

- Bold
- Italic
- Link
- Inline code

Do not turn it into a persistent Office-style toolbar.

### 4.6 Settings

Open via `Cmd/Ctrl + ,` and the application menu/overflow command.

v0.1 settings:

- theme: Pure / Paper / Dark / Pompon;
- editor font size;
- optional word count display, off by default;
- remember sidebar state.

Preferences are application-level unless explicitly documented otherwise. Existing windows should not develop contradictory app preferences merely because they are separate renderer instances.

Do not create empty Settings categories for future functionality.

### 4.7 Themes

First-party themes:

1. **Pure** — default. Pure `#FFFFFF` editor canvas.
2. **Paper** — optional warm paper direction preserved from earlier design exploration.
3. **Dark** — dark writing theme.
4. **Pompon** — bright yellow accent theme defined by the v5 brand system.

Theme behavior and tokens are defined in `designs/alizarin/tokens.md`.

### 4.8 OS file opening and associations

v0.1 packaging should register Alizarin as an application capable of opening:

- `.md`
- `.markdown`

Do **not** register or take ownership of generic `.txt` files in v0.1.

Installation must not intentionally force Alizarin to become the user's default Markdown handler. The OS/user remains in control of the default application choice.

When the OS asks Alizarin to open a Markdown file:

- if that canonical file is already active, focus its existing Alizarin window;
- otherwise open it in an appropriate new editor window rather than unexpectedly replacing unrelated unsaved work in the currently focused window;
- initialize that new window's folder context from the file's parent directory unless a stronger explicit context applies.

## 5. Default application state

On first run / first clean launch:

- Pure theme;
- one initial editor window;
- sidebar collapsed;
- no permanent status bar;
- no permanent formatting toolbar;
- no permanent Source Mode toggle;
- no account/cloud UI;
- document surface receives visual priority.

The user may create additional windows immediately. Multiple windows are normal desktop behavior, but ordinary file navigation should remain efficient inside one window through the Files sidebar.

When an existing preference has been intentionally persisted, the app may restore that preference unless it conflicts with a safety requirement.

## 6. Explicit non-goals for v0.1

Do **not** implement:

- accounts or authentication;
- cloud sync;
- collaboration or comments;
- mobile or web versions;
- AI Chat, Agent, generation, or autocomplete;
- Git GUI;
- graph view, backlinks, database views, or canvas;
- CMS publishing;
- plugin marketplace or third-party JavaScript plugin runtime;
- custom sync service;
- full workspace/project management;
- multi-root workspaces;
- tabs as a replacement for the approved window + sidebar model;
- global search/command palette unless a later phase explicitly promotes it;
- Mermaid, Math, linting, broken-link analysis, or frontmatter UI unless separately approved.

## 7. Core user flows

### Flow A — edit an existing Markdown file

1. Open Alizarin.
2. Open a `.md`/`.markdown` file.
3. Document appears in live/WYSIWYG mode.
4. Its parent directory becomes the folder context if no stronger explicit context exists.
5. User edits using keyboard and normal Markdown semantics.
6. User presses `Cmd/Ctrl + S`.
7. Save succeeds without changing semantic content beyond the editor's documented Markdown canonicalization rules.

### Flow B — create a new file

1. Create New Document.
2. Write content.
3. Press Save.
4. Choose a `.md` destination.
5. Continue editing the saved file.
6. If the window had no folder context, use the destination's parent directory as its context.

### Flow C — navigate files in one window

1. Open a Markdown file or folder.
2. Expand Files in the sidebar.
3. Select another Markdown file in that folder context.
4. Resolve any dirty-document decision for the current document.
5. The selected file becomes the active document in the **same window**.
6. Sidebar context remains stable.

### Flow D — work with documents side by side

1. Keep one document active in the first window.
2. Choose **Open in New Window** for another file, or use **New Window** and open a document there.
3. Edit the windows independently.
4. Saving, selection, undo history, dirty state and conflicts remain independent per active document/window.
5. Closing one window leaves unrelated windows intact.

### Flow E — work inside an explicitly opened folder

1. Open Folder.
2. That folder becomes the window's explicit folder context.
3. Files lists relevant Markdown files under that context.
4. Selecting files changes the active document without changing the explicit root.
5. Switch to Outline to navigate the current document's headings.

### Flow F — inspect/edit raw Markdown

1. Open a document.
2. Press `Cmd/Ctrl + /`.
3. Edit in Source Mode.
4. Switch back.
5. No content is lost or semantically corrupted.

### Flow G — open from the operating system

1. User opens a registered `.md`/`.markdown` file from Finder/Explorer/the desktop shell.
2. Alizarin launches or receives the request in its existing application instance.
3. If the file is already active, focus its existing window.
4. Otherwise open it in an appropriate new editor window with its parent directory as the initial folder context.

## 8. File-safety acceptance criteria

A v0.1 release candidate is blocked if any of the following occurs:

- opening and saving a supported fixture loses content;
- code fences, URLs, list structure, table structure, image paths, or headings are materially changed unexpectedly;
- the app silently overwrites a file that changed externally after it was opened;
- switching files silently discards dirty content;
- two Alizarin windows can unknowingly create competing write authority for the same canonical file;
- a failed save is presented as successful;
- an unrelated renderer window can write to another window's authorized file session;
- Chinese IME composition produces duplicated, dropped, or prematurely committed characters;
- undo/redo corrupts composition or document state.

Canonical formatting changes may be acceptable only when documented and proven semantically safe.

## 9. UX acceptance criteria

Implementation must follow the approved design handoff:

- Pure is the default theme;
- default canvas is `#FFFFFF`;
- sidebar is collapsed by default;
- accent color is a state signal, not a large decorative fill;
- no permanent bottom status bar;
- titlebar remains minimal;
- floating formatting UI appears only contextually;
- sidebar file switching feels like lightweight document navigation, not an IDE workspace;
- every editor window follows the same Alizarin visual language;
- prototype-only review controls must never ship.

See `docs/DESIGN_HANDOFF.md` and `designs/alizarin/`.

## 10. Success definition for v0.1

Alizarin v0.1 is successful when a user can reliably use it as a daily local Markdown editor for ordinary technical writing: quickly switch nearby files in one window, open another window when parallel work is useful, and never have to think about the editor's internal model.

The release is not judged by feature count. It is judged by:

1. editing feel;
2. Markdown fidelity;
3. file safety;
4. window + sidebar document workflow;
5. Chinese IME quality;
6. visual polish;
7. low interface friction.
