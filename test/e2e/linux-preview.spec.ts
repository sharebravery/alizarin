import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'

describe('Ubuntu WebKitGTK preview', () => {
  it('materializes text from the real editor into the runtime Workspace', async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    const editor = await $('.milkdown [contenteditable]')
    await editor.waitForDisplayed()
    const runtime = await browser.tauri.execute(
      (tauri: { core: { invoke: (command: string) => Promise<{ effectiveRoot: string }> } }) =>
        tauri.core.invoke('get_workspace_runtime'),
    )
    assert.ok(runtime?.effectiveRoot)
    const root = runtime.effectiveRoot
    assert.ok(root.endsWith('/Alizarin'))
    assert.match(String(await browser.execute(() => navigator.userAgent)), /Linux.*AppleWebKit/)

    await browser.execute(() => {
      const editor = document.querySelector<HTMLElement>('.milkdown [contenteditable]')!
      editor.focus()
      document.execCommand('insertText', false, 'WebKitGTK editor preview')
    })
    await browser.waitUntil(
      () => readdirSync(root).filter(name => name.endsWith('.md')).some(name =>
        readFileSync(`${root}/${name}`, 'utf8').includes('WebKitGTK editor preview'),
      ),
      { timeoutMsg: 'WebKitGTK saves the first editor change into the Workspace' },
    )
  })
})
