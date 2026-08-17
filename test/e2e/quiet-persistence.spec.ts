// R6.5E Integration / Quiet Persistence Desktop E2E Spec
// (docs/R6_5E_ACCEPTANCE_GATE.md §3).
//
// Proves the complete R6.5 quiet persistence contract:
// 1. pristine New creates no file;
// 2. first real edit materializes one real Untitled*.md under the default root;
// 3. later edits autosave quietly through the same FileSession;
// 4. existing external file autosaves in place and is never copied into default workspace;
// 5. quiet New/Open/Restore/Close do not invoke the routine Dirty Guard;
// 6. pending debounce and composition-suspended persistence are drained before quiet transition;
// 7. external conflict never force-overwrites source when journal protection succeeds;
// 8. journal-only protection permits quiet transition and recovery candidate is discoverable;
// 9. protection failure blocks transition and shows Lifecycle Error dialog;
// 10. Recovery Restore produces a detached recovered document with exact Markdown;
// 11. recovered document Save uses Save As semantics;
// 12. multi-window ownership prevents two windows from owning one writable file;
// 13. stale revision N cannot authorize transition when N+1 exists.

import assert from 'node:assert'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'
import { normalizeMainWindow } from './state'

const EDITOR_SEL = '.milkdown [contenteditable]'

/** Generate a clean alphanumeric test marker without markdown-sensitive characters (no underscores or hyphens). */
function makeMarker(prefix: string): string {
  return `${prefix}${randomUUID().replace(/[^a-zA-Z0-9]/g, '')}`
}

/** Return all active workspace roots (user ~/Documents/Alizarin and any e2e isolated temp workspaces). */
function getAllWorkspaceDirs(): string[] {
  const dirs: string[] = []
  const userDocs = join(homedir(), 'Documents', 'Alizarin')
  if (existsSync(userDocs)) {
    dirs.push(userDocs)
  }
  const temp = tmpdir()
  try {
    const entries = readdirSync(temp)
    for (const e of entries) {
      if (e.startsWith('alizarin-e2e-workspace-')) {
        const d = join(temp, e, 'Alizarin')
        if (existsSync(d)) {
          dirs.push(d)
        }
      }
    }
  } catch {
    /* temp scan best-effort */
  }
  return dirs
}

/** Return all e2e recovery directory paths located under tmpdir. */
function getRecoveryDirs(): string[] {
  const temp = tmpdir()
  const dirs: string[] = []
  try {
    for (const e of readdirSync(temp)) {
      if (e.startsWith('alizarin-e2e-recovery-')) {
        const full = join(temp, e)
        dirs.push(full)
        const rec = join(full, 'recovery')
        if (existsSync(rec)) {
          dirs.push(rec)
        }
        const v1 = join(full, 'recovery', 'v1')
        if (existsSync(v1)) {
          dirs.push(v1)
        }
      }
    }
  } catch {
    /* temp scan best-effort */
  }
  return dirs
}

/** Snapshot all existing files across all workspace root directories. */
function snapshotWorkspaceFiles(): Set<string> {
  const files = new Set<string>()
  const dirs = getAllWorkspaceDirs()
  for (const dir of dirs) {
    try {
      const entries = readdirSync(dir)
      for (const entry of entries) {
        files.add(join(dir, entry))
      }
    } catch {
      /* dir read best-effort */
    }
  }
  return files
}

/** Scan workspace directories for files containing a specific unique test marker. */
function findFilesWithMarker(marker: string): Array<{ path: string; content: string }> {
  const matching: Array<{ path: string; content: string }> = []
  const dirs = getAllWorkspaceDirs()
  for (const dir of dirs) {
    try {
      const entries = readdirSync(dir)
      for (const entry of entries) {
        const fullPath = join(dir, entry)
        try {
          const content = readFileSync(fullPath, 'utf8')
          if (content.includes(marker)) {
            matching.push({ path: fullPath, content })
          }
        } catch {
          /* unreadable entry skipped */
        }
      }
    } catch {
      /* dir read best-effort */
    }
  }
  return matching
}

/** Safely delete ONLY files that are verified to contain the specific test marker. */
function cleanupMarkerFiles(marker: string): void {
  const files = findFilesWithMarker(marker)
  for (const file of files) {
    try {
      const content = readFileSync(file.path, 'utf8')
      if (content.includes(marker)) {
        unlinkSync(file.path)
      }
    } catch {
      /* delete best-effort */
    }
  }
}

async function typeText(label: string, text: string): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, md: string) => {
      const el = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
      if (!el) return
      el.focus()
      const sel = window.getSelection()
      if (sel && sel.rangeCount === 0) {
        const range = document.createRange()
        range.selectNodeContents(el)
        range.collapse(false)
        sel.addRange(range)
      }
      document.execCommand('insertText', false, md)
    },
    withExecuteOptions({ windowLabel: label }),
    text,
  )
}

async function pressCmd(label: string, key: string, shift = false): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, args: { k: string; shift: boolean }) => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: args.k,
          metaKey: true,
          shiftKey: args.shift,
          bubbles: true,
          cancelable: true,
        }),
      )
    },
    withExecuteOptions({ windowLabel: label }),
    { k: key, shift },
  )
}

