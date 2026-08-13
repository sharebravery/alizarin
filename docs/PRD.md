# Alizarin — Product Requirements Document

Status: **Approved for v0.1 implementation**  
Product: **Alizarin**  
Design reference: `designs/alizarin/Alizarin Prototype v5.html`

## 1. Product definition

Alizarin is a local-first, Markdown-first desktop editor focused on a quiet, polished writing experience.

The core experience is deliberately simple:

> Open → write → save.

Markdown files remain ordinary `.md` files on disk. Alizarin must not require an account, proprietary document format, cloud service, or backend to perform its core job.

Alizarin is a document editor, not a single-window utility. The application may run as one OS application instance while supporting multiple independent editor windows at the same time.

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
- Multiple windows must not weaken file authorization or conflict protection.

Autosave is **not required for v0.1**. `Cmd/Ctrl + S` is the primary save action. Autosave may be evaluated later after conflict handling is proven safe.

### 3.5 Chinese input is a release requirement

Chinese pinyin IME composition, undo/redo, selection, punctuation, and Chinese/English mixed editing are not secondary polish. Regressions here block release.

### 3.6 Multi-window is normal document behavior

v0.1 must support one application process with multiple BrowserWindows.

- Each window owns its own active editor/document state.
- Multiple different Markdown documents may be open in different windows simultaneously.
- Opening a canonical file that is already open in another Alizarin window should focus the existing window rather than silently create two competing editors for the same file.
- Closing one window must not close unrelated document windows.
- App-global preferences may be shared across windows, but document/selection/history/dirty state is window-local.

The current early implementation's single `BrowserWindow` variable is temporary implementation debt, not a product constraint.

## 4. v0.1 scope

### 4.1 Document lifecycle

Must support:

- create a new Markdown document;
- create an additional editor window without quitting/restarting the application;
- open a local `.md` or `.markdown` file;
- open a local folder as a lightweight file context;
- edit Markdown in live/WYSIWYG mode;
- save to the current file;
- Save As for a new/untitled document;
- keep independent active documents in multiple windows;
- detect a material external change before overwriting an already-open file;
- surface dirty/saving/error state without a permanent status bar.

The normal application model is **single application instance, multiple windows**, not single window.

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

### 4.4 Sidebar

The sidebar is optional and **collapsed by default on first run**.

It contains two views:

- Files
- Outline

Required v0.1 behavior:

- toggle sidebar with the titlebar control or `Cmd/Ctrl + Shift + L`;
- show Markdown files for the folder/context associated with that window;
- indicate the active file with the approved accent-rule language;
- derive Outline from that window's active document headings;
- clicking an outline item navigates to the heading;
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

When the OS asks an already-running Alizarin application to open a Markdown file, Alizarin should route that request into an appropriate document window. If that canonical file is already open, focus the existing window.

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

The user may create additional windows immediately. Multiple windows are not an advanced mode.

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
- tabs as a replacement for the required multi-window model;
- global search/command palette unless a later phase explicitly promotes it;
- Mermaid, Math, linting, broken-link analysis, or frontmatter UI unless separately approved.

## 7. Core user flows

### Flow A — edit an existing Markdown file

1. Open Alizarin.
2. Open a `.md`/`.markdown` file.
3. Document appears in live/WYSIWYG mode.
4. User edits using keyboard and normal Markdown semantics.
5. User presses `Cmd/Ctrl + S`.
6. Save succeeds without changing semantic content beyond the editor's documented Markdown canonicalization rules.

### Flow B — create a new file

1. Create New Document.
2. Write content.
3. Press Save.
4. Choose a `.md` destination.
5. Continue editing the saved file.

### Flow C — work with multiple documents

1. Keep one document open in the first window.
2. Create another Alizarin window or open another Markdown file through the OS/application.
3. Edit the second document independently.
4. Saving, undo history, selection, dirty state and conflicts remain independent per window.
5. Closing one window leaves unrelated windows intact.

### Flow D — work inside a folder

1. Open Folder.
2. Sidebar may be expanded by the user.
3. Files view lists relevant Markdown files for that window/context.
4. Select a file and edit it.
5. Switch to Outline to navigate headings.

### Flow E — inspect/edit raw Markdown

1. Open a document.
2. Press `Cmd/Ctrl + /`.
3. Edit in Source Mode.
4. Switch back.
5. No content is lost or semantically corrupted.

### Flow F — open from the operating system

1. User opens a registered `.md`/`.markdown` file from Finder/Explorer/the desktop shell.
2. Alizarin launches or receives the open request in its existing application instance.
3. The file opens in an appropriate editor window.
4. If the same canonical file is already open, its existing window is focused instead of creating a competing editor.

## 8. File-safety acceptance criteria

A v0.1 release candidate is blocked if any of the following occurs:

- opening and saving a supported fixture loses content;
- code fences, URLs, list structure, table structure, image paths, or headings are materially changed unexpectedly;
- the app silently overwrites a file that changed externally after it was opened;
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
- every editor window follows the same Alizarin visual language;
- prototype-only review controls must never ship.

See `docs/DESIGN_HANDOFF.md` and `designs/alizarin/`.

## 10. Success definition for v0.1

Alizarin v0.1 is successful when a user can reliably use it as a daily local Markdown editor for ordinary technical writing, including working with several documents in parallel, without needing to think about the editor's internal model.

The release is not judged by feature count. It is judged by:

1. editing feel;
2. Markdown fidelity;
3. file safety;
4. multi-window document workflow;
5. Chinese IME quality;
6. visual polish;
7. low interface friction.
