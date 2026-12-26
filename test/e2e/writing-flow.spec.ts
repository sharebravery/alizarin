import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Key } from 'webdriverio'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'
import { normalizeMainWindow } from './state'

const invoke = (command: string, args: object = {}) =>
  browser.tauri.execute((tauri: any, name: string, options: object) => tauri.core.invoke(name, options), command, args)

async function folderContext(directory: string) {
  const result = await invoke('open_folder_for_e2e', { path: directory }) as { kind: string }
  assert.equal(result.kind, 'opened')
  await browser.tauri.execute((_tauri: unknown, value: object) => (window as any).__alizarinFolder.adopt(value), result)
}

async function search(mode: 'files' | 'contents', query: string) {
  // The embedded driver may not deliver native menu accelerators. Dispatch
  // the normal renderer shortcut and use the real inputs and routing path.
  await browser.execute((key) => window.dispatchEvent(new KeyboardEvent('keydown', {
    key, metaKey: true, shiftKey: true, bubbles: true, cancelable: true,
  })), mode === 'files' ? 'o' : 'f')
  const input = $('[data-testid="directory-search-input"]')
  await input.waitForDisplayed()
  if (query) await input.setValue(query)
  return input
}

async function waitForName(name: string) {
  await browser.waitUntil(async () => await $('[data-testid="titlebar-doc-name"]').getText() === name)
}

async function waitForSearchRows(count: number) {
  await browser.waitUntil(async () => (await $$('[data-testid="directory-search-result"]')).length === count)
  return $$('[data-testid="directory-search-result"]')
}

const workspaceFile = 'writing-flow-quick-open.md'
const sharedName = '双语记录.md'

describe('Writing flow in the desktop app', () => {
  let workspace: string
  let external: string

  before(async () => {
    await normalizeMainWindow()
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    workspace = (await invoke('get_workspace_runtime') as { effectiveRoot: string }).effectiveRoot
    external = fs.mkdtempSync(path.join(os.tmpdir(), 'alizarin-writing-flow-external-'))
    for (const folder of ['Archive', 'Drafts']) {
      const notes = path.join(workspace, 'writing-flow-fixture', folder)
      fs.mkdirSync(notes, { recursive: true })
      fs.writeFileSync(path.join(notes, sharedName), `# ${folder}\n\nBefore 雨后 insight after.\n`)
    }
    fs.writeFileSync(path.join(workspace, workspaceFile), '# Quick open\n\nA separate scoped note.\n')
    fs.writeFileSync(path.join(external, 'External.md'), '# Outside Workspace\n\nKeep this external draft.\n')
    await folderContext(workspace)
  })

  after(async () => {
    await normalizeMainWindow()
    // Fixtures belong to this run. Any materialized test draft lives in the
    // process-specific Workspace and is retained as verification evidence.
    fs.rmSync(path.join(workspace, 'writing-flow-fixture'), { recursive: true, force: true })
    fs.rmSync(path.join(workspace, workspaceFile), { force: true })
    fs.rmSync(external, { recursive: true, force: true })
  })

  afterEach(async () => {
    if (await $('[data-testid="directory-search-input"]').isDisplayed()) await browser.keys(Key.Escape)
  })

  it('shows duplicate relative paths, navigates by keyboard, and restores focus on Escape', async () => {
    const editor = $('.milkdown .ProseMirror')
    await editor.click()
    const input = await search('files', '双语')
    const rows = await waitForSearchRows(2)
    assert.equal(await $('[data-testid="directory-search-status"]').getText(), '2 files')
    const copies = [await rows[0].getText(), await rows[1].getText()]
    assert.ok(copies.some((copy) => copy.includes('Archive')))
    assert.ok(copies.some((copy) => copy.includes('Drafts')))
    await browser.keys(Key.Escape)
    await input.waitForDisplayed({ reverse: true })
    await browser.waitUntil(() => browser.execute(() => document.activeElement?.classList.contains('ProseMirror') === true))

    await search('files', 'writing-flow-quick')
    await waitForSearchRows(1)
    await browser.keys(Key.ArrowDown)
    await browser.keys(Key.Enter)
    await waitForName(workspaceFile)

    await search('files', '')
    const recent = $('[data-testid="directory-search-result"]')
    await recent.waitForDisplayed()
    assert.match(await recent.getText(), /writing-flow-quick-open/)
    await browser.keys(Key.Escape)
  })

  it('opens the exact full-text hit and discards a result from a changed directory', async () => {
    await search('contents', '雨后 insight')
    const matches = await waitForSearchRows(2)
    assert.equal(await $('[data-testid="directory-search-status"]').getText(), '2 matches')
    assert.match(await matches[0].getText(), /2:|3:/)
    await matches[0].click()
    await waitForName(sharedName)
    await browser.waitUntil(() => browser.execute(() => window.getSelection()?.toString() === '雨后 insight'))
    await search('contents', '雨后 insight')
    const staleResult = (await waitForSearchRows(2))[0]
    const staleFolder = (await staleResult.getText()).includes('Archive') ? 'Archive' : 'Drafts'
    fs.renameSync(path.join(workspace, 'writing-flow-fixture', staleFolder, sharedName),
      path.join(workspace, 'writing-flow-fixture', staleFolder, 'moved.md'))
    await staleResult.click()
    await $('[data-testid="search-notice"]').waitForDisplayed()
    await waitForName(sharedName)

    await search('contents', '雨后 insight')
    await waitForSearchRows(2)
    await folderContext(external)
    await browser.waitUntil(async () => (await $('[data-testid="directory-search-status"]').getText()).includes('No results'))
    await browser.keys(Key.Escape)
  })

  it('routes external Quick Open and New through the Workspace without replacing the external document', async () => {
    await search('files', 'External')
    await (await waitForSearchRows(1))[0].click()
    await browser.waitUntil(async () => (await browser.tauri.listWindows()).length === 2)
    const secondary = (await browser.tauri.listWindows()).find((label) => label !== 'main')!
    await browser.tauri.switchWindow(secondary)
    await waitForName('External.md')
    await browser.tauri.switchWindow('main')
    await search('contents', 'Keep this external draft.')
    await (await waitForSearchRows(1))[0].click()
    await browser.tauri.switchWindow(secondary)
    await browser.waitUntil(() => browser.execute(() => window.getSelection()?.toString() === 'Keep this external draft.'))
    assert.equal((await browser.tauri.listWindows()).length, 2)
    const sidebarToggle = $('[data-testid="sidebar-toggle"]')
    if (await sidebarToggle.getAttribute('aria-pressed') !== 'true') await sidebarToggle.click()
    const newButton = $('[data-testid="sidebar-new-document"]')
    await newButton.click()

    await browser.tauri.switchWindow('main')
    await waitForName('Untitled')
    await browser.waitUntil(() => browser.execute(() => document.activeElement?.classList.contains('ProseMirror') === true))
    const before = new Set(fs.readdirSync(workspace))
    assert.equal(await browser.execute(() => document.execCommand('insertText', false, 'q')), true)
    let written: string | undefined
    await browser.waitUntil(() => {
      written = fs.readdirSync(workspace).find((name) => !before.has(name) && /^Untitled.*\.md$/.test(name))
      return !!written && fs.readFileSync(path.join(workspace, written), 'utf8') === 'q'
    })
    await browser.tauri.switchWindow(secondary)
    await waitForName('External.md')
    assert.equal(fs.readFileSync(path.join(external, 'External.md'), 'utf8'), '# Outside Workspace\n\nKeep this external draft.\n')
  })
})
