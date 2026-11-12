// Shared desktop E2E state normalization (docs/E2E_TESTING.md §10).
//
// The whole suite shares ONE Tauri app instance, so specs must not depend on
// the document/sidebar state left behind by earlier specs. `normalizeMainWindow`
// returns the main window to the approved fresh state through production paths
// only:
//
//   close any open Dirty Guard with Cancel (safe)
//   → New (Cmd+N), resolving any Dirty Guard with Discard
//   → clean Untitled document
//   → sidebar collapsed (approved default)

import { withExecuteOptions } from '@wdio/tauri-service'

async function pressCmdN(): Promise<void> {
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
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

/** Reset main to a clean Untitled document with the sidebar collapsed. */
export async function normalizeMainWindow(): Promise<void> {
  await browser.tauri.switchWindow('main')

  // Clean up any remaining secondary windows from prior tests
  const windows = await browser.tauri.listWindows()
  for (const win of windows) {
    if (win !== 'main') {
      try {
        await browser.tauri.execute(
          (tauri: { core: { invoke: (cmd: string, args: { label: string }) => Promise<void> } }, label: string) =>
            tauri.core.invoke('destroy_window_for_e2e', { label }),
          withExecuteOptions({ windowLabel: 'main' }),
          win,
        )
      } catch {}
    }
  }

  // Restore theme to pure if modified
  const currentTheme = await browser.execute(() => document.documentElement.dataset.theme)
  if (currentTheme && currentTheme !== 'pure') {
    await browser.tauri.execute(
      (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }) =>
        tauri.core.invoke('update_preferences', {
          update: {
            theme: 'pure',
            editorTextSize: 16,
            showWordCount: false,
            rememberSidebarState: false,
          },
        }),
      withExecuteOptions({ windowLabel: 'main' }),
    )
    await browser.waitUntil(
      async () => (await browser.execute(() => document.documentElement.dataset.theme)) === 'pure',
      { timeout: 5000 },
    )
  }

  const docNameEl = await $('[data-testid="titlebar-doc-name"]')
  await docNameEl.waitForExist({ timeout: 15000 })

  // Close any Dirty Guard left open by a previous spec (Cancel is safe).
  const guardCancel = await $('[data-testid="dirty-guard-cancel"]')
  if (await guardCancel.isExisting()) {
    await guardCancel.click()
    await guardCancel.waitForExist({ timeout: 5000, reverse: true })
  }

  // Reach a clean Untitled document through the production New path.
  await pressCmdN()
  await browser.waitUntil(async () => {
    const discard = await $('[data-testid="dirty-guard-discard"]')
    if (await discard.isExisting()) {
      await discard.click()
      return false
    }
    const docNameEl = await $('[data-testid="titlebar-doc-name"]')
    if (!(await docNameEl.isExisting())) return false
    return (
      (await docNameEl.getText()) === 'Untitled' &&
      !(await $('[data-testid="titlebar-dirty-dot"]').isExisting())
    )
  }, {
    timeout: 15000,
    timeoutMsg: 'main must reach a clean Untitled document',
  })

  // Sidebar collapsed by default.
  const toggle = await $('[data-testid="sidebar-toggle"]')
  if ((await toggle.getAttribute('aria-pressed')) === 'true') {
    await toggle.click()
  }
  await browser.waitUntil(
    async () =>
      (await $('[data-testid="sidebar-toggle"]').getAttribute('aria-pressed')) === 'false',
    { timeout: 5000, timeoutMsg: 'sidebar must be collapsed' },
  )
}
