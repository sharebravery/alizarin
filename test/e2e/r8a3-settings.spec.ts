// R8A3 shared desktop Settings verification.
//
// Verifies the frozen A3 invariants against the real compiled Tauri binary:
//   1. open Settings, verify modal isolation, and close with Escape
//   2. document shortcuts (Cmd+N) do not fire behind Settings dialog
//   3. live preferences updates (theme, editor size, word count value) sync across real windows without reload

import assert from 'node:assert'
import { Key } from 'webdriverio'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'

const modifier = process.platform === 'darwin' ? Key.Command : Key.Control

interface PreferencesV1 {
  theme: string
  editorTextSize: number
  showWordCount: boolean
  rememberSidebarState: boolean
  workspaceFolder: string | null
  language: 'system' | 'en' | 'zh-CN'
  effectiveLanguage: 'en' | 'zh-CN'
}

/** Helper to read preferences via Tauri invoke */
async function invokeGetPreferences(windowLabel: string): Promise<PreferencesV1> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<PreferencesV1> } }) =>
      tauri.core.invoke('get_preferences'),
    withExecuteOptions({ windowLabel }),
  )
}

/** Helper to create second editor window */
async function createEditorWindow(windowLabel: string): Promise<string> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<string> } }) =>
      tauri.core.invoke('create_editor_window_for_e2e'),
    withExecuteOptions({ windowLabel }),
  )
}

/** Helper to destroy window */
async function destroyEditorWindow(targetLabel: string, callerLabel = 'main'): Promise<void> {
  await browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string, args: { label: string }) => Promise<void> } }, args: { label: string }) =>
      tauri.core.invoke('destroy_window_for_e2e', args),
    withExecuteOptions({ windowLabel: callerLabel }),
    { label: targetLabel },
  )
}

/** Helper to read WindowState.epoch */
async function getWindowEpoch(callerLabel: string, targetLabel: string): Promise<number> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string, args: { label: string }) => Promise<number> } }, args: { label: string }) =>
      tauri.core.invoke('get_window_epoch_for_e2e', args),
    withExecuteOptions({ windowLabel: callerLabel }),
    { label: targetLabel },
  )
}

