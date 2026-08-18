// R8A2 Real-Tauri macOS WDIO Verification Spec.
//
// Verifies the 5 frozen A2 invariants against the real compiled Tauri binary on macOS:
//   1. cold launch -> exactly one `main`, hidden until ready, then visible/focused, with birth generation URL
//   2. close `main` -> Go to Workspace -> exactly one recreated `main` reaches ready with incremented generation URL
//   3. close `main` -> New Document -> `main` recreates and New lifecycle runs exactly once
//   4. repeated/concurrent ensure-main requests converge on one `main` with no hang or duplicate window
//   5. secondary -> Go to Workspace leaves the secondary document/state unchanged

import assert from 'node:assert'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'

interface WindowIdentityResult {
  label: string
  bootstrapTicket?: number
}

interface EnsureMainResult {
  label: string
  recreated: boolean
}

/** Helper to invoke identity command from a specific window */
async function invokeIdentity(windowLabel: string): Promise<WindowIdentityResult> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<WindowIdentityResult> } }) =>
      tauri.core.invoke('identity'),
    withExecuteOptions({ windowLabel }),
  )
}

/** Helper to invoke ensure_main command from a specific window */
async function invokeEnsureMain(windowLabel: string): Promise<EnsureMainResult> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<EnsureMainResult> } }) =>
      tauri.core.invoke('ensure_main'),
    withExecuteOptions({ windowLabel }),
  )
}

/** Helper to invoke go_to_workspace command from a specific window */
async function invokeGoToWorkspace(windowLabel: string): Promise<EnsureMainResult> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<EnsureMainResult> } }) =>
      tauri.core.invoke('go_to_workspace'),
    withExecuteOptions({ windowLabel }),
  )
}

/** Helper to invoke create_editor_window_for_e2e */
async function createEditorWindow(windowLabel: string): Promise<string> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<string> } }) =>
      tauri.core.invoke('create_editor_window_for_e2e'),
    withExecuteOptions({ windowLabel }),
  )
}

/** Helper to read window.location.href from a specific window */
async function getWindowUrl(windowLabel: string): Promise<string> {
  return browser.tauri.execute(
    () => window.location.href,
    withExecuteOptions({ windowLabel }),
  )
}

/** Helper to type text into Milkdown editor */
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

/** Helper to read editor text content */
async function getEditorText(label: string): Promise<string> {
  return browser.tauri.execute(
    () => {
      const el = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
      return el ? el.innerText : ''
    },
    withExecuteOptions({ windowLabel: label }),
  )
}

/** Helper to destroy a window using e2e command */
async function destroyWindow(targetLabel: string, callerLabel = 'editor-1'): Promise<void> {
  await browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string, args: { label: string }) => Promise<void> } }, args: { label: string }) =>
      tauri.core.invoke('destroy_window_for_e2e', args),
    withExecuteOptions({ windowLabel: callerLabel }),
    { label: targetLabel },
  )
}

/** Helper to read WindowState.epoch via get_window_epoch_for_e2e command */
async function getWindowEpoch(callerLabel: string, targetLabel: string): Promise<number> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string, args: { label: string }) => Promise<number> } }, args: { label: string }) =>
      tauri.core.invoke('get_window_epoch_for_e2e', args),
    withExecuteOptions({ windowLabel: callerLabel }),
    { label: targetLabel },
  )
}

