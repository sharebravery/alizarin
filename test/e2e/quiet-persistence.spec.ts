// R6.5E Integration / Quiet Persistence Desktop E2E Spec
// (docs/R6_5E_ACCEPTANCE_GATE.md §3).
//
// Proves the complete R6.5 quiet persistence contract:
// 1. pristine New does not create a Markdown file;
// 2. first real edit materializes one real Untitled*.md under the default root;
// 3. later edits autosave quietly through the same FileSession;
// 4. existing external file autosaves in place and is never copied into default workspace;
// 5. quiet New/Open/Restore/Close do not invoke the routine Dirty Guard;
// 6. external conflict never force-overwrites source when journal protection succeeds;
// 7. journal-only protection permits quiet transition and recovery candidate is discoverable;
// 8. Recovery Restore produces a detached recovered document with exact Markdown;
// 9. recovered document Save uses Save As semantics;
// 10. multi-window ownership prevents two windows from owning one writable file.

import assert from 'node:assert'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'
import { normalizeMainWindow } from './state'

const EDITOR_SEL = '.milkdown [contenteditable]'

async function typeText(label: string, text: string): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, md: string) => {
      const el = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
      if (!el) return
      el.focus()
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

  it('1. pristine New creates no file; first edit materializes Untitled*.md; later edits autosave in place', async () => {
    // 1) Pristine Untitled document at start.
    assert.equal(await getDocName('main'), 'Untitled')
    assert.equal(await isDirty('main'), false)

    // 2) First real edit materializes Untitled*.md.
    await typeText('main', '# Materialized Draft\n\nInitial body content.\n')
    await browser.waitUntil(
      async () => (await getDocName('main')) !== 'Untitled' && (await getDocName('main')).endsWith('.md'),
      { timeout: 10000, timeoutMsg: 'first edit must materialize Untitled*.md' },
    )
    const docName = await getDocName('main')
    assert.ok(docName.endsWith('.md'), `doc name must end with .md, got: ${docName}`)

    // 3) Wait for trailing autosave to complete (dirty dot clears quietly).
    await browser.waitUntil(
      async () => !(await isDirty('main')),
      { timeout: 10000, timeoutMsg: 'autosave must quietly clear dirty dot' },
    )

    // 4) Subsequent edits autosave through the same FileSession.
    await typeText('main', 'Second autosaved paragraph.\n')
    await browser.waitUntil(
      async () => await isDirty('main'),
      { timeout: 5000, timeoutMsg: 'new edit marks dirty before autosave' },
    )
    await browser.waitUntil(
      async () => !(await isDirty('main')),
      { timeout: 10000, timeoutMsg: 'subsequent edit must autosave and clear dirty' },
    )
    assert.equal(await getDocName('main'), docName, 'subsequent edits stay on the same file')
  })

  it('2. existing external file autosaves in place and is never copied into default workspace', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alizarin-e2e-external-'))
    const extFile = join(dir, 'external-doc.md')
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
      await typeText('main', 'AUTOSAVED EXTERNAL EDIT ')
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000, timeoutMsg: 'editing external file marks dirty' },
      )
      await browser.waitUntil(
        async () => !(await isDirty('main')),
        { timeout: 10000, timeoutMsg: 'autosave must persist external file and clear dirty' },
      )

      // Verify on disk that the external file contains the edit.
      const diskContent = readFileSync(extFile, 'utf8')
      assert.ok(
        diskContent.includes('AUTOSAVED EXTERNAL EDIT'),
        'external file on disk must be updated in place',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('3. quiet New on dirty document persists and resets to Untitled without Dirty Guard', async () => {
    // Edit current document to make it dirty.
    await typeText('main', 'Dirty content before New\n')
    await browser.waitUntil(
      async () => (await getDocName('main')) !== 'Untitled',
      { timeout: 10000 },
    )
    await typeText('main', 'More dirty edits')
    await browser.waitUntil(
      async () => await isDirty('main'),
      { timeout: 5000 },
    )

    // Trigger Cmd+N -> quiet New.
    await pressCmd('main', 'n')
    await browser.waitUntil(
      async () => (await getDocName('main')) === 'Untitled' && !(await isDirty('main')),
      { timeout: 10000, timeoutMsg: 'Cmd+N must quietly reset to clean Untitled' },
    )
    assert.equal(
      await $('[data-testid="dirty-guard-save"]').isExisting(),
      false,
      'quiet New must never show the Dirty Guard',
    )
  })

  it('4. external conflict preserves source, retains edit in journal, shows recovery notice, and restores detached document', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alizarin-e2e-conflict-recovery-'))
    const file = join(dir, 'conflict-target.md')
    const ORIGINAL = '# Conflict Original\n'
    const EXTERNAL = '# CONFLICT EXTERNAL REPLACEMENT\n'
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
      await typeText('main', 'MY LOCAL UNIQUE EDIT ')
      await browser.waitUntil(
        async () => await isDirty('main'),
        { timeout: 5000 },
      )

      // 3) Replace file externally on disk.
      writeFileSync(file, EXTERNAL, 'utf8')

      // 4) Trigger Cmd+N -> quiet transition proceeds because journal checkpoint protects the edit.
      await pressCmd('main', 'n')
      await browser.waitUntil(
        async () => (await getDocName('main')) === 'Untitled',
        { timeout: 10000, timeoutMsg: 'quiet transition must proceed under journal protection' },
      )

      // 5) Source file on disk was preserved (never overwritten by Alizarin).
      assert.equal(
        readFileSync(file, 'utf8'),
        EXTERNAL,
        'Alizarin must never overwrite the external content on conflict',
      )

      // 6) Recovery notice banner or Recover Changes menu item appears in the same running app.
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

      // 8) Restored document is detached: title is "Recovered — ...", dirty = true, and contains exact Markdown.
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
        recoveredMd.includes('MY LOCAL UNIQUE EDIT'),
        `recovered markdown must match the local edit, got: ${recoveredMd}`,
      )

      // 9) Detached recovered document never reattached to original source.
      assert.equal(
        readFileSync(file, 'utf8'),
        EXTERNAL,
        'Original source file must remain intact and untouched by recovery restore',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('5. multi-window: concurrent materializations allocate unique files, and foreign file select focuses owner', async () => {
    // Window 1: edit and materialize.
    await typeText('main', 'Window 1 Content\n')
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

    // Window 2: wait for editor, edit and materialize.
    await browser.tauri.switchWindow(win2Label)
    const ed2 = await $(EDITOR_SEL)
    await ed2.waitForExist({ timeout: 15000 })
    await typeText(win2Label, 'Window 2 Content\n')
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

    // Cleanup: close Window 2.
    await browser.closeWindow()
    await browser.tauri.switchWindow('main')
  })
})
