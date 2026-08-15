// R6 UI Foundation real-app verification.
//
// Drives the migrated shadcn/ui (Base UI) surfaces in the real Tauri app:
// - the titlebar and editor are one continuous visual plane (DESIGN_HANDOFF
//   §8): the titlebar must not paint a bottom border/divider;
// - the overflow DropdownMenu opens with all five commands and closes on
//   Escape without running a command;
// - the Dirty Guard Dialog (Base UI Dialog) keeps the lifecycle contract:
//   Save is focused on open, Escape cancels, backdrop clicks are inert, and
//   Discard proceeds with the pending transition only.
//
// Runs between windows.spec and editor.spec (which creates a second window).

import assert from 'node:assert'
import { withExecuteOptions } from '@wdio/tauri-service'

const EDITOR_SEL = '.milkdown [contenteditable]'

async function waitForEditor(): Promise<void> {
  await browser.tauri.switchWindow('main')
  const ed = await $(EDITOR_SEL)
  await ed.waitForExist({ timeout: 15000 })
}

/** Type text through the real input path so the document becomes dirty. */
async function typeText(text: string): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, md: string) => {
      const el = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
      if (!el) return
      el.focus()
      document.execCommand('insertText', false, md)
    },
    withExecuteOptions({ windowLabel: 'main' }),
    text,
  )
}

