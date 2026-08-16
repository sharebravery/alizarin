// R6.5B1 Default workspace first-edit materialization (R6_5_QUIET_PERSISTENCE.md §5-8).
//
// Desktop E2E acceptance on the real Tauri runtime:
//
//   pristine Untitled window
//   → first user edit
//   → materializes into default workspace as Untitled.md (or Untitled N.md)
//   → titlebar shows filename, dirty dot disappears
//   → file exists on disk with exact written text
//   → subsequent edit marks document dirty
//   → Cmd+S saves active session, dirty dot disappears, disk file updated

import assert from 'node:assert'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { withExecuteOptions } from '@wdio/tauri-service'
import { normalizeMainWindow } from './state'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'

const EDITOR_SEL = '.milkdown [contenteditable]'

async function pressCmdS(): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown) => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 's',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    },
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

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

describe('R6.5B1 Default workspace first-edit materialization (real app)', () => {
  it('quietly materializes Untitled on first edit and persists without UI disruption', async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    await normalizeMainWindow()

    const editor = await $(EDITOR_SEL)
    await editor.waitForExist({ timeout: 15000 })

    const docName = await $('[data-testid="titlebar-doc-name"]')

    // 1) First user edit on pristine Untitled
    await typeText('main', '# Materialized Header\n')

    // 2) Titlebar doc name quietly transitions from "Untitled" to "Untitled.md" (or Untitled N.md)
    await browser.waitUntil(
      async () => {
        const name = await docName.getText()
        return name.startsWith('Untitled') && name.endsWith('.md')
      },
      { timeout: 10000, timeoutMsg: 'first edit must materialize to an Untitled*.md file' },
    )

    const materializedFileName = await docName.getText()

    // 3) Dirty dot is cleared upon materialization success
    await browser.waitUntil(
      async () => !(await $('[data-testid="titlebar-dirty-dot"]').isExisting()),
      { timeout: 5000, timeoutMsg: 'materialization must clear dirty state' },
    )

    // 4) Verify the file exists in ~/Documents/Alizarin
    const defaultWorkspaceDir = join(homedir(), 'Documents', 'Alizarin')
    const materializedFilePath = join(defaultWorkspaceDir, materializedFileName)
    assert.ok(
      existsSync(materializedFilePath),
      `materialized file must exist at ${materializedFilePath}`,
    )

    const diskBytes = readFileSync(materializedFilePath, 'utf8')
    assert.ok(
      diskBytes.includes('# Materialized Header'),
      'disk file must contain the typed content',
    )

    // 5) Subsequent edit marks the document dirty
    await typeText('main', 'Extra paragraph text\n')
    await browser.waitUntil(
      async () => await $('[data-testid="titlebar-dirty-dot"]').isExisting(),
      { timeout: 5000, timeoutMsg: 'subsequent edit must mark the document dirty' },
    )

    // 6) Normal Save (Cmd+S) saves the active FileSession and clears dirty
    await pressCmdS()
    await browser.waitUntil(
      async () => !(await $('[data-testid="titlebar-dirty-dot"]').isExisting()),
      { timeout: 5000, timeoutMsg: 'Cmd+S must save and clear dirty dot' },
    )

    const updatedDiskBytes = readFileSync(materializedFilePath, 'utf8')
    assert.ok(
      updatedDiskBytes.includes('Extra paragraph text'),
      'disk file must be updated on Save',
    )
  })
})