describe('R8A3 Settings + Live Appearance Acceptance', () => {
  let initialLanguage: PreferencesV1['language']

  before(async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    const shell = await $('[data-testid="alizarin-shell"]')
    await shell.waitForExist({ timeout: 15000 })
    initialLanguage = (await invokeGetPreferences('main')).language
  })

  it('1. focuses Settings, isolates background controls, and restores the menu trigger on Escape', async () => {
    const trigger = await $('[data-testid="document-menu-button"]')
    await trigger.click()
    await $('[data-testid="document-menu-settings"]').click()

    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 5000 })
    await browser.waitUntil(async () => browser.execute(() =>
      document.activeElement?.getAttribute('data-testid') === 'settings-close-button',
    ))

    const aboutTrigger = await $('[data-testid="settings-about-button"]')
    await aboutTrigger.click()
    const about = await $('[data-testid="settings-about-dialog"]')
    await about.waitForDisplayed()
    await browser.waitUntil(() => browser.execute(() =>
      document.activeElement?.getAttribute('data-testid') === 'settings-about-close',
    ))
    const { version, architecture, authors, repository } = await browser.tauri.execute(
      (tauri: { core: { invoke: (command: string) => Promise<{
        version: string
        architecture: string
        authors: string
        repository: string
      }> } }) =>
        tauri.core.invoke('smoke'),
    )
    const versionLabel = await $('[data-testid="settings-version"]')
    await browser.waitUntil(async () => await versionLabel.getText() === version)
    const platform = await $('[data-testid="settings-about-platform"]').getText()
    assert.ok(platform.endsWith(` · ${architecture}`))
    assert.ok((await about.getText()).includes('MIT'))
    assert.equal(await $('[data-testid="settings-about-authors"]').getText(), authors)
    const repositoryButton = await $('[data-testid="settings-about-repository"]')
    assert.equal(await repositoryButton.getAttribute('title'), repository)
    assert.ok((await repositoryButton.getText()).includes('github.com/'))
    await browser.keys([Key.Escape])
    await about.waitForDisplayed({ reverse: true })
    assert.ok(await dialog.isDisplayed(), 'closing About returns to Settings')
    await browser.waitUntil(() => browser.execute(() =>
      document.activeElement?.getAttribute('data-testid') === 'settings-about-button',
    ))

    // Embedded WebDriver dispatches synthetic key events. Native
    // Tab and Shift+Tab traversal is covered by the real-app check.
    assert.equal(await browser.execute(() => {
      const button = document.querySelector('[data-testid="document-menu-button"]')
      const bounds = button?.getBoundingClientRect()
      if (!button || !bounds) return false
      const target = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      return !button.contains(target)
    }), true)

    await browser.keys([Key.Escape])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })
    await browser.waitUntil(async () => browser.execute(() =>
      document.activeElement?.getAttribute('data-testid') === 'document-menu-button',
    ))
  })

  it('2. document shortcuts do not fire behind open Settings dialog', async () => {
    // Record main's Documents epoch before opening Settings
    const epochBefore = await getWindowEpoch('main', 'main')

    // Open Settings via real WDIO Cmd+, shortcut
    await browser.keys([modifier, ','])

    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 5000 })

    // Dispatch Cmd+N via real WDIO keys while Settings dialog is open
    await browser.keys([modifier, 'n'])
    await browser.pause(300)

    // Dispatch Cmd+W via real WDIO keys while Settings dialog is open (§4.3, blockingDialogOpenRef)
    await browser.keys([modifier, 'w'])
    await browser.pause(300)
    const windowsDuringModal = await browser.tauri.listWindows()
    assert.ok(
      windowsDuringModal.includes('main'),
      'main window must not be closed by Cmd+W while Settings dialog is open',
    )

    // Prove Documents epoch has NOT incremented (no New transition took place behind modal)
    const epochDuring = await getWindowEpoch('main', 'main')
    assert.strictEqual(
      epochDuring,
      epochBefore,
      'Documents epoch must not increment while Settings dialog is open',
    )
    assert.strictEqual(await dialog.isDisplayed(), true)

    // Close Settings dialog via Escape
    await browser.keys([Key.Escape])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })

    // Dispatch Cmd+N now that Settings is closed
    await browser.keys([modifier, 'n'])

    // Prove New Document transition executes normally and epoch increments
    await browser.waitUntil(
      async () => {
        const epochAfter = await getWindowEpoch('main', 'main')
        return epochAfter > epochBefore
      },
      { timeout: 5000, timeoutMsg: 'expected epoch to increment after closing Settings and pressing Cmd+N' },
    )
  })

  it('3. live preferences updates sync across real windows without reload', async () => {
    // Read starting preferences
    const prefsBefore = await invokeGetPreferences('main')
    const targetTheme = prefsBefore.theme === 'pompon' ? 'paper' : 'pompon'
    const targetEditorSize =
      prefsBefore.editorTextSize >= 24
        ? prefsBefore.editorTextSize - 1
        : prefsBefore.editorTextSize + 1
    const sizeBtnTestId =
      prefsBefore.editorTextSize >= 24
        ? 'settings-text-size-decrease'
        : 'settings-text-size-increase'
    const targetWordCount = !prefsBefore.showWordCount

    // Create second real editor window
    const secondLabel = await createEditorWindow('main')
    assert.ok(secondLabel.length > 0)

    // Wait for second window to be ready
    await browser.waitUntil(
      async () => {
        const label = await browser.tauri.execute(
          (tauri: { core: { invoke: (cmd: string) => Promise<{ label: string }> } }) =>
            tauri.core.invoke('identity'),
          withExecuteOptions({ windowLabel: secondLabel }),
        )
        return label?.label === secondLabel
      },
      { timeout: 5000, timeoutMsg: 'second window must report ready' },
    )

    // Open Settings in main
    await browser.keys([modifier, ','])
    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 5000 })

    // 1. Change Theme -> targetTheme
    const themeBtn = await $(`[data-testid="settings-theme-${targetTheme}"]`)
    await themeBtn.click()

    // 2. Change Editor text size
    const sizeBtn = await $(`[data-testid="${sizeBtnTestId}"]`)
    await sizeBtn.click()

    // 3. Change Show word count -> toggle
    const wordCountSwitch = await $('[data-testid="settings-word-count-switch"]')
    await wordCountSwitch.click()

    const expectedSizeStr = `${targetEditorSize}px`

    // Verify main DOM updated immediately
    await browser.waitUntil(
      async () => {
        const mainTheme = await browser.execute(() => document.documentElement.dataset.theme)
        const mainEditorSize = await browser.execute(
          () => document.documentElement.style.getPropertyValue('--editor-size'),
        )
        return mainTheme === targetTheme && mainEditorSize === expectedSizeStr
      },
      { timeout: 3000, timeoutMsg: 'main window must update theme and text size' },
    )

    // Verify second window DOM immediately projects same theme, editor-size, and exact word-count value
    await browser.waitUntil(
      async () => {
        const secondTheme = await browser.tauri.execute(
          () => document.documentElement.dataset.theme,
          withExecuteOptions({ windowLabel: secondLabel }),
        )
        const secondEditorSize = await browser.tauri.execute(
          () => document.documentElement.style.getPropertyValue('--editor-size'),
          withExecuteOptions({ windowLabel: secondLabel }),
        )
        const secondWordCountText = await browser.tauri.execute(
          () => document.querySelector('[data-testid="titlebar-word-count"]')?.textContent?.trim() ?? null,
          withExecuteOptions({ windowLabel: secondLabel }),
        )
        const wordCountMatches = targetWordCount
          ? secondWordCountText === (prefsBefore.effectiveLanguage === 'zh-CN' ? '0 字词' : '0 words')
          : secondWordCountText === null

        return (
          secondTheme === targetTheme &&
          secondEditorSize === expectedSizeStr &&
          wordCountMatches
        )
      },
      {
        timeout: 5000,
        timeoutMsg: 'second window DOM must immediately project updated theme, editor size, and word count value',
      },
    )

    // Verify Rust preferences match
    const prefs = await invokeGetPreferences('main')
    assert.strictEqual(prefs.theme, targetTheme)
    assert.strictEqual(prefs.editorTextSize, targetEditorSize)
    assert.strictEqual(prefs.showWordCount, targetWordCount)

    // Close Settings
    await browser.keys([Key.Escape])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })

    // Clean up second window
    await destroyEditorWindow(secondLabel, 'main')
  })

  it('4. switches language across open windows and keeps the current editor and search state', async () => {
    const secondLabel = await createEditorWindow('main')
    const editorInSecond = withExecuteOptions({ windowLabel: secondLabel })
    await browser.waitUntil(async () => browser.tauri.execute(
      () => Boolean(document.querySelector('.ProseMirror[contenteditable="true"]')),
      editorInSecond,
    ))

    await browser.execute(() => {
      document.querySelector<HTMLElement>('.ProseMirror')?.focus()
      document.execCommand('insertText', false, 'Live language test')
    })
    await browser.keys([modifier, 'f'])
    const query = await $('[data-testid="find-query-input"]')
    await query.waitForDisplayed()
    await query.setValue('language')

    const readEditor = () => browser.execute(() => {
      const editor = document.querySelector('.ProseMirror')
      const selection = window.getSelection()
      return {
        content: editor?.textContent,
        anchor: selection?.anchorOffset,
        focus: selection?.focusOffset,
        scroll: editor?.closest('.overflow-auto')?.scrollTop,
      }
    })
    const before = await readEditor()
    assert.equal(before.content, 'Live language test')

    await browser.keys([modifier, ','])
    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed()
    const chooseLanguage = (option: string) => browser.execute((value) => {
      // Programmatic WebDriver option selection omits change in embedded WKWebView.
      const select = document.querySelector<HTMLSelectElement>('[data-testid="settings-language"]')!
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }, option)

    for (const [option, editorLabel] of [['zh-CN', '编辑器'], ['en', 'Editor']] as const) {
      await chooseLanguage(option)
      await browser.waitUntil(async () => browser.tauri.execute(
        () => document.documentElement.lang,
        editorInSecond,
      ).then((lang) => lang === option))
      assert.equal(await $('[data-testid="editor-pane"]').getAttribute('aria-label'), editorLabel)
      assert.equal((await invokeGetPreferences('main')).effectiveLanguage, option)
      assert.equal(await $('[data-testid="settings-about-button"]').getText(),
        option === 'zh-CN' ? '关于 Alizarin' : 'About Alizarin')
      assert.deepEqual(await readEditor(), before)
      assert.equal(await query.getValue(), 'language')
    }

    await chooseLanguage('system')
    await browser.waitUntil(async () => (await invokeGetPreferences('main')).language === 'system')
    const { effectiveLanguage } = await invokeGetPreferences('main')
    await browser.waitUntil(async () =>
      (await browser.execute(() => document.documentElement.lang)) === effectiveLanguage
      && (await browser.tauri.execute(() => document.documentElement.lang, editorInSecond)) === effectiveLanguage,
    )
    assert.equal(await $('[data-testid="editor-pane"]').getAttribute('aria-label'), effectiveLanguage === 'zh-CN' ? '编辑器' : 'Editor')
    assert.deepEqual(await readEditor(), before)
    assert.equal(await query.getValue(), 'language')
    await browser.keys([Key.Escape])
    await dialog.waitForDisplayed({ reverse: true })
    await destroyEditorWindow(secondLabel)
  })

  after(async () => {
    // Restore the shared run's initial language for subsequent specs.
    await browser.tauri.execute(
      (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, language: PreferencesV1['language']) =>
        tauri.core.invoke('update_preferences', {
          update: {
            language,
            theme: 'pure',
            editorTextSize: 16,
            showWordCount: false,
            rememberSidebarState: false,
          },
        }),
      withExecuteOptions({ windowLabel: 'main' }),
      initialLanguage,
    )
    const { effectiveLanguage } = await invokeGetPreferences('main')
    await browser.waitUntil(
      async () => {
        return browser.execute((language) => (
          document.documentElement.dataset.theme === 'pure'
          && document.documentElement.lang === language
        ), effectiveLanguage)
      },
      { timeout: 5000, timeoutMsg: 'theme and initial language must restore' },
    )
  })
})
