// R8A2 Real-Tauri macOS WDIO Verification Spec.
//
// Verifies the frozen A2 invariants against the real compiled Tauri binary on macOS:
//   1. cold launch -> exactly one `main`, hidden until ready, then visible/focused, with birth generation URL
//   2. close `main` -> Go to Workspace -> exactly one recreated `main` reaches ready with incremented generation URL
//   3. close `main` -> New Document -> `main` recreates and New lifecycle runs exactly once
//   4. repeated/concurrent ensure-main requests converge on one `main` with no hang or duplicate window
//   5. secondary -> Go to Workspace leaves the secondary document/state unchanged
//   6. first edits place new drafts first, and reopening restores name order

import assert from 'node:assert'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'
import { normalizeMainWindow } from './state'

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

let secondaryLabel = 'editor-1'

/** Helper to destroy a window using e2e command */
async function destroyWindow(targetLabel: string, callerLabel?: string): Promise<void> {
  const caller = callerLabel ?? (targetLabel === 'main' ? secondaryLabel : 'main')
  await browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string, args: { label: string }) => Promise<void> } }, args: { label: string }) =>
      tauri.core.invoke('destroy_window_for_e2e', args),
    withExecuteOptions({ windowLabel: caller }),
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
    // 1) Create secondary window
    secondaryLabel = await createEditorWindow('main')
    assert.ok(secondaryLabel.startsWith('editor-'), `secondary label must start with editor-, got ${secondaryLabel}`)

    await browser.waitUntil(
      async () => (await browser.tauri.listWindows()).includes(secondaryLabel),
      { timeout: 10000, timeoutMsg: `${secondaryLabel} window must appear` },
    )

    // Wait for secondary window surface to mount
    await browser.waitUntil(
      async () => {
        try {
          return await browser.tauri.execute(
            () => document.querySelector('.milkdown [contenteditable]') != null,
            withExecuteOptions({ windowLabel: secondaryLabel }),
          )
        } catch {
          return false
        }
      },
      { timeout: 10000, timeoutMsg: `${secondaryLabel} surface must mount` },
    )

    // Switch to secondary window before destroying main
    await browser.tauri.switchWindow(secondaryLabel)

    // 2) Close main window via native destroy
    await destroyWindow('main', secondaryLabel)

    await browser.waitUntil(
      async () => !(await browser.tauri.listWindows()).includes('main'),
      { timeout: 10000, timeoutMsg: 'main window must be closed' },
    )

    const windowsAfterClose = await browser.tauri.listWindows()
    assert.deepEqual(windowsAfterClose, [secondaryLabel])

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
    assert.ok(windowsAfterRecreate.includes('main') && windowsAfterRecreate.includes(secondaryLabel))
    assert.equal(windowsAfterRecreate.length, 2, `must have exactly main and ${secondaryLabel}`)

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
    await browser.tauri.switchWindow(secondaryLabel)
    await destroyWindow('main', secondaryLabel)

    await browser.waitUntil(
      async () => !(await browser.tauri.listWindows()).includes('main'),
      { timeout: 10000, timeoutMsg: 'main window must be closed' },
    )

    // 2) Trigger Cmd+N in secondary window (which invokes route_new_document on secondary)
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
      withExecuteOptions({ windowLabel: secondaryLabel }),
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
    const epoch = await getWindowEpoch(secondaryLabel, 'main')
    assert.equal(epoch, 1, 'recreated main must have advanced epoch to 1 via exactly-once New lifecycle')

    // Verify main has Untitled document
    await browser.tauri.switchWindow('main')
    const docName = await $('[data-testid="titlebar-doc-name"]').getText()
    assert.equal(docName, 'Untitled')
  })

  it('4. Concurrent ensure-main when main is absent: converges on one recreated main with exactly one recreated=true', async () => {
    // 1) First destroy main while keeping secondary window
    await browser.tauri.switchWindow(secondaryLabel)
    await destroyWindow('main', secondaryLabel)

    await browser.waitUntil(
      async () => !(await browser.tauri.listWindows()).includes('main'),
      { timeout: 10000, timeoutMsg: 'main window must be destroyed before concurrent ensure_main' },
    )

    const windowsBefore = await browser.tauri.listWindows()
    assert.deepEqual(windowsBefore, [secondaryLabel])

    // 2) Launch 6 concurrent ensure_main requests from secondary window while main is Absent
    const results = await Promise.all([
      invokeEnsureMain(secondaryLabel),
      invokeEnsureMain(secondaryLabel),
      invokeEnsureMain(secondaryLabel),
      invokeEnsureMain(secondaryLabel),
      invokeEnsureMain(secondaryLabel),
      invokeEnsureMain(secondaryLabel),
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

    // 3) Final window list must be exactly main and secondary window (no duplicates)
    const windowsAfter = await browser.tauri.listWindows()
    assert.equal(windowsAfter.length, 2, 'window count must remain 2 (no extra duplicates)')
    assert.ok(windowsAfter.includes('main') && windowsAfter.includes(secondaryLabel))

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
    await browser.tauri.switchWindow(secondaryLabel)

    // First edit materializes
    await typeText(secondaryLabel, '# Secondary Note\n\nInitial content')
    await browser.waitUntil(
      async () => (await $('[data-testid="titlebar-doc-name"]').getText()) !== 'Untitled',
      { timeout: 5000, timeoutMsg: 'first edit must materialize' },
    )

    // Subsequent edit marks dirty
    await typeText(secondaryLabel, ' and dirty additions')
    await browser.waitUntil(
      async () => await $('[data-testid="titlebar-dirty-dot"]').isExisting(),
      { timeout: 5000, timeoutMsg: 'subsequent edit must mark dirty' },
    )

    const textBefore = await getEditorText(secondaryLabel)
    assert.ok(textBefore.includes('dirty additions'), `${secondaryLabel} has dirty additions`)

    // Invoke Go to Workspace from secondary window
    const res = await invokeGoToWorkspace(secondaryLabel)
    assert.equal(res.label, 'main')
    assert.equal(res.recreated, false)

    // Switch to secondary window and verify its text and dirty state are completely preserved
    await browser.tauri.switchWindow(secondaryLabel)
    const textAfter = await getEditorText(secondaryLabel)
    assert.equal(textAfter, textBefore, 'secondary document text must be strictly unchanged')
    assert.ok(await $('[data-testid="titlebar-dirty-dot"]').isExisting(), 'secondary dirty state must be preserved')
  })

  it('places new Workspace drafts first until the Workspace window reopens', async () => {
    await normalizeMainWindow()
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    const { effectiveRoot } = await browser.tauri.execute(
      (tauri: { core: { invoke: (cmd: string) => Promise<{ effectiveRoot: string }> } }) =>
        tauri.core.invoke('get_workspace_runtime'),
    )
    const folder = mkdtempSync(path.join(effectiveRoot, 'draft-order-'))
    const folderName = path.basename(folder)
    const existingFiles = [`A-${folderName}.md`, `B-${folderName}.md`]
    const nestedFiles = ['a.md', 'b.md']
    const readOrder = (rootOnly = false) => browser.tauri.execute(
      (_tauri: unknown, rootOnly: boolean) => {
        const tree = document.querySelector('[data-testid="files-tree"]')
        const rows = tree?.querySelectorAll<HTMLElement>('[data-testid="folder-row"], [data-testid="file-row"]')
        return Array.from(rows ?? [])
          .filter((row) => !rootOnly || row.closest('ul') === tree)
          .map((row) => row.dataset.entryId!)
      },
      withExecuteOptions({ windowLabel: 'main' }),
      rootOnly,
    )
    try {
      for (const name of existingFiles) {
        writeFileSync(path.join(effectiveRoot, name), 'An existing draft', { flag: 'wx' })
      }
      for (const name of nestedFiles) {
        writeFileSync(path.join(folder, name), 'A nested draft')
      }
      await $('[data-testid="sidebar-toggle"]').click()
      await $('[data-testid="sidebar-tab-files"]').click()
      const folderRow = $(`[data-testid="folder-row"][data-entry-id="${folderName}"]`)
      // The fixtures arrived from outside the app. Exercise the normal focus refresh.
      await $('[data-testid="files-tree"]').waitForExist()
      await browser.execute(() => window.dispatchEvent(new FocusEvent('focus')))
      await folderRow.waitForExist()
      await folderRow.click()
      await browser.waitUntil(async () => {
        const rows = await readOrder()
        return nestedFiles.every((name) => rows.includes(`${folderName}/${name}`))
      })
      const initialOrder = await readOrder()
      const title = $('[data-testid="titlebar-doc-name"]')
      assert.equal(await title.getText(), 'Untitled')
      const drafts: string[] = []
      for (const content of ['First workspace draft', 'Another workspace draft']) {
        const diskBeforeNew = readdirSync(effectiveRoot).sort()
        const previousEpoch = await getWindowEpoch('main', 'main')
        await $('[data-testid="sidebar-new-document"]').click()
        await browser.waitUntil(async () =>
          await getWindowEpoch('main', 'main') > previousEpoch && await title.getText() === 'Untitled')
        assert.deepStrictEqual(readdirSync(effectiveRoot).sort(), diskBeforeNew, 'an empty draft stays in memory')
        assert.deepStrictEqual(await readOrder(), [...drafts, ...initialOrder])

        await typeText('main', content)
        await browser.waitUntil(async () => (await title.getText()).endsWith('.md'))
        const name = await title.getText()
        await $(`[data-testid="file-row"][data-entry-id="${name}"][aria-current="true"]`).waitForDisplayed()
        assert.equal(readFileSync(path.join(effectiveRoot, name), 'utf8'), content)
        assert.deepStrictEqual(readdirSync(effectiveRoot).sort(), [...diskBeforeNew, name].sort())
        drafts.unshift(name)
        await browser.waitUntil(async () => (await readOrder())[0] === name, {
          timeoutMsg: 'the new draft must appear above the existing Workspace rows',
        })
        assert.deepStrictEqual(await readOrder(), [...drafts, ...initialOrder])
        assert.equal(await browser.execute(() => {
          const editor = document.activeElement
          const selection = window.getSelection()
          return editor?.matches('.milkdown [contenteditable]') === true &&
            selection?.isCollapsed === true && editor.contains(selection.anchorNode)
        }), true, 'materialization must keep the caret in the editor')
      }
      const olderName = existingFiles[0]
      await $(`[data-testid="file-row"][data-entry-id="${olderName}"]`).click()
      await browser.waitUntil(async () => await title.getText() === olderName)
      await typeText('main', 'Later edit')
      await browser.waitUntil(() => readFileSync(path.join(effectiveRoot, olderName), 'utf8').includes('Later edit'))
      assert.deepStrictEqual(await readOrder(), [...drafts, ...initialOrder], 'opening and autosaving retain tree order')

      secondaryLabel = await createEditorWindow('main')
      await browser.tauri.switchWindow(secondaryLabel)
      await destroyWindow('main', secondaryLabel)
      await browser.waitUntil(async () => !(await browser.tauri.listWindows()).includes('main'))
      assert.equal((await invokeGoToWorkspace(secondaryLabel)).recreated, true)
      // Read the freshly mounted tree before causing a window-focus refresh.
      // Only compare these files because earlier specs also use this Workspace.
      const naturalOrder = [...existingFiles, ...drafts.toReversed()]
      await browser.waitUntil(async () => {
        const rows = (await readOrder(true)).filter((id) => naturalOrder.includes(id))
        return rows.length === naturalOrder.length && rows.every((id, index) => id === naturalOrder[index])
      }, { timeoutMsg: 'the recreated Workspace must show the saved drafts in name order' })
    } finally {
      rmSync(folder, { recursive: true, force: true })
      for (const name of existingFiles) rmSync(path.join(effectiveRoot, name), { force: true })
    }
  })

  after(async () => {
    try {
      await browser.tauri.switchWindow('main')
    } catch {}
    if (secondaryLabel) {
      try {
        await destroyWindow(secondaryLabel, 'main')
      } catch {}
    }
    await browser.waitUntil(
      async () => {
        try {
          const wins = await browser.tauri.listWindows()
          return wins.length === 1 && wins[0] === 'main'
        } catch {
          return false
        }
      },
      { timeout: 10000, timeoutMsg: 'only main window must remain after R8A2 suite' },
    )
  })
})