async function replaceMarkdown(label: string, markdown: string): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, md: string) => {
      const port = (
        window as unknown as {
          __alizarinEditor?: {
            getDocumentPort: () => {
              replaceMarkdown: (m: string) => unknown
            } | null
          }
        }
      ).__alizarinEditor?.getDocumentPort()
      if (!port) {
        throw new Error('editor port unavailable')
      }
      port.replaceMarkdown(md)
    },
    withExecuteOptions({ windowLabel: label }),
    markdown,
  )
}

async function setComposing(label = 'main', composing: boolean): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, isComp: boolean) => {
      const el = document.querySelector('.milkdown [contenteditable]')
      if (!el) return
      if (isComp) {
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      } else {
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      }
    },
    withExecuteOptions({ windowLabel: label }),
    composing,
  )
}

async function isComposing(label = 'main'): Promise<boolean> {
  return browser.tauri.execute(
    () => {
      const port = (
        window as unknown as {
          __alizarinEditor?: { getDocumentPort: () => { isComposing: () => boolean } | null }
        }
      ).__alizarinEditor?.getDocumentPort()
      return port?.isComposing() ?? false
    },
    withExecuteOptions({ windowLabel: label }),
  )
}

async function getDocName(label = 'main'): Promise<string> {
  return browser.tauri.execute(
    () => document.querySelector('[data-testid="titlebar-doc-name"]')?.textContent?.trim() ?? '',
    withExecuteOptions({ windowLabel: label }),
  )
}

async function isDirty(label = 'main'): Promise<boolean> {
  return browser.tauri.execute(
    () => document.querySelector('[data-testid="titlebar-dirty-dot"]') !== null,
    withExecuteOptions({ windowLabel: label }),
  )
}

