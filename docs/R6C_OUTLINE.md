# Alizarin — R6C Outline

Status: **Binding R6C Plan / Design Gate; implementation approved**

This document refines `R6_FOLDER_SIDEBAR.md §8 / §11` for R6C only. It does not change R6 product scope, document lifecycle, file safety, FolderContext, UI Foundation, or R7 Source Mode.

## 1. Goal

Add a quiet Outline tab derived directly from the active ProseMirror document:

```text
active ProseMirror document
→ heading projection
→ Outline list
→ click heading
→ editor selection/scroll/focus
```

R6C must not parse Markdown again and must not create a document mirror.

## 2. Editor boundary

Add a separate editor-facing `OutlinePort` under `src/editor/`.

Do **not** add Outline methods to `DocumentPort`; lifecycle/file code has no reason to know about headings.

Conceptual public types:

```ts
export type OutlineItem = {
  level: 1 | 2 | 3 | 4 | 5 | 6
  text: string
  position: number
}

export interface OutlinePort {
  getItems(): readonly OutlineItem[]
  onChange(listener: (items: readonly OutlineItem[]) => void): Unsubscribe
  navigateTo(position: number): EditorResult
}
```

Rules:

- `OutlinePort` is presentation/navigation only;
- no Markdown string leaves the editor through this port;
- no ProseMirror `Node`, `EditorState`, `EditorView`, transaction, schema type, or DOM node crosses into React business components;
- Milkdown/ProseMirror imports remain under `src/editor/`;
- no new global store or service layer.

## 3. ProseMirror-derived outline

Implement one first-party ProseMirror plugin through the existing centralized `createEditor()` path.

The plugin/project-owned adapter reads the live ProseMirror document directly:

- traverse `view.state.doc` / the current ProseMirror document;
- include only heading nodes with level 1–6;
- derive text from the heading node's `textContent`, trimmed for presentation;
- for an empty heading, use the quiet presentation label `Untitled heading` rather than dropping the structural heading;
- `position` is an editor navigation position owned/interpreted by `OutlinePort`, not a renderer file/document identity.

Update semantics:

- publish an initial outline when the editor view is created;
- publish when the ProseMirror document changes;
- do not publish merely for selection/focus/stored-mark-only transactions;
- programmatic whole-document replacement from New/Open/rollback must also refresh the outline;
- do not reuse `DocumentPort.onUserEdit()` as the outline source, because that intentionally suppresses programmatic replacement;
- do not use Milkdown `markdownUpdated`, Markdown serialization, remark, regex heading parsing, DOM heading queries, MutationObserver, timers, or polling.

The outline adapter/subscriber state may survive ProseMirror plugin-view recreation during whole-document replacement; it must be destroyed only with the editor instance.

## 4. Navigation

`OutlinePort.navigateTo(position)` owns heading navigation.

Use supported ProseMirror editor APIs only:

1. read the current `EditorView`;
2. validate the requested position against the current document;
3. create/resolve a text selection at or immediately inside the heading using ProseMirror selection APIs;
4. dispatch the selection transaction with `scrollIntoView()`;
5. focus the editor view.

A stale/invalid position returns an explicit `EditorResult` failure and must not throw into React.

React must not call `querySelector`, `scrollIntoView()` on heading DOM nodes, synthesize editor clicks, or manipulate DOM Selection to implement production navigation.

## 5. React wiring

Expose `OutlinePort` from the existing editor mount alongside, but separate from, `DocumentPort`.

Recommended wiring:

```text
createEditor
→ onReady(DocumentPort)
→ onOutlineReady(OutlinePort)

EditorPane
→ App
→ Sidebar
→ OutlineSidebar
```

Keep the existing `DocumentPort` callback and lifecycle wiring unchanged.

`OutlineSidebar` owns only local presentation state:

- current `OutlineItem[]` snapshot;
- subscription cleanup when the editor/port changes.

Do not put headings, positions, or Outline subscription state in Zustand. Zustand continues to own shared shell UI state such as `sidebarOpen` / `sidebarView` only.

## 6. UI

Use the existing shadcn/Base UI Sidebar foundation and Tailwind CSS v4.

Outline tab:

- render with existing `SidebarMenu` / `SidebarMenuItem` / `SidebarMenuButton` primitives;
- H1–H6 hierarchy is expressed by restrained indentation and typography only;
- no connector lines, badges, drag handles, context menus, permanent toolbar, or extra tree library;
- no headings → quiet `No headings` state;
- clicking a row calls `OutlinePort.navigateTo(position)`;
- after successful navigation focus belongs to the editor/caret, not the sidebar button;
- do not add active/nearest-heading tracking in R6C unless it falls out naturally from an already-required editor signal. It is optional, not an acceptance requirement.

Alizarin semantic tokens remain the visual authority. Do not accept stock dashboard styling from shadcn.

## 7. Scope

In R6C:

- ProseMirror heading projection/subscription;
- `OutlinePort` query/navigation boundary;
- Outline Sidebar rendering;
- click-to-heading scroll/selection/focus;
- targeted tests/E2E.

Out of R6C:

- Markdown parser/serializer for Outline;
- Source Mode / CodeMirror integration;
- document symbols beyond H1–H6;
- outline drag/reorder/edit/rename;
- collapsible outline sections;
- search/filter;
- persisted outline state;
- cross-document outline;
- active-heading scroll spy/polling;
- generic editor command bus;
- new dependencies unless a concrete reviewed blocker requires one.

## 8. Verification

Development/review uses targeted tests only.

Editor tests:

- H1–H6 projection in document order;
- nested heading levels;
- inline marks/links/code inside a heading produce plain presentation text;
- empty heading → `Untitled heading`;
- ordinary paragraph/list/code-block text is excluded;
- user document edit updates outline;
- programmatic `replaceMarkdown()` updates outline;
- selection/focus-only transaction does not emit a new outline;
- destroyed editor/port fails safely and drops subscribers;
- stale navigation position fails explicitly.

UI tests:

- no headings state;
- heading rows and indentation;
- subscription updates without remounting the editor;
- Files ↔ Outline tab switching keeps R6B Files state intact;
- click delegates only to `OutlinePort.navigateTo()`.

Targeted desktop E2E:

```text
real editor document with multiple headings
→ open Outline
→ rows appear in document order
→ click a lower heading
→ editor scrolls to that heading
→ editor owns focus/caret after navigation
```

Do not run full R6 Acceptance in R6C. R6D remains the one phase-level Integration / real-product Acceptance Gate.

## 9. PASS criteria

R6C code review may PASS only when:

- Outline is derived directly from ProseMirror state;
- no Markdown mirror/second parser/DOM-probing production path exists;
- programmatic document replacement refreshes Outline;
- navigation uses supported editor APIs and returns focus to the editor;
- Outline state stays local presentation state and does not expand Zustand/lifecycle authority;
- R6B Files state is not regressed by the Outline implementation;
- no R7/R8 or unrelated editor/UI refactor is introduced.