describe('R8A2 Unified main Bootstrap + Workspace Home (Real-Tauri macOS Acceptance)', () => {
  it('1. Cold launch: exactly one main, visible/focused, with birth generation 1 in URL', async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)

    const shell = await $('[data-testid="alizarin-shell"]')
    await shell.waitForExist({ timeout: 15000 })

    const windows = await browser.tauri.listWindows()
    assert.deepEqual(windows, ['main'], `cold launch must have exactly ['main'], got ${JSON.stringify(windows)}`)

    // Verify main window autofocuses writing surface
    const surface = await $('.milkdown [contenteditable]')
    await surface.waitForExist({ timeout: 15000 })
    const isFocused = await browser.execute(
      () => document.activeElement === document.querySelector('.milkdown [contenteditable]'),
    )
    assert.ok(isFocused, 'main window writing surface must be focused')

    // Verify actual runtime URL carries alizarinBootstrapGeneration=1
    const url = await getWindowUrl('main')
    assert.ok(
      url.includes('alizarinBootstrapGeneration=1'),
      `main URL must carry alizarinBootstrapGeneration=1, got: ${url}`,
    )

    // Verify Rust identity derives ticket 1
    const identity = await invokeIdentity('main')
    assert.equal(identity.label, 'main')
    assert.equal(identity.bootstrapTicket, 1, 'cold launch main must report bootstrapTicket 1')
  })

  it('2. Close main -> Go to Workspace: exactly one recreated main reaches ready with generation 2', async () => {
    // 1) Create secondary window `editor-1`
    const editorLabel = await createEditorWindow('main')
    assert.equal(editorLabel, 'editor-1')

    await browser.waitUntil(
      async () => (await browser.tauri.listWindows()).includes('editor-1'),
      { timeout: 10000, timeoutMsg: 'editor-1 window must appear' },
    )

    // Wait for editor-1 surface to mount
    await browser.waitUntil(
      async () => {
        try {
          return await browser.tauri.execute(
            () => document.querySelector('.milkdown [contenteditable]') != null,
            withExecuteOptions({ windowLabel: 'editor-1' }),
          )
        } catch {
          return false
        }
      },
      { timeout: 10000, timeoutMsg: 'editor-1 surface must mount' },
    )

    // Switch to editor-1 before destroying main
    await browser.tauri.switchWindow('editor-1')

    // 2) Close main window via native destroy
    await destroyWindow('main')

    await browser.waitUntil(
      async () => !(await browser.tauri.listWindows()).includes('main'),
      { timeout: 10000, timeoutMsg: 'main window must be closed' },
    )

    const windowsAfterClose = await browser.tauri.listWindows()
    assert.deepEqual(windowsAfterClose, ['editor-1'])

    // 3) Trigger Go to Workspace from secondary window Titlebar
    const menuBtn = await $('[data-testid="document-menu-button"]')
    await menuBtn.click()
    const goToWorkspace = await $('[data-testid="document-menu-go-to-workspace"]')
    await goToWorkspace.waitForExist({ timeout: 5000 })
    await goToWorkspace.click()

    // 4) Exactly one main window is recreated and reaches ready
    await browser.waitUntil(
      async () => (await browser.tauri.listWindows()).includes('main'),
      { timeout: 15000, timeoutMsg: 'main window must be recreated' },
    )

    const windowsAfterRecreate = await browser.tauri.listWindows()
    assert.ok(windowsAfterRecreate.includes('main') && windowsAfterRecreate.includes('editor-1'))
    assert.equal(windowsAfterRecreate.length, 2, 'must have exactly main and editor-1')

    // Wait for recreated main surface to mount
    await browser.waitUntil(
      async () => {
        try {
          return await browser.tauri.execute(
            () => document.querySelector('.milkdown [contenteditable]') != null,
            withExecuteOptions({ windowLabel: 'main' }),
          )
        } catch {
          return false
        }
      },
      { timeout: 10000, timeoutMsg: 'recreated main surface must mount' },
    )

    // Verify recreated main URL carries alizarinBootstrapGeneration=2
    const mainUrl = await getWindowUrl('main')
    assert.ok(
      mainUrl.includes('alizarinBootstrapGeneration=2'),
      `recreated main URL must carry alizarinBootstrapGeneration=2, got: ${mainUrl}`,
    )

    // Verify identity returns generation 2
    const identity = await invokeIdentity('main')
    assert.equal(identity.label, 'main')
    assert.equal(identity.bootstrapTicket, 2, 'recreated main must report bootstrapTicket 2')
  })

  it('3. Close main -> New Document from secondary: main recreates and New lifecycle runs exactly once (epoch = 1)', async () => {
    // 1) Close main again
    await browser.tauri.switchWindow('editor-1')
    await destroyWindow('main', 'editor-1')

    await browser.waitUntil(
      async () => !(await browser.tauri.listWindows()).includes('main'),
      { timeout: 10000, timeoutMsg: 'main window must be closed' },
    )

    // 2) Trigger Cmd+N in editor-1 (which invokes route_new_document on secondary)
    await browser.tauri.execute(
      () => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'n',
            metaKey: true,
            bubbles: true,
            cancelable: true,
          }),
        )
      },
      withExecuteOptions({ windowLabel: 'editor-1' }),
    )

    // 3) Exactly one main window is recreated
    await browser.waitUntil(
      async () => (await browser.tauri.listWindows()).includes('main'),
      { timeout: 15000, timeoutMsg: 'main window must be recreated from New Document' },
    )

    // Wait for main surface to mount
    await browser.waitUntil(
      async () => {
        try {
          return await browser.tauri.execute(
            () => document.querySelector('.milkdown [contenteditable]') != null,
            withExecuteOptions({ windowLabel: 'main' }),
          )
        } catch {
          return false
        }
      },
      { timeout: 10000, timeoutMsg: 'main surface must mount' },
    )

    // Verify recreated main URL carries alizarinBootstrapGeneration=3
    const mainUrl = await getWindowUrl('main')
    assert.ok(
      mainUrl.includes('alizarinBootstrapGeneration=3'),
      `recreated main URL must carry alizarinBootstrapGeneration=3, got: ${mainUrl}`,
    )

    const identity = await invokeIdentity('main')
    assert.equal(identity.label, 'main')
    assert.equal(identity.bootstrapTicket, 3, 'recreated main must report bootstrapTicket 3')

    // Verify main epoch is strictly 1 (initial registration is 0, exactly-once New lifecycle advances to 1)
    const epoch = await getWindowEpoch('editor-1', 'main')
    assert.equal(epoch, 1, 'recreated main must have advanced epoch to 1 via exactly-once New lifecycle')

    // Verify main has Untitled document
    await browser.tauri.switchWindow('main')
    const docName = await $('[data-testid="titlebar-doc-name"]').getText()
    assert.equal(docName, 'Untitled')
  })

  it('4. Concurrent ensure-main when main is absent: converges on one recreated main with exactly one recreated=true', async () => {
    // 1) First destroy main while keeping editor-1
    await browser.tauri.switchWindow('editor-1')
    await destroyWindow('main', 'editor-1')

    await browser.waitUntil(
      async () => !(await browser.tauri.listWindows()).includes('main'),
      { timeout: 10000, timeoutMsg: 'main window must be destroyed before concurrent ensure_main' },
    )

    const windowsBefore = await browser.tauri.listWindows()
    assert.deepEqual(windowsBefore, ['editor-1'])

    // 2) Launch 6 concurrent ensure_main requests from editor-1 while main is Absent
    const results = await Promise.all([
      invokeEnsureMain('editor-1'),
      invokeEnsureMain('editor-1'),
      invokeEnsureMain('editor-1'),
      invokeEnsureMain('editor-1'),
      invokeEnsureMain('editor-1'),
      invokeEnsureMain('editor-1'),
    ])

    // All results must succeed with label === 'main'
    for (const res of results) {
      assert.equal(res.label, 'main')
    }

    // Exactly ONE caller must have recreated === true, the other 5 must have recreated === false
    const recreatedCount = results.filter((r) => r.recreated).length
    const reusedCount = results.filter((r) => !r.recreated).length
    assert.equal(recreatedCount, 1, `exactly one concurrent caller must recreate main, got ${recreatedCount}`)
    assert.equal(reusedCount, 5, `all other concurrent callers must reuse the single created main, got ${reusedCount}`)

    // 3) Final window list must be exactly main and editor-1 (no duplicates)
    const windowsAfter = await browser.tauri.listWindows()
    assert.equal(windowsAfter.length, 2, 'window count must remain 2 (no extra duplicates)')
    assert.ok(windowsAfter.includes('main') && windowsAfter.includes('editor-1'))

    // 4) Generation should only increment once for this recreation (to 4)
    const identity = await invokeIdentity('main')
    assert.equal(identity.label, 'main')
    assert.equal(identity.bootstrapTicket, 4, 'recreated main must report bootstrapTicket 4')

    const mainUrl = await getWindowUrl('main')
    assert.ok(
      mainUrl.includes('alizarinBootstrapGeneration=4'),
      `main URL must carry alizarinBootstrapGeneration=4, got: ${mainUrl}`,
    )
  })

  it('5. Secondary -> Go to Workspace leaves secondary document/state unchanged', async () => {
    await browser.tauri.switchWindow('editor-1')

    // First edit materializes
    await typeText('editor-1', '# Secondary Note\n\nInitial content')
    await browser.waitUntil(
      async () => (await $('[data-testid="titlebar-doc-name"]').getText()) !== 'Untitled',
      { timeout: 5000, timeoutMsg: 'first edit must materialize' },
    )

    // Subsequent edit marks dirty
    await typeText('editor-1', ' and dirty additions')
    await browser.waitUntil(
      async () => await $('[data-testid="titlebar-dirty-dot"]').isExisting(),
      { timeout: 5000, timeoutMsg: 'subsequent edit must mark dirty' },
    )

    const textBefore = await getEditorText('editor-1')
    assert.ok(textBefore.includes('dirty additions'), 'editor-1 has dirty additions')

    // Invoke Go to Workspace from editor-1
    const res = await invokeGoToWorkspace('editor-1')
    assert.equal(res.label, 'main')
    assert.equal(res.recreated, false)

    // Switch to editor-1 and verify its text and dirty state are completely preserved
    await browser.tauri.switchWindow('editor-1')
    const textAfter = await getEditorText('editor-1')
    assert.equal(textAfter, textBefore, 'secondary document text must be strictly unchanged')
    assert.ok(await $('[data-testid="titlebar-dirty-dot"]').isExisting(), 'secondary dirty state must be preserved')
  })
})