async function activeElementTestId(): Promise<string | null> {
  return browser.tauri.execute(
    (_tauri: unknown) => document.activeElement?.getAttribute('data-testid') ?? null,
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

async function titlebarBorderBottomWidth(): Promise<string> {
  return browser.tauri.execute(
    (_tauri: unknown) => {
      const bar = document.querySelector('.titlebar') as HTMLElement | null
      return bar ? getComputedStyle(bar).borderBottomWidth : ''
    },
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

async function computedStyles(
  selector: string,
  properties: string[],
): Promise<Record<string, string>> {
  return browser.tauri.execute(
    (_tauri: unknown, args: { selector: string; properties: string[] }) => {
      const el = document.querySelector(args.selector) as HTMLElement | null
      if (!el) {
        return {}
      }
      const style = getComputedStyle(el)
      return Object.fromEntries(args.properties.map((p) => [p, style.getPropertyValue(p)]))
    },
    withExecuteOptions({ windowLabel: 'main' }),
    { selector, properties },
  )
}

async function dirtyGuardOpen(): Promise<boolean> {
  return browser.tauri.execute(
    (_tauri: unknown) =>
      document.querySelector('[data-testid="dirty-guard-save"]') != null,
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

/** Dispatch a real Escape keydown, the way WKWebView reliably receives keys
 *  (WebDriver keystrokes do not emit the keydown events Base UI listens for). */
async function pressEscapeOnActiveSurface(): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown) => {
      const target =
        document.querySelector('[role="dialog"]') ??
        document.querySelector('[data-testid="document-menu"]') ??
        document.body
      target.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      )
    },
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

async function openOverflowMenu(): Promise<void> {
  // Make tests independent: if a previous step left the menu open, close it
  // before re-opening (the trigger toggles, so an open menu would just close).
  const alreadyOpen = await browser.tauri.execute(
    (_tauri: unknown) =>
      document
        .querySelector('[data-testid="document-menu"]')
        ?.getAttribute('data-open') != null,
    withExecuteOptions({ windowLabel: 'main' }),
  )
  if (alreadyOpen) {
    await closeMenuWithEscape()
  }
  const trigger = await $('[data-testid="document-menu-button"]')
  await trigger.waitForExist({ timeout: 10000 })
  await trigger.click()
  const menu = await $('[data-testid="document-menu"]')
  await menu.waitForExist({ timeout: 5000 })
  // Wait until the popup reports the open state so Base UI's dismiss listener
  // is attached before we exercise Escape.
  await browser.waitUntil(
    async () =>
      browser.tauri.execute(
        (_tauri: unknown) =>
          document
            .querySelector('[data-testid="document-menu"]')
            ?.getAttribute('data-open') != null,
        withExecuteOptions({ windowLabel: 'main' }),
      ),
    { timeout: 5000, timeoutMsg: 'menu must reach the open state' },
  )
}

/** Wait until the active element carries the expected data-testid (Base UI
 *  applies `initialFocus` on the next animation frame). */
async function waitForFocus(testid: string): Promise<void> {
  await browser.waitUntil(
    async () => (await activeElementTestId()) === testid,
    {
      timeout: 5000,
      timeoutMsg: `expected focus on ${testid}`,
    },
  )
}

async function triggerNewDocument(): Promise<void> {
  await openOverflowMenu()
  const newDocument = await $('[data-testid="document-menu-new"]')
  await newDocument.click()
}

/** Close the open overflow menu with Escape, tolerating the primitive's
 *  close-transition timing under load (retries until the popup reports the
 *  closed state and unmounts). */
async function closeMenuWithEscape(): Promise<void> {
  const menu = await $('[data-testid="document-menu"]')
  for (let attempt = 0; attempt < 3 && (await menu.isExisting()); attempt++) {
    const wasOpen = await browser.tauri.execute(
      (_tauri: unknown) =>
        document
          .querySelector('[data-testid="document-menu"]')
          ?.getAttribute('data-open') != null,
      withExecuteOptions({ windowLabel: 'main' }),
    )
    if (!wasOpen) {
      break
    }
    await pressEscapeOnActiveSurface()
    await browser.waitUntil(
      async () =>
        !(await browser.tauri.execute(
          (_tauri: unknown) =>
            document
              .querySelector('[data-testid="document-menu"]')
              ?.getAttribute('data-open') != null,
          withExecuteOptions({ windowLabel: 'main' }),
        )),
      { timeout: 3000, timeoutMsg: 'menu must close on Escape' },
    )
  }
  await menu.waitForExist({ timeout: 5000, reverse: true })
}

describe('R6 UI Foundation in the real Tauri app', () => {
  it('keeps the titlebar and editor on one continuous visual plane', async () => {
    await waitForEditor()
    assert.equal(await titlebarBorderBottomWidth(), '0px', 'titlebar must not paint a bottom border')
    await browser.saveScreenshot('/tmp/alizarin-ui-titlebar.png')
  })

  it('opens the overflow menu with all five commands and closes on Escape', async () => {
    await openOverflowMenu()

    const menu = await $('[data-testid="document-menu"]')
    assert.equal(await menu.getAttribute('role'), 'menu')
    const items = await menu.$$('button')
    assert.equal(items.length, 5, 'menu must render exactly five commands')
    // Alizarin overflow menu styling, not default shadcn visuals.
    const menuStyle = await computedStyles('[data-testid="document-menu"]', [
      'width',
      'border-radius',
      'background-color',
      'border-top-color',
      'backdrop-filter',
    ])
    assert.equal(menuStyle.width, '182px', 'menu must keep the Alizarin width')
    assert.equal(menuStyle['border-radius'], '9px', 'menu must keep the Alizarin radius')
    assert.equal(menuStyle['background-color'], 'color(srgb 1 1 1 / 0.96)')
    assert.equal(menuStyle['border-top-color'], 'rgba(29, 29, 31, 0.114)')
    assert.ok(
      menuStyle['backdrop-filter'].includes('blur(16px)'),
      `menu must keep the Alizarin backdrop blur, got ${menuStyle['backdrop-filter']}`,
    )
    await browser.saveScreenshot('/tmp/alizarin-ui-menu.png')

    await closeMenuWithEscape()
  })

  it('dirty guard focuses Save, Escape cancels, backdrop is inert, Discard proceeds', async () => {
    await waitForEditor()
    await typeText('dirty ui-foundation content')

    // New Document while dirty -> Dirty Guard.
    await triggerNewDocument()
    const save = await $('[data-testid="dirty-guard-save"]')
    await save.waitForExist({ timeout: 5000 })
    await waitForFocus('dirty-guard-save')
    // Alizarin lifecycle dialog language on the Base UI Dialog primitive.
    const dialogStyle = await computedStyles('.lifecycle-dialog', [
      'width',
      'border-radius',
      'background-color',
    ])
    assert.equal(dialogStyle.width, '320px', 'dialog must keep the Alizarin width')
    assert.equal(dialogStyle['border-radius'], '12px', 'dialog must keep the Alizarin radius')
    assert.equal(dialogStyle['background-color'], 'rgb(255, 255, 255)')
    const saveStyle = await computedStyles('[data-testid="dirty-guard-save"]', [
      'background-color',
      'color',
      'border-top-color',
    ])
    assert.equal(saveStyle['background-color'], 'rgb(29, 29, 31)', 'Save must be ink-primary')
    assert.equal(saveStyle.color, 'rgb(255, 255, 255)', 'Save text must be paper')
    await browser.saveScreenshot('/tmp/alizarin-ui-dirty-guard.png')

    // Escape cancels; the document and its dirty content are untouched.
    await pressEscapeOnActiveSurface()
    await save.waitForExist({ timeout: 5000, reverse: true })
    assert.equal(await dirtyGuardOpen(), false)
    const contentAfterEscape = await browser.tauri.execute(
      (_tauri: unknown) =>
        (window as unknown as {
          __alizarinEditor?: {
            getDocumentPort: () => {
              getMarkdown: () => { ok: true; markdown: string } | { ok: false; message: string } | null
            } | null
          }
        }).__alizarinEditor?.getDocumentPort()?.getMarkdown() ?? null,
      withExecuteOptions({ windowLabel: 'main' }),
    )
    assert.ok(
      contentAfterEscape && contentAfterEscape.ok === true
        ? contentAfterEscape.markdown.includes('dirty ui-foundation content')
        : false,
      'Escape must cancel without touching the dirty document',
    )

    // Backdrop clicks are inert: the dialog stays open and no action runs.
    await triggerNewDocument()
    await save.waitForExist({ timeout: 5000 })
    await browser.tauri.execute(
      (_tauri: unknown) => {
        document
          .querySelector('.lifecycle-backdrop')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      },
      withExecuteOptions({ windowLabel: 'main' }),
    )
    assert.equal(await dirtyGuardOpen(), true, 'backdrop click must not close the dialog')

    // Discard authorizes only the pending New transition.
    const discard = await $('[data-testid="dirty-guard-discard"]')
    await discard.click()
    await save.waitForExist({ timeout: 5000, reverse: true })
    assert.equal(await dirtyGuardOpen(), false)
  })
})
