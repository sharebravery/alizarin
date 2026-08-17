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
  // Dismiss any Lifecycle Error dialog left open (Keep Editing / OK is safe).
  const keepEditing = await $('[data-testid="lifecycle-error-keep-editing"]')
  if (await keepEditing.isExisting()) {
    await keepEditing.click()
  }
  const errorOk = await $('[data-testid="lifecycle-error-ok"]')
  if (await errorOk.isExisting()) {
    await errorOk.click()
  }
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
    const name = await $('[data-testid="titlebar-doc-name"]').getText()
    if (name !== 'Untitled') {
      await pressCmdN()
      return false
    }
    return !(await $('[data-testid="titlebar-dirty-dot"]').isExisting())
  }, {
    timeout: 15000,
    timeoutMsg: 'main must reach a clean Untitled document',
  })

  // Ensure Files tab is active and sidebar is collapsed by default.
  const filesTab = await $('[data-testid="sidebar-tab-files"]')
  if (await filesTab.isExisting()) {
    await filesTab.click()
  }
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
