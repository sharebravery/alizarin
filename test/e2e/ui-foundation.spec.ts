// UI Foundation checkpoint real-app acceptance (docs/UI_FOUNDATION.md §15-16).
//
// Drives the migrated shadcn/ui (Base UI) surfaces in the real Tauri app:
// - macOS collapsed-sidebar traffic-light clearance and the Sidebar chrome
//   drag spacer (startup default size is covered by startup-window.spec);
// - titlebar and editor are one continuous visual plane (no bottom border);
// - overflow DropdownMenu: six commands (R6.5A adds Open Folder…),
//   Alizarin styling, Escape close,
//   keyboard Arrow/Enter activation;
// - Dirty Guard Dialog: Save initial focus, Escape, inert backdrop, Discard
//   proceeds (Tab containment / Enter activation are native keyboard
//   behavior, covered by manual real-keyboard acceptance);
// - full-height Sidebar with Files/Outline tabs, open/closed states;
// - responsive acceptance at 1260×824, 1000×700 and 720×480: no document
//   chrome overflow, menu/dialog inside the viewport, editor stays writable;
// - accessible names for icon-only controls and titlebar truncation.
//
// Native Open/Save dialogs, conflict/read/write/recovery surfaces and trusted
// Tab/Enter keystrokes require OS-native flows or real keyboard input that
// WebDriver cannot drive; those remain unit-tested and manual acceptance
// (documented in the PR).

import assert from 'node:assert'
import { Key } from 'webdriverio'
import { withExecuteOptions } from '@wdio/tauri-service'
import {
  E2E_VIEWPORT,
  readViewport,
  RESPONSIVE_VIEWPORTS,
  setLogicalViewport,
} from './viewport'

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

async function rect(selector: string): Promise<{
  top: number
  right: number
  bottom: number
  left: number
  width: number
  height: number
} | null> {
  return browser.tauri.execute(
    (_tauri: unknown, sel: string) => {
      const el = document.querySelector(sel) as HTMLElement | null
      if (!el) {
        return null
      }
      const r = el.getBoundingClientRect()
      return {
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        left: r.left,
        width: r.width,
        height: r.height,
      }
    },
    withExecuteOptions({ windowLabel: 'main' }),
    selector,
  )
}

async function menuOpen(): Promise<boolean> {
  return browser.tauri.execute(
    (_tauri: unknown) =>
      document
        .querySelector('[data-testid="document-menu"]')
        ?.getAttribute('data-open') != null,
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

async function dirtyGuardOpen(): Promise<boolean> {
  return browser.tauri.execute(
    (_tauri: unknown) =>
      document.querySelector('[data-testid="dirty-guard-save"]') != null,
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

async function isEditable(): Promise<boolean> {
  return browser.tauri.execute(
    (_tauri: unknown) =>
      (document.querySelector('.milkdown [contenteditable]') as HTMLElement | null)
        ?.isContentEditable ?? false,
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

/** Dispatch a real keydown, the way WKWebView reliably receives keys
 *  (WebDriver keystrokes do not emit the keydown events Base UI listens for). */
async function keydownOn(
  selector: string | null,
  key: string,
  init: KeyboardEventInit = {},
): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, args: { selector: string | null; key: string; init: KeyboardEventInit }) => {
      const target = args.selector
        ? document.querySelector(args.selector)
        : document.activeElement
      target?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: args.key,
          bubbles: true,
          cancelable: true,
          ...args.init,
        }),
      )
    },
    withExecuteOptions({ windowLabel: 'main' }),
    { selector, key, init },
  )
}

async function openOverflowMenu(): Promise<void> {
  // Make tests independent: if a previous step left the menu open, close it
  // before re-opening (the trigger toggles, so an open menu would just close).
  if (await menuOpen()) {
    await closeMenuWithEscape()
  }
  const trigger = await $('[data-testid="document-menu-button"]')
  await trigger.waitForExist({ timeout: 10000 })
  for (let attempt = 0; attempt < 3 && !(await menuOpen()); attempt++) {
    await trigger.click()
    try {
      await browser.waitUntil(() => menuOpen(), { timeout: 5000 })
    } catch {
      // Load-sensitive WKWebView trigger timing: retry the open.
    }
  }
  assert.equal(await menuOpen(), true, 'menu must open after retries')
}