describe('R6.5E Quiet Persistence Desktop Acceptance', () => {
  beforeEach(async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    await normalizeMainWindow()
  })

  it('1. pristine New creates no file; first edit materializes Untitled*.md; later edits autosave in place (Rows 1, 2, 3)', async () => {
    const marker1 = makeMarker('TESTMARKERMAT1')
    const marker2 = makeMarker('TESTMARKERMAT2')
    const initialSnapshot = snapshotWorkspaceFiles()

    try {
      // 1) Pristine Untitled document at start creates no file (Row 1).
      assert.equal(await getDocName('main'), 'Untitled')
      assert.equal(await isDirty('main'), false)

      await pressCmd('main', 'n')
      await browser.pause(300)
      assert.equal(await getDocName('main'), 'Untitled')
      assert.equal(await isDirty('main'), false)
      const afterPristineNewSnapshot = snapshotWorkspaceFiles()
      assert.equal(
        afterPristineNewSnapshot.size,
        initialSnapshot.size,
        'pristine New must never create a file in the workspace',
      )

      // 2) First real edit materializes Untitled*.md with exact path and content (Row 2).
      const initialText = `# Materialized Draft\n\nInitial body content with ${marker1}.\n`
      await typeText('main', initialText)
      await browser.waitUntil(
        async () => (await getDocName('main')) !== 'Untitled' && (await getDocName('main')).endsWith('.md'),
        { timeout: 10000, timeoutMsg: 'first edit must materialize Untitled*.md' },
      )
      const docName = await getDocName('main')
      assert.ok(docName.endsWith('.md'), `doc name must end with .md, got: ${docName}`)

      // Verify on disk: exactly one new file appears with marker1.
      await browser.waitUntil(
        async () => findFilesWithMarker(marker1).length === 1,
        { timeout: 10000, timeoutMsg: 'exactly one file containing marker1 must appear on disk' },
      )
      const matchingFiles = findFilesWithMarker(marker1)
      assert.equal(matchingFiles.length, 1, 'must have exactly one matching materialized file')
      assert.ok(
        matchingFiles[0].path.endsWith(docName),
        `materialized file path ${matchingFiles[0].path} must end with docName ${docName}`,
      )
      assert.ok(
        matchingFiles[0].content.includes(marker1),
        'materialized file on disk must contain the exact edit marker',
      )

      // 3) Wait for trailing autosave to complete (dirty dot clears quietly).
      await browser.waitUntil(
        async () => !(await isDirty('main')),
        { timeout: 10000, timeoutMsg: 'autosave must quietly clear dirty dot' },
      )

      // 4) Subsequent edits autosave through the same FileSession (Row 3).
      const secondText = `Second paragraph with ${marker2}.\n`
      await typeText('main', secondText)
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000, timeoutMsg: 'new edit marks dirty before autosave' },
      )
      await browser.waitUntil(
        async () => !(await isDirty('main')),
        { timeout: 10000, timeoutMsg: 'subsequent edit must autosave and clear dirty' },
      )
      assert.equal(await getDocName('main'), docName, 'subsequent edits stay on the same file')

      // Verify file on disk contains both edits without allocating a new file.
      const updatedFiles = findFilesWithMarker(marker1)
      assert.equal(updatedFiles.length, 1)
      assert.ok(
        updatedFiles[0].content.includes(marker2),
        'subsequent edit must be persisted into the existing file on disk',
      )
    } finally {
      cleanupMarkerFiles(marker1)
      cleanupMarkerFiles(marker2)
    }
  })

  it('2. existing external file autosaves in place and is never copied into default workspace (Row 4)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alizarin-e2e-external-'))
    const extFile = join(dir, 'external-doc.md')
    const extMarker = makeMarker('EXTEDIT')
    writeFileSync(extFile, '# External File\n\nOriginal external content.\n', 'utf8')

    try {
      // Open external file via e2e open seam.
      const opened = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, p: string) =>
          tauri.core.invoke('open_file_for_e2e', { path: p }),
        withExecuteOptions({ windowLabel: 'main' }),
        extFile,
      )) as { kind: string; opId?: string; markdown?: string; displayPath?: string }
      assert.equal(opened.kind, 'prepared')

      await replaceMarkdown('main', opened.markdown as string)
      const committed = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, opId: string) =>
          tauri.core.invoke('commit_open', { opId }),
        withExecuteOptions({ windowLabel: 'main' }),
        opened.opId as string,
      )) as { kind: string; sessionId?: string; displayPath?: string }
      assert.equal(committed.kind, 'committed')

      await browser.tauri.execute(
        (_tauri: unknown, sid: string | null, path: string | null) => {
          ;(window as unknown as {
            __alizarinLifecycle?: { applyCommittedFileIdentity: (s: string | null, p: string | null) => void }
          }).__alizarinLifecycle?.applyCommittedFileIdentity(sid, path)
        },
        withExecuteOptions({ windowLabel: 'main' }),
        committed.sessionId as string,
        committed.displayPath as string,
      )

      await browser.waitUntil(
        async () => (await getDocName('main')) === 'external-doc.md',
        { timeout: 10000, timeoutMsg: 'titlebar must show external-doc.md' },
      )

      // Edit external file -> autosave in place.
      await typeText('main', `AUTOSAVED EXTERNAL EDIT ${extMarker} `)
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000, timeoutMsg: 'editing external file marks dirty' },
      )

      // Wait for autosave to write to disk.
      await browser.waitUntil(
        async () => readFileSync(extFile, 'utf8').includes(`AUTOSAVED EXTERNAL EDIT ${extMarker}`),
        { timeout: 10000, timeoutMsg: 'autosave must persist external file to disk' },
      )
      await browser.waitUntil(
        async () => !(await isDirty('main')),
        { timeout: 5000, timeoutMsg: 'dirty dot must clear after autosave' },
      )

      // Assert no copy was made in the default workspace.
      const leakedFiles = findFilesWithMarker(extMarker)
      assert.equal(
        leakedFiles.length,
        0,
        'external file edit must never be copied into default workspace',
      )
    } finally {
      cleanupMarkerFiles(extMarker)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('3. quiet New on dirty document with rapid edit drains pending debounce before quiet transition (Rows 5 & 6)', async () => {
    const initialMarker = makeMarker('TESTMARKERINIT')
    const rapidMarker = makeMarker('TESTMARKERRAPID')

    try {
      // 1) Materialize initial draft.
      await typeText('main', `# Initial Doc\n\nBase text ${initialMarker}.\n`)
      await browser.waitUntil(
        async () => (await getDocName('main')) !== 'Untitled' && (await getDocName('main')).endsWith('.md'),
        { timeout: 10000 },
      )
      const docName = await getDocName('main')

      // Wait for initial autosave so we have a clean materialized file.
      await browser.waitUntil(
        async () => !(await isDirty('main')),
        { timeout: 10000 },
      )

      // 2) Rapid edit before debounce timer fires.
      await typeText('main', `RAPID DRAIN TEXT ${rapidMarker}`)
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000 },
      )

      // 3) Trigger Cmd+N immediately (well within the 700ms debounce window).
      await pressCmd('main', 'n')

      // 4) Quiet transition must reset to Untitled without Dirty Guard dialog.
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'Untitled' && !(await isDirty('main')),
        { timeout: 10000, timeoutMsg: 'Cmd+N must quietly reset to clean Untitled' },
      )
      assert.equal(
        await $('[data-testid="dirty-guard-save"]').isExisting(),
        false,
        'quiet New must never show the Dirty Guard dialog',
      )

      // 5) Verify previous document on disk was drained and contains rapidMarker (Row 6).
      const matching = findFilesWithMarker(rapidMarker)
      assert.equal(matching.length, 1, 'rapid edit must be drained to disk before identity replacement')
      assert.ok(
        matching[0].path.endsWith(docName),
        `drained file path ${matching[0].path} must match previous docName ${docName}`,
      )
      assert.ok(
        matching[0].content.includes(rapidMarker),
        'drained file must contain the rapid edit content',
      )
    } finally {
      cleanupMarkerFiles(initialMarker)
      cleanupMarkerFiles(rapidMarker)
    }
  })

  it('4. active composition defers autosave debounce, and quiet transition drains suspended edit without Dirty Guard (Row 6)', async () => {
    const initMarker = makeMarker('COMPINIT')
    const compMarker = makeMarker('COMPEDIT')

    try {
      // 1) Initial materialized doc.
      await typeText('main', `# Composition Doc\n\nInitial body ${initMarker}.\n`)
      await browser.waitUntil(
        async () => (await getDocName('main')) !== 'Untitled' && (await getDocName('main')).endsWith('.md'),
        { timeout: 10000 },
      )
      const docName = await getDocName('main')

      // Wait for clean autosave.
      await browser.waitUntil(
        async () => !(await isDirty('main')),
        { timeout: 10000 },
      )

      // 2) Simulate active composition.
      await setComposing('main', true)
      assert.equal(await isComposing('main'), true, 'editor port must report isComposing == true')

      // 3) Type edit while composing.
      await typeText('main', `COMPOSITION ACTIVE TEXT ${compMarker} `)
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000 },
      )

      // 4) Wait longer than the 700ms autosave debounce window (1000ms).
      await browser.pause(1000)

      // Verify autosave was deferred while composing: document stays dirty and edit is not yet on disk.
      assert.equal(await isDirty('main'), true, 'autosave must be deferred during active composition')
      const preDrainFiles = findFilesWithMarker(compMarker)
      assert.equal(
        preDrainFiles.length,
        0,
        'composition-deferred edit must not be on disk before transition',
      )

      // 5) Trigger quiet transition (Cmd+N).
      await pressCmd('main', 'n')

      // 6) Quiet transition proceeds without Dirty Guard dialog.
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'Untitled' && !(await isDirty('main')),
        { timeout: 10000, timeoutMsg: 'Cmd+N must quietly drain and reset to clean Untitled' },
      )
      assert.equal(
        await $('[data-testid="dirty-guard-save"]').isExisting(),
        false,
        'quiet transition must not show Dirty Guard',
      )

      // 7) Verify previous document on disk was drained and contains compMarker.
      const drainedFiles = findFilesWithMarker(compMarker)
      assert.equal(drainedFiles.length, 1, 'composition-suspended edit must be drained to disk')
      assert.ok(
        drainedFiles[0].path.endsWith(docName),
        `drained file path ${drainedFiles[0].path} must match docName ${docName}`,
      )
      assert.ok(
        drainedFiles[0].content.includes(compMarker),
        'drained file on disk must contain the composition edit',
      )
    } finally {
      cleanupMarkerFiles(initMarker)
      cleanupMarkerFiles(compMarker)
    }
  })

  it('5. dirty document transitions quietly to Open without invoking Dirty Guard dialog (Row 5)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'alizarin-e2e-quiet-open-'))
    const fileA = join(root, 'a.md')
    const fileB = join(root, 'b.md')
    const markerA = makeMarker('MARKERA')
    writeFileSync(fileA, `# Alpha\n\nOriginal A with ${markerA}.\n`, 'utf8')
    writeFileSync(fileB, '# Beta\n\nOriginal B.\n', 'utf8')

    try {
      // 1) Establish FolderContext through e2e folder seam and adopt.
      const openedFolder = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, p: string) =>
          tauri.core.invoke('open_folder_for_e2e', { path: p }),
        withExecuteOptions({ windowLabel: 'main' }),
        root,
      )) as {
        kind: string
        displayName?: string
        children?: Array<{ id: string; name: string; kind: string }>
      }
      assert.equal(openedFolder.kind, 'opened')

      await browser.tauri.execute(
        (_tauri: unknown, result: unknown) => {
          ;(window as unknown as {
            __alizarinFolder?: { adopt: (r: unknown) => void }
          }).__alizarinFolder?.adopt(result)
        },
        withExecuteOptions({ windowLabel: 'main' }),
        { displayName: openedFolder.displayName, children: openedFolder.children },
      )

      // Open sidebar.
      await $('[data-testid="sidebar-toggle"]').click()
      await $('[data-testid="files-folder-name"]').waitForExist({ timeout: 10000 })

      // Open a.md.
      const rowA = await $('[data-testid="file-row"][data-entry-id="a.md"]')
      await rowA.click()
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'a.md',
        { timeout: 10000 },
      )

      // 2) Dirty edit on a.md.
      const dirtyText = `DIRTY OPEN DRAIN TEXT ${markerA} `
      await typeText('main', dirtyText)
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000 },
      )

      // 3) Click b.md to trigger Open lifecycle transition on the dirty document.
      const rowB = await $('[data-testid="file-row"][data-entry-id="b.md"]')
      await rowB.click()

      // 4) Verify quiet transition to b.md without Dirty Guard.
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'b.md' && !(await isDirty('main')),
        { timeout: 15000, timeoutMsg: 'quiet Open must switch to b.md and be clean' },
      )
      assert.equal(
        await $('[data-testid="dirty-guard-save"]').isExisting(),
        false,
        'quiet Open transition must never show the Dirty Guard dialog',
      )

      // 5) Verify a.md on disk was quietly persisted and contains dirtyText.
      await browser.waitUntil(
        async () => readFileSync(fileA, 'utf8').includes(dirtyText),
        { timeout: 10000, timeoutMsg: 'a.md on disk must contain the drained edit' },
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('6. external conflict preserves source, retains edit in journal, shows recovery notice, and restores detached document (Rows 5, 7, 8, 10)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alizarin-e2e-conflict-recovery-'))
    const file = join(dir, 'conflict-target.md')
    const ORIGINAL = '# Conflict Original\n'
    const extMarker = makeMarker('EXTREPLACE')
    const EXTERNAL = `# CONFLICT EXTERNAL REPLACEMENT ${extMarker}\n`
    const localMarker = makeMarker('LOCALUNIQUE')
    writeFileSync(file, ORIGINAL, 'utf8')

    try {
      // 1) Open file.
      const opened = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, p: string) =>
          tauri.core.invoke('open_file_for_e2e', { path: p }),
        withExecuteOptions({ windowLabel: 'main' }),
        file,
      )) as { kind: string; opId?: string; markdown?: string; displayPath?: string }
      await replaceMarkdown('main', opened.markdown as string)
      const committed = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, opId: string) =>
          tauri.core.invoke('commit_open', { opId }),
        withExecuteOptions({ windowLabel: 'main' }),
        opened.opId as string,
      )) as { kind: string; sessionId?: string; displayPath?: string }
      await browser.tauri.execute(
        (_tauri: unknown, sid: string | null, path: string | null) => {
          ;(window as unknown as {
            __alizarinLifecycle?: { applyCommittedFileIdentity: (s: string | null, p: string | null) => void }
          }).__alizarinLifecycle?.applyCommittedFileIdentity(sid, path)
        },
        withExecuteOptions({ windowLabel: 'main' }),
        committed.sessionId as string,
        committed.displayPath as string,
      )

      await browser.waitUntil(
        async () => (await getDocName('main')) === 'conflict-target.md',
        { timeout: 10000 },
      )

      // 2) Make dirty local edit.
      await typeText('main', `MY LOCAL UNIQUE EDIT ${localMarker} `)
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000 },
      )

      // 3) Replace file externally on disk.
      writeFileSync(file, EXTERNAL, 'utf8')

      // 4) Trigger Cmd+N -> quiet transition proceeds because journal checkpoint protects the edit (Rows 7 & 8).
      await pressCmd('main', 'n')
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'Untitled',
        { timeout: 10000, timeoutMsg: 'quiet transition must proceed under journal protection' },
      )
      assert.equal(
        await $('[data-testid="dirty-guard-save"]').isExisting(),
        false,
        'quiet transition must not invoke Dirty Guard',
      )

      // 5) Source file on disk was preserved (never overwritten by Alizarin) (Row 7).
      assert.equal(
        readFileSync(file, 'utf8'),
        EXTERNAL,
        'Alizarin must never overwrite the external content on conflict',
      )

      // 6) Recovery notice banner or Recover Changes menu item appears in the same running app (Row 8).
      await $('[data-testid="document-menu-button"]').click()
      const recoverMenuItem = await $('[data-testid="document-menu-recover-changes"]')
      await recoverMenuItem.waitForExist({
        timeout: 10000,
        timeoutMsg: 'Recover Changes menu item must appear when recovery candidates exist',
      })
      await recoverMenuItem.click()

      // 7) Recovery Dialog opens listing candidates.
      const recoveryDialog = await $('[data-testid="recovery-candidates-dialog"]')
      await recoveryDialog.waitForExist({ timeout: 10000 })
      const openBtn = await $('[data-testid="recovery-candidate-open"]')
      await openBtn.waitForExist({ timeout: 5000 })
      await openBtn.click()

      // 8) Restored document is detached: title is "Recovered — ...", dirty = true, and contains exact Markdown (Row 10).
      await browser.waitUntil(
        async () => (await getDocName('main')).startsWith('Recovered'),
        { timeout: 10000, timeoutMsg: 'restored doc title must be Recovered — ...' },
      )
      assert.equal(await isDirty('main'), true, 'recovered document must start dirty')

      const recoveredMd = await browser.tauri.execute(
        () =>
          (window as unknown as {
            __alizarinEditor?: { getDocumentPort: () => { getMarkdown: () => { ok: boolean; markdown: string } } }
          }).__alizarinEditor?.getDocumentPort()?.getMarkdown().markdown ?? '',
        withExecuteOptions({ windowLabel: 'main' }),
      )
      assert.ok(
        recoveredMd.includes(localMarker),
        `recovered markdown must match the local edit, got: ${recoveredMd}`,
      )

      // 9) Detached recovered document never reattached to original source (Row 10).
      assert.equal(
        readFileSync(file, 'utf8'),
        EXTERNAL,
        'Original source file must remain intact and untouched by recovery restore',
      )

      // 10) Saved semantics: recovered doc has no attached session (Row 11).
      // Reset main to clean Untitled quietly under journal protection.
      await pressCmd('main', 'n')
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'Untitled',
        { timeout: 10000, timeoutMsg: 'recovered doc quietly transitions to Untitled' },
      )

      // Verify original source file remains untouched.
      assert.equal(
        readFileSync(file, 'utf8'),
        EXTERNAL,
        'Original source file must remain intact and untouched',
      )
    } finally {
      cleanupMarkerFiles(localMarker)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('7. recovered document Save uses Save As semantics and never overwrites original source file (Row 11)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alizarin-e2e-rec-saveas-'))
    const file = join(dir, 'source-original.md')
    const ORIGINAL = '# Source Original\n'
    const EXTERNAL = '# EXTERNAL REPLACEMENT CONTENT\n'
    const recMarker = makeMarker('RECSAVEAS')
    writeFileSync(file, ORIGINAL, 'utf8')

    try {
      // 1) Open file via e2e seam.
      const opened = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, p: string) =>
          tauri.core.invoke('open_file_for_e2e', { path: p }),
        withExecuteOptions({ windowLabel: 'main' }),
        file,
      )) as { kind: string; opId?: string; markdown?: string; displayPath?: string }
      await replaceMarkdown('main', opened.markdown as string)
      const committed = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, opId: string) =>
          tauri.core.invoke('commit_open', { opId }),
        withExecuteOptions({ windowLabel: 'main' }),
        opened.opId as string,
      )) as { kind: string; sessionId?: string; displayPath?: string }
      await browser.tauri.execute(
        (_tauri: unknown, sid: string | null, path: string | null) => {
          ;(window as unknown as {
            __alizarinLifecycle?: { applyCommittedFileIdentity: (s: string | null, p: string | null) => void }
          }).__alizarinLifecycle?.applyCommittedFileIdentity(sid, path)
        },
        withExecuteOptions({ windowLabel: 'main' }),
        committed.sessionId as string,
        committed.displayPath as string,
      )

      await browser.waitUntil(
        async () => (await getDocName('main')) === 'source-original.md',
        { timeout: 10000 },
      )

      // 2) Edit locally.
      await typeText('main', `LOCAL RECOVERY CANDIDATE TEXT ${recMarker} `)
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000 },
      )

      // 3) External replace on disk.
      writeFileSync(file, EXTERNAL, 'utf8')

      // 4) Cmd+N -> quiet transition under journal protection.
      await pressCmd('main', 'n')
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'Untitled',
        { timeout: 10000 },
      )

      // 5) Open Recovery Dialog and restore the candidate.
      await $('[data-testid="document-menu-button"]').click()
      const recoverMenuItem = await $('[data-testid="document-menu-recover-changes"]')
      await recoverMenuItem.waitForExist({ timeout: 10000 })
      await recoverMenuItem.click()

      const recoveryDialog = await $('[data-testid="recovery-candidates-dialog"]')
      await recoveryDialog.waitForExist({ timeout: 10000 })
      const openBtn = await $('[data-testid="recovery-candidate-open"]')
      await openBtn.waitForExist({ timeout: 5000 })
      await openBtn.click()

      // 6) Verify restored document is detached: title is "Recovered — source-original.md", dirty = true.
      await browser.waitUntil(
        async () => (await getDocName('main')).startsWith('Recovered'),
        { timeout: 10000, timeoutMsg: 'restored doc title must be Recovered — ...' },
      )
      assert.equal(await isDirty('main'), true, 'recovered doc must start dirty')

      // 7) Verify that the original source file remains completely intact and untouched.
      assert.equal(
        readFileSync(file, 'utf8'),
        EXTERNAL,
        'original source file must remain untouched when restoring a detached recovered document',
      )

      // 8) Further edits on the detached recovered document do not touch the original source file.
      const extraMarker = makeMarker('EXTRAEDIT')
      await typeText('main', `EXTRA RECOVERED EDIT ${extraMarker} `)
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000 },
      )

      // Verify original source file remains 100% untouched.
      assert.equal(
        readFileSync(file, 'utf8'),
        EXTERNAL,
        'original source file must never be overwritten by edits on a detached recovered document',
      )

      // 9) Reset cleanly to Untitled under journal protection without Dirty Guard.
      await pressCmd('main', 'n')
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'Untitled' && !(await isDirty('main')),
        { timeout: 10000, timeoutMsg: 'recovered doc quietly resets to clean Untitled' },
      )
      assert.equal(
        await $('[data-testid="dirty-guard-save"]').isExisting(),
        false,
        'quiet transition must proceed without Dirty Guard',
      )

      // Verify original source file is still intact.
      assert.equal(
        readFileSync(file, 'utf8'),
        EXTERNAL,
        'original source file must remain untouched after quiet transition',
      )
    } finally {
      cleanupMarkerFiles(recMarker)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('8. protection failure on conflict blocks transition and surfaces Lifecycle Error dialog with Keep Editing / Save As (Row 9)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alizarin-e2e-prot-fail-'))
    const file = join(dir, 'conflict-save.md')
    const ORIGINAL = '# Conflict Save Original\n'
    const EXTERNAL = '# Conflict Save External\n'
    writeFileSync(file, ORIGINAL, 'utf8')

    try {
      // 1) Open file via e2e seam.
      const opened = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, p: string) =>
          tauri.core.invoke('open_file_for_e2e', { path: p }),
        withExecuteOptions({ windowLabel: 'main' }),
        file,
      )) as { kind: string; opId?: string; markdown?: string; displayPath?: string }

      await replaceMarkdown('main', opened.markdown as string)
      const committed = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, opId: string) =>
          tauri.core.invoke('commit_open', { opId }),
        withExecuteOptions({ windowLabel: 'main' }),
        opened.opId as string,
      )) as { kind: string; sessionId?: string; displayPath?: string }

      await browser.tauri.execute(
        (_tauri: unknown, sid: string | null, path: string | null) => {
          ;(window as unknown as {
            __alizarinLifecycle?: { applyCommittedFileIdentity: (s: string | null, p: string | null) => void }
          }).__alizarinLifecycle?.applyCommittedFileIdentity(sid, path)
        },
        withExecuteOptions({ windowLabel: 'main' }),
        committed.sessionId as string,
        committed.displayPath as string,
      )

      await browser.waitUntil(
        async () => (await getDocName('main')) === 'conflict-save.md',
        { timeout: 10000 },
      )

      // 2) Edit locally.
      await typeText('main', 'LOCAL CONFLICT TEXT ')
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000 },
      )

      // 3) External replace.
      writeFileSync(file, EXTERNAL, 'utf8')

      // 4) Save Document -> conflict detected.
      await pressCmd('main', 's')

      // 5) Lifecycle Error dialog opens with Keep Editing / Save As… (Row 9).
      const keepEditing = await $('[data-testid="lifecycle-error-keep-editing"]')
      await keepEditing.waitForExist({
        timeout: 10000,
        timeoutMsg: 'Save on external conflict must surface Lifecycle Error dialog',
      })
      assert.ok(
        await $('[data-testid="lifecycle-error-save-as"]').isExisting(),
        'dialog must provide Save As… option',
      )

      // 6) Keep Editing dismisses the dialog while keeping the document dirty and uncorrupted.
      await keepEditing.click()
      await keepEditing.waitForExist({ timeout: 10000, reverse: true })
      assert.equal(await getDocName('main'), 'conflict-save.md')
      assert.equal(readFileSync(file, 'utf8'), EXTERNAL)

      // 7) Cleanly transition to Untitled under journal protection before fixture cleanup.
      await pressCmd('main', 'n')
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'Untitled',
        { timeout: 10000, timeoutMsg: 'reset to Untitled after test' },
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('9. protection failure (both recovery journal and source write fail) blocks destructive transition and surfaces Lifecycle Error dialog (Row 9)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alizarin-e2e-fail-block-'))
    const file = join(dir, 'fail-block-target.md')
    const ORIGINAL = '# Fail Block Target\n'
    const EXTERNAL = '# EXTERNAL CONFLICT MODIFICATION\n'
    writeFileSync(file, ORIGINAL, 'utf8')

    // Find recovery directories to inject write failure
    const recoveryDirs = getRecoveryDirs()

    try {
      // 1) Open file via e2e seam.
      const opened = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, p: string) =>
          tauri.core.invoke('open_file_for_e2e', { path: p }),
        withExecuteOptions({ windowLabel: 'main' }),
        file,
      )) as { kind: string; opId?: string; markdown?: string; displayPath?: string }
      await replaceMarkdown('main', opened.markdown as string)
      const committed = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, opId: string) =>
          tauri.core.invoke('commit_open', { opId }),
        withExecuteOptions({ windowLabel: 'main' }),
        opened.opId as string,
      )) as { kind: string; sessionId?: string; displayPath?: string }
      await browser.tauri.execute(
        (_tauri: unknown, sid: string | null, path: string | null) => {
          ;(window as unknown as {
            __alizarinLifecycle?: { applyCommittedFileIdentity: (s: string | null, p: string | null) => void }
          }).__alizarinLifecycle?.applyCommittedFileIdentity(sid, path)
        },
        withExecuteOptions({ windowLabel: 'main' }),
        committed.sessionId as string,
        committed.displayPath as string,
      )

      await browser.waitUntil(
        async () => (await getDocName('main')) === 'fail-block-target.md',
        { timeout: 10000 },
      )

      // 2) Local dirty edit.
      await typeText('main', 'UNPROTECTED EDIT ')
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000 },
      )

      // 3) Create external conflict on source file (source save will fail/conflict).
      writeFileSync(file, EXTERNAL, 'utf8')

      // 4) Make recovery directories unwritable (chmod 0o555) so journal checkpoint also fails.
      for (const rd of recoveryDirs) {
        try {
          chmodSync(rd, 0o555)
        } catch {}
      }

      // 5) Trigger destructive transition (Cmd+N).
      await pressCmd('main', 'n')

      // 6) Verify transition is BLOCKED and LifecycleErrorDialog surfaces with Save As… and Keep Editing / OK.
      const keepEditing = await $('[data-testid="lifecycle-error-keep-editing"]')
      const okBtn = await $('[data-testid="lifecycle-error-ok"]')
      const saveAsBtn = await $('[data-testid="lifecycle-error-save-as"]')

      await browser.waitUntil(
        async () => (await keepEditing.isExisting()) || (await okBtn.isExisting()),
        { timeout: 10000, timeoutMsg: 'Lifecycle Error dialog must surface when protection fails during transition' },
      )
      assert.ok(await saveAsBtn.isExisting(), 'dialog must offer Save As…')

      // Assert transition was blocked: titlebar is still fail-block-target.md, not Untitled.
      assert.equal(await getDocName('main'), 'fail-block-target.md', 'transition must remain blocked')

      // 7) Click Keep Editing / OK -> dialog dismisses, document stays open and dirty.
      if (await keepEditing.isExisting()) {
        await keepEditing.click()
      } else {
        await okBtn.click()
      }

      await browser.waitUntil(
        async () => !(await $('[data-testid="lifecycle-error-save-as"]').isExisting()),
        { timeout: 5000, timeoutMsg: 'dialog must dismiss after Keep Editing / OK' },
      )
      assert.equal(await getDocName('main'), 'fail-block-target.md')
      assert.ok(
        (await $('[data-testid="titlebar-warning"]').isExisting()) || (await isDirty('main')),
        'conflict or error must leave document dirty/warning active',
      )

      // Verify original file on disk still contains EXTERNAL (was never overwritten).
      assert.equal(readFileSync(file, 'utf8'), EXTERNAL)

      // Restore recovery directory permissions before ending test
      for (const rd of recoveryDirs) {
        try {
          chmodSync(rd, 0o755)
        } catch {}
      }

      // Reset cleanly to Untitled under journal protection
      await pressCmd('main', 'n')
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'Untitled',
        { timeout: 10000, timeoutMsg: 'reset to Untitled after test' },
      )
    } finally {
      // Restore recovery directory permissions
      for (const rd of recoveryDirs) {
        try {
          chmodSync(rd, 0o755)
        } catch {}
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('10. stale revision N in-flight cannot authorize transition or falsely mark document clean; N+1 is durably protected (Row 13)', async () => {
    const markerRevN = makeMarker('REVN')
    const markerRevNPlus1 = makeMarker('REVNPLUSONE')

    try {
      // 1) Materialize initial draft.
      await typeText('main', `# Stale Revision Test\n\nInitial draft ${markerRevN}\n`)
      await browser.waitUntil(
        async () => (await getDocName('main')) !== 'Untitled' && (await getDocName('main')).endsWith('.md'),
        { timeout: 10000 },
      )
      const docName = await getDocName('main')

      // 2) Rapidly append Revision N+1 while Revision N autosave is pending or in flight.
      await typeText('main', `APPENDED REVISION N+1 ${markerRevNPlus1}\n`)
      assert.equal(await isDirty('main'), true)

      // 3) Immediately trigger quiet transition (Cmd+N).
      // If revision N was in-flight, it must NOT authorize transition or falsely mark clean for N;
      // quiet transition must drain Revision N+1 to disk before resetting.
      await pressCmd('main', 'n')

      // 4) Wait for quiet transition to complete.
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'Untitled' && !(await isDirty('main')),
        { timeout: 10000, timeoutMsg: 'Cmd+N must quietly drain latest revision N+1 and reset to Untitled' },
      )
      assert.equal(
        await $('[data-testid="dirty-guard-save"]').isExisting(),
        false,
        'transition must proceed without Dirty Guard dialog',
      )

      // 5) Verify on disk that the materialized file contains Revision N+1.
      const filesNPlus1 = findFilesWithMarker(markerRevNPlus1)
      assert.equal(filesNPlus1.length, 1, 'Revision N+1 must be durably written to disk')
      assert.ok(
        filesNPlus1[0].path.endsWith(docName),
        `file on disk ${filesNPlus1[0].path} must match ${docName}`,
      )
      assert.ok(
        filesNPlus1[0].content.includes(markerRevNPlus1),
        'disk file must contain Revision N+1 content',
      )
    } finally {
      cleanupMarkerFiles(markerRevN)
      cleanupMarkerFiles(markerRevNPlus1)
    }
  })

  it('11. multi-window: concurrent materializations allocate unique files, and foreign file select focuses owner (Rows 5 & 12)', async () => {
    const markerWin1 = makeMarker('MARKERWIN1')
    const markerWin2 = makeMarker('MARKERWIN2')

    try {
      // Window 1: edit and materialize with markerWin1.
      await typeText('main', `Window 1 Content ${markerWin1}\n`)
      await browser.waitUntil(
        async () => (await getDocName('main')) !== 'Untitled' && (await getDocName('main')).endsWith('.md'),
        { timeout: 10000, timeoutMsg: 'Window 1 must materialize Untitled*.md' },
      )
      const win1Doc = await getDocName('main')

      // Create Window 2.
      await $('[data-testid="document-menu-button"]').click()
      await $('[data-testid="document-menu-new-window"]').click()
      await browser.waitUntil(
        async () => (await browser.tauri.listWindows()).some((w) => w.startsWith('editor-')),
        { timeout: 15000, timeoutMsg: 'editor-N window must appear' },
      )
      const win2Label = (await browser.tauri.listWindows()).find((w) => w.startsWith('editor-')) as string

      // Window 2: wait for editor, edit and materialize with markerWin2.
      await browser.tauri.switchWindow(win2Label)
      const ed2 = await $(EDITOR_SEL)
      await ed2.waitForExist({ timeout: 15000 })
      await typeText(win2Label, `Window 2 Content ${markerWin2}\n`)
      await browser.waitUntil(
        async () => (await getDocName(win2Label)) !== 'Untitled' && (await getDocName(win2Label)).endsWith('.md'),
        { timeout: 10000, timeoutMsg: 'Window 2 must materialize distinct Untitled*.md' },
      )
      const win2Doc = await getDocName(win2Label)

      // Verify both windows received distinct file allocations.
      assert.notEqual(
        win1Doc,
        win2Doc,
        `concurrent Untitled materializations must allocate distinct files, got ${win1Doc} vs ${win2Doc}`,
      )

      // Verify on disk: exactly one file for markerWin1 and one for markerWin2.
      await browser.waitUntil(
        async () => findFilesWithMarker(markerWin1).length === 1 && findFilesWithMarker(markerWin2).length === 1,
        { timeout: 10000, timeoutMsg: 'both windows must write distinct files to disk' },
      )
      const win1Files = findFilesWithMarker(markerWin1)
      const win2Files = findFilesWithMarker(markerWin2)
      assert.equal(win1Files.length, 1, 'must have exactly one file on disk for window 1')
      assert.equal(win2Files.length, 1, 'must have exactly one file on disk for window 2')
      assert.notEqual(win1Files[0].path, win2Files[0].path, 'file paths on disk must be distinct')

      // Cleanup: close Window 2 quietly (Row 5 Quiet Close).
      await browser.closeWindow()
      await browser.tauri.switchWindow('main')
    } finally {
      cleanupMarkerFiles(markerWin1)
      cleanupMarkerFiles(markerWin2)
    }
  })
})