async function closeMenuWithEscape(): Promise<void> {
  for (let attempt = 0; attempt < 3 && (await menuOpen()); attempt++) {
    await keydownOn('[data-testid="document-menu"]', 'Escape')
    await browser.waitUntil(async () => !(await menuOpen()), {
      timeout: 3000,
      timeoutMsg: 'menu must close on Escape',
    })
  }
  // Functional close (data-open absent) is the contract. Waiting for DOM
  // unmount is not reliable when the window loses OS focus: WKWebView
  // throttles rAF and Base UI's rAF-scheduled unmount can stall with a closed
  // popup lingering (environment quirk, not a product defect).
}

async function triggerNewDocument(): Promise<void> {
  await openOverflowMenu()
  const newDocument = await $('[data-testid="document-menu-new"]')
  await newDocument.click()
}

/** Wait until the active element carries the expected data-testid (Base UI
 *  applies `initialFocus` on the next animation frame). */
async function waitForFocus(testid: string): Promise<void> {
  await browser.waitUntil(async () => (await activeElementTestId()) === testid, {
    timeout: 5000,
    timeoutMsg: `expected focus on ${testid}`,
  })
}

describe('UI Foundation checkpoint in the real Tauri app', () => {
  beforeEach(async () => {
    // Ordinary E2E runs at the canonical viewport unless a test explicitly
    // concerns responsive or startup geometry (docs/E2E_TESTING.md §2).
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
  })

  it('keeps the titlebar and editor on one continuous visual plane', async () => {
    await waitForEditor()
    await setLogicalViewport(1260, 824)
    assert.equal(
      await computedStyles('.titlebar', ['border-bottom-width']).then((s) => s['border-bottom-width']),
      '0px',
      'titlebar must not paint a bottom border',
    )
    await browser.saveScreenshot('/tmp/alizarin-ui-titlebar.png')
  })

  it('opens the overflow menu with six commands, Alizarin styling, and closes on Escape', async () => {
    await openOverflowMenu()

    const menu = await $('[data-testid="document-menu"]')
    assert.equal(await menu.getAttribute('role'), 'menu')
    const items = await menu.$$('[role="menuitem"]')
    assert.equal(items.length, 6, 'menu must render exactly six commands')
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

    // Outside press closes through the primitive's modal backdrop (no custom
    // backdrop element). WKWebView WebDriver clicks do not emit pointerdown,
    // so dispatch the pointer event the primitive's dismissal handler listens
    // for, retrying until the menu reports the closed state; real-pointer
    // outside dismissal is manual acceptance.
    for (let attempt = 0; attempt < 3 && (await menuOpen()); attempt++) {
      await browser.tauri.execute(
        (_tauri: unknown) => {
          document.body.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              cancelable: true,
              button: 0,
              pointerType: 'mouse',
            }),
          )
        },
        withExecuteOptions({ windowLabel: 'main' }),
      )
      await browser.pause(300)
    }
    // The product contract is that outside press CLOSES the menu. Assert the
    // functional close (data-open absent). Waiting for DOM unmount is not
    // reliable here: when the app window loses OS focus (host desktop
    // contention), WKWebView throttles rAF and Base UI's rAF-scheduled popup
    // unmount stalls with a closed popup lingering in the DOM. That is an
    // environment quirk, not a product defect - the focused real app unmounts
    // promptly (verified by real-pointer acceptance).
    await browser.waitUntil(async () => !(await menuOpen()), {
      timeout: 5000,
      timeoutMsg: 'outside press must close the menu',
    })

    await openOverflowMenu()
    await closeMenuWithEscape()
  })

  it('activates menu commands with keyboard Arrow + Enter', async () => {
    await waitForEditor()
    await typeText('keyboard activation content')
    await browser.waitUntil(
      async () =>
        (await $('[data-testid="titlebar-doc-name"]').getText()) !== 'Untitled',
      { timeout: 5000, timeoutMsg: 'first edit must materialize' },
    )
    await typeText(' more dirty content')
    await browser.waitUntil(
      async () => await $('[data-testid="titlebar-dirty-dot"]').isExisting(),
      { timeout: 5000, timeoutMsg: 'subsequent edit must mark the document dirty' },
    )
    await openOverflowMenu()

    // Opening via the trigger focuses/highlights the first command.
    await waitForFocus('document-menu-new')

    // Arrow keys move the highlight through the list.
    await keydownOn('[data-testid="document-menu"]', 'ArrowDown')
    await browser.waitUntil(async () => {
      const highlighted = await browser.tauri.execute(
        (_tauri: unknown) =>
          document
            .querySelector('[data-testid="document-menu"] [role="menuitem"][data-highlighted]')
            ?.getAttribute('data-testid') ?? null,
        withExecuteOptions({ windowLabel: 'main' }),
      )
      return highlighted === 'document-menu-open'
    }, { timeout: 5000, timeoutMsg: 'ArrowDown must move to Open File' })
    await keydownOn('[data-testid="document-menu"]', 'ArrowUp')
    await browser.waitUntil(async () => {
      const highlighted = await browser.tauri.execute(
        (_tauri: unknown) =>
          document
            .querySelector('[data-testid="document-menu"] [role="menuitem"][data-highlighted]')
            ?.getAttribute('data-testid') ?? null,
        withExecuteOptions({ windowLabel: 'main' }),
      )
      return highlighted === 'document-menu-new'
    }, { timeout: 5000, timeoutMsg: 'ArrowUp must return to New Document' })

    // Enter activates the highlighted command -> Dirty Guard appears.
    await keydownOn(null, 'Enter')
    const save = await $('[data-testid="dirty-guard-save"]')
    await save.waitForExist({ timeout: 5000 })
    await waitForFocus('dirty-guard-save')

    // Cancel and clean up.
    await keydownOn('[role="dialog"]', 'Escape')
    await save.waitForExist({ timeout: 5000, reverse: true })
    await browser.tauri.execute(
      (_tauri: unknown) =>
        (window as unknown as {
          __alizarinEditor?: {
            getDocumentPort: () => {
              replaceMarkdown: (md: string) => unknown
            } | null
          }
        }).__alizarinEditor?.getDocumentPort()?.replaceMarkdown(''),
      withExecuteOptions({ windowLabel: 'main' }),
    )
  })

  it('dirty guard focuses Save, Escape cancels, backdrop inert, Discard proceeds', async () => {
    await waitForEditor()
    await typeText('dirty ui-foundation content')
    await browser.waitUntil(
      async () =>
        (await $('[data-testid="titlebar-doc-name"]').getText()) !== 'Untitled',
      { timeout: 5000, timeoutMsg: 'first edit must materialize' },
    )
    await typeText(' more dirty content')
    await browser.waitUntil(
      async () => await $('[data-testid="titlebar-dirty-dot"]').isExisting(),
      { timeout: 5000, timeoutMsg: 'subsequent edit must mark the document dirty' },
    )

    await triggerNewDocument()
    const save = await $('[data-testid="dirty-guard-save"]')
    await save.waitForExist({ timeout: 5000 })
    await waitForFocus('dirty-guard-save')
    const dialogName = await browser.tauri.execute(
      (_tauri: unknown) => {
        const dialog = document.querySelector('[role="dialog"]')
        const labelledBy = dialog?.getAttribute('aria-labelledby') ?? ''
        return document.getElementById(labelledBy)?.textContent ?? null
      },
      withExecuteOptions({ windowLabel: 'main' }),
    )
    assert.equal(dialogName, 'Save changes?', 'dialog must expose its accessible name')

    // Backdrop clicks are inert: the dialog stays open and no action runs.
    await browser.tauri.execute(
      (_tauri: unknown) => {
        document
          .querySelector('.lifecycle-backdrop')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      },
      withExecuteOptions({ windowLabel: 'main' }),
    )
    assert.equal(await dirtyGuardOpen(), true, 'backdrop click must not close the dialog')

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
    ])
    assert.equal(saveStyle['background-color'], 'rgb(29, 29, 31)', 'Save must be ink-primary')
    assert.equal(saveStyle.color, 'rgb(255, 255, 255)', 'Save text must be paper')
    // The content must stack above the backdrop so real pointer clicks reach
    // the buttons (regression: backdrop z-60 used to cover the z-50 content).
    const backdropZ = await computedStyles('.lifecycle-backdrop', ['z-index'])
    const dialogZ = await computedStyles('.lifecycle-dialog', ['z-index'])
    assert.ok(
      parseInt(dialogZ['z-index'], 10) > parseInt(backdropZ['z-index'], 10),
      'dialog content must stack above its backdrop',
    )
    await browser.saveScreenshot('/tmp/alizarin-ui-dirty-guard.png')

    // Escape cancels; the document and its dirty content are untouched.
    await keydownOn('[role="dialog"]', 'Escape')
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

    // Discard authorizes only the pending New transition and leaves the
    // editor writable. (Tab containment and Enter activation are native
    // keyboard behavior: WKWebView ignores WebDriver keystrokes, so they are
    // covered by the Base UI modal trap + native Button semantics and manual
    // real-keyboard acceptance rather than synthetic events.)
    await triggerNewDocument()
    await save.waitForExist({ timeout: 5000 })
    await waitForFocus('dirty-guard-save')
    const discard = await $('[data-testid="dirty-guard-discard"]')
    await discard.click()
    await save.waitForExist({ timeout: 5000, reverse: true })
    assert.equal(await dirtyGuardOpen(), false)
    assert.equal(await isEditable(), true, 'editor must remain writable after Discard')
  })

  it('sidebar is a full-height left surface with Files/Outline tabs', async () => {
    const toggle = await $('[aria-label="Toggle sidebar"]')
    await toggle.click()
    const sidebar = await $('[aria-label="Sidebar"]')
    await sidebar.waitForExist({ timeout: 5000 })

    const asideRect = await rect('[aria-label="Sidebar"]')
    const viewport = await readViewport()
    assert.ok(asideRect, 'sidebar must exist')
    assert.equal(asideRect.top, 0, 'sidebar must start at the window top')
    assert.ok(
      Math.abs(asideRect.bottom - viewport.height) <= 1,
      `sidebar must reach the window bottom, got ${asideRect.bottom} vs ${viewport.height}`,
    )
    const asideStyle = await computedStyles('[aria-label="Sidebar"]', [
      'border-right-width',
      'border-right-color',
      'background-color',
    ])
    assert.equal(asideStyle['border-right-width'], '1px', 'sidebar divider must run full height')
    assert.equal(asideStyle['border-right-color'], 'rgba(29, 29, 31, 0.075)')
    assert.equal(asideStyle['background-color'], 'rgb(251, 251, 252)', 'sidebar must be paper-raised')

    // The top chrome spacer clears the native traffic lights and is the only
    // drag region in the Sidebar.
    const spacerRect = await rect('[aria-label="Sidebar"] [data-tauri-drag-region]')
    assert.ok(spacerRect, 'sidebar chrome spacer must exist')
    assert.equal(spacerRect.top, 0, 'chrome spacer must start at the window top')
    assert.ok(
      Math.abs(spacerRect.height - 42) <= 1,
      `chrome spacer must be titlebar height, got ${spacerRect.height}`,
    )
    const openPadding = await computedStyles('.titlebar', ['padding-left'])
    assert.equal(
      openPadding['padding-left'],
      '11px',
      'open sidebar must not need titlebar traffic-light clearance',
    )

    // Files / Outline switch through the shadcn Tabs primitive.
    const tablist = await $('[role="tablist"]')
    assert.ok(await tablist.isExisting(), 'tabs must expose a tablist')
    const filesTab = await $('[role="tab"]:nth-child(1)')
    const outlineTab = await $('[role="tab"]:nth-child(2)')
    assert.equal(await filesTab.getAttribute('aria-selected'), 'true')
    assert.equal(await outlineTab.getAttribute('aria-selected'), 'false')
    await outlineTab.click()
    assert.equal(await outlineTab.getAttribute('aria-selected'), 'true')
    assert.equal(await filesTab.getAttribute('aria-selected'), 'false')

    // Keyboard navigation moves focus to the tab. WKWebView does not apply
    // `:focus-visible` to WebDriver-driven focus, so the visible ring is
    // verified at the styling contract level here and manually with a real
    // keyboard in acceptance (the primitive carries the focus-visible ring).
    await browser.keys([Key.ArrowRight])
    await browser.waitUntil(async () => {
      const activeRole = await browser.tauri.execute(
        (_tauri: unknown) => document.activeElement?.getAttribute('role') ?? null,
        withExecuteOptions({ windowLabel: 'main' }),
      )
      return activeRole === 'tab'
    }, { timeout: 5000, timeoutMsg: 'ArrowRight must focus a tab' })
    const tabClassName = await browser.tauri.execute(
      (_tauri: unknown) => document.activeElement?.getAttribute('class') ?? '',
      withExecuteOptions({ windowLabel: 'main' }),
    )
    assert.ok(
      tabClassName.includes('focus-visible:outline-2'),
      'tab must carry the focus-visible ring styling',
    )

    await filesTab.click()
    assert.equal(await filesTab.getAttribute('aria-selected'), 'true')

    // Close the sidebar again for later tests.
    await toggle.click()
    await browser.waitUntil(async () => {
      const r = await rect('[aria-label="Sidebar"]')
      return r ? r.width === 0 : false
    }, { timeout: 5000, timeoutMsg: 'sidebar must collapse' })
    const platform = await browser.tauri.execute(
      (_tauri: unknown) => document.documentElement.dataset.platform ?? '',
      withExecuteOptions({ windowLabel: 'main' }),
    )
    if (platform === 'darwin') {
      const collapsedPadding = await computedStyles('.titlebar', ['padding-left'])
      assert.equal(
        collapsedPadding['padding-left'],
        '78px',
        'collapsing the sidebar must restore titlebar traffic-light clearance',
      )
    }
  })

  it('responsive acceptance at 1260x824, 1000x700 and 720x480 without chrome overflow', async () => {
    for (const { width, height } of RESPONSIVE_VIEWPORTS) {
      await setLogicalViewport(width, height)

      const viewport = await readViewport()
      assert.equal(viewport.width, width, `viewport width must be ${width}`)
      assert.equal(viewport.height, height, `viewport height must be ${height}`)

      const titlebar = await rect('.titlebar')
      const editor = await rect('[data-testid="editor-pane"]')
      assert.ok(titlebar, 'titlebar must exist')
      assert.ok(editor, 'editor must exist')
      assert.ok(
        titlebar.right <= viewport.width && titlebar.left >= 0,
        'titlebar must fit inside the window',
      )
      assert.ok(editor.width > 200, `editor must stay writable at ${width}x${height}`)

      // Sidebar stays usable when open at every accepted size.
      const toggle = await $('[aria-label="Toggle sidebar"]')
      await toggle.click()
      const sidebarRect = await rect('[aria-label="Sidebar"]')
      assert.ok(sidebarRect && sidebarRect.width > 0, 'sidebar must open')
      assert.ok(
        sidebarRect.right <= viewport.width,
        'sidebar must not overflow the window',
      )
      const tabsVisible = await $('[role="tablist"]').isDisplayed()
      assert.equal(tabsVisible, true, 'sidebar tabs must be usable when open')
      await toggle.click()

      // Menu and dialog stay inside the viewport at the minimum size.
      if (width === 720) {
        await openOverflowMenu()
        const menuRect = await rect('[data-testid="document-menu"]')
        assert.ok(menuRect, 'menu must exist')
        assert.ok(
          menuRect.left >= 0 && menuRect.right <= viewport.width,
          'menu must stay inside the viewport',
        )
        await closeMenuWithEscape()
      }
    }
  })

  it('icon-only controls and titlebar status carry accessible names', async () => {
    const toggle = await $('[aria-label="Toggle sidebar"]')
    assert.equal(await toggle.getAttribute('aria-label'), 'Toggle sidebar')
    const menuButton = await $('[data-testid="document-menu-button"]')
    assert.ok(await menuButton.getAttribute('aria-label'), 'overflow button must be named')
    assert.equal(await menuButton.getAttribute('aria-haspopup'), 'menu')

    const nameStyle = await computedStyles('[data-testid="titlebar-doc-name"]', [
      'overflow',
      'text-overflow',
      'white-space',
    ])
    assert.equal(nameStyle.overflow, 'hidden', 'document name must truncate, not push controls')
    assert.equal(nameStyle['text-overflow'], 'ellipsis')
    assert.equal(nameStyle['white-space'], 'nowrap')
  })
})
