// R8B2 focused real-Tauri/macOS drag acceptance.
//
// The move is initiated exclusively by system-level CoreGraphics events from
// `native-drag.swift`. No synthetic JS PointerEvent/W3C action is used as product
// evidence. The fixture enters through the existing feature-gated FolderContext
// setup seam; listing, Pointer Events handlers, controller identity lane and Rust
// B1 move core are production paths.

import assert from 'node:assert'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withExecuteOptions } from '@wdio/tauri-service'
import { setLogicalViewport } from './viewport'
import { normalizeMainWindow } from './state'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const NATIVE_DRAG_BIN = path.resolve(__dirname, 'native-drag')

execFileSync('swiftc', [
  '-O',
  path.resolve(__dirname, 'native-drag.swift'),
  '-o',
  NATIVE_DRAG_BIN,
])

describe('R8B2 real WKWebView pointer drag-to-move', () => {
  it('moves a Markdown file into a folder from trusted system-level CGEvent input', async () => {
    await browser.tauri.switchWindow('main')
    await setLogicalViewport(1000, 700)
    await normalizeMainWindow()

    const fixture = mkdtempSync(path.join(tmpdir(), 'alizarin-r8b2-drag-'))
    const source = path.join(fixture, 'a.md')
    const destination = path.join(fixture, 'dest')
    writeFileSync(source, '# drag me\n', 'utf8')
    mkdirSync(destination)

    try {
      const opened = (await browser.tauri.execute(
        (
          tauri: {
            core: {
              invoke: (cmd: string, args: unknown) => Promise<unknown>
            }
          },
          fixturePath: string,
        ) => tauri.core.invoke('open_folder_for_e2e', { path: fixturePath }),
        withExecuteOptions({ windowLabel: 'main' }),
        fixture,
      )) as {
        kind: string
        displayName: string
        children: Array<{ id: string; name: string; kind: string }>
      }
      assert.equal(opened.kind, 'opened')

      await browser.tauri.execute(
        (_tauri: unknown, result: unknown) => {
          ;(window as unknown as {
            __alizarinFolder?: { adopt: (value: unknown) => void }
          }).__alizarinFolder?.adopt(result)
        },
        withExecuteOptions({ windowLabel: 'main' }),
        { displayName: opened.displayName, children: opened.children },
      )

      const sidebar = await $('[data-testid="sidebar"]')
      if ((await sidebar.getAttribute('data-state')) !== 'expanded') {
        await $('[data-testid="sidebar-toggle"]').click()
      }
      await browser.waitUntil(
        async () =>
          (await $('[data-testid="sidebar"]').getAttribute('data-state')) ===
          'expanded',
        { timeout: 5000, timeoutMsg: 'Sidebar must be expanded for drag' },
      )
      await $('[data-testid="sidebar-tab-files"]').click()

      const sourceRow = await $('[data-testid="file-row"][data-entry-id="a.md"]')
      const destinationRow = await $('[data-testid="folder-row"][data-entry-id="dest"]')
      await sourceRow.waitForExist({ timeout: 10000 })
      await destinationRow.waitForExist({ timeout: 10000 })
      await browser.waitUntil(
        async () =>
          (await sourceRow.isDisplayed()) && (await destinationRow.isDisplayed()),
        { timeout: 5000, timeoutMsg: 'source and destination rows must be visible' },
      )

      // Wait for any sidebar CSS expansion transition to finish before measuring geometry
      await browser.pause(250)

      // The embedded WebDriver may report zero element rectangles in WKWebView.
      // Read-only renderer geometry stays in CSS/logical coordinates and is
      // used only to aim the external system-level CGEvent input.
      const geometry = await browser.tauri.execute(
        () => {
          const sourceElement = document.querySelector(
            '[data-testid="file-row"][data-entry-id="a.md"]',
          ) as HTMLElement | null
          const destinationElement = document.querySelector(
            '[data-testid="folder-row"][data-entry-id="dest"]',
          ) as HTMLElement | null
          if (!sourceElement || !destinationElement) return null
          const sourceRect = sourceElement.getBoundingClientRect()
          const destinationRect = destinationElement.getBoundingClientRect()
          const log: string[] = []
          ;(
            window as unknown as { __R8B2_DRAG_EVENTS__?: string[] }
          ).__R8B2_DRAG_EVENTS__ = log
          for (const type of [
            'pointerdown',
            'pointermove',
            'pointerup',
            'mousedown',
            'mousemove',
            'mouseup',
          ]) {
            window.addEventListener(
              type,
              (event) => {
                const target = event.target as HTMLElement | null
                log.push(
                  `${type}:trusted=${event.isTrusted}:target=${target?.dataset.entryId ?? target?.dataset.testid ?? 'unknown'}`,
                )
              },
              { capture: true },
            )
          }
          return {
            startX: sourceRect.x + sourceRect.width / 2,
            startY: sourceRect.y + sourceRect.height / 2,
            endX: destinationRect.x + destinationRect.width / 2,
            endY: destinationRect.y + destinationRect.height / 2,
            sourceHit:
              (
                document.elementFromPoint(
                  sourceRect.x + sourceRect.width / 2,
                  sourceRect.y + sourceRect.height / 2,
                ) as HTMLElement | null
              )?.closest<HTMLElement>('[data-entry-id]')?.dataset.entryId ??
              null,
            destinationHit:
              (
                document.elementFromPoint(
                  destinationRect.x + destinationRect.width / 2,
                  destinationRect.y + destinationRect.height / 2,
                ) as HTMLElement | null
              )?.closest<HTMLElement>('[data-entry-id]')?.dataset.entryId ??
              null,
          }
        },
        withExecuteOptions({ windowLabel: 'main' }),
      )
      assert.ok(geometry, 'renderer must provide non-empty row geometry')
      assert.equal(geometry.sourceHit, 'a.md', 'source coordinate must hit a.md')
      assert.equal(
        geometry.destinationHit,
        'dest',
        'destination coordinate must hit dest',
      )

      // Focused generation regression: begin one local pointer gesture, replace
      // the mounted Files presentation through the existing E2E FolderContext
      // adoption seam, then release over the same relative id. The old gesture
      // must not retarget the replacement generation. This synthetic sub-check
      // does not stand in for real-drag acceptance below.
      await browser.tauri.execute(
        (
          _tauri: unknown,
          coordinates: {
            startX: number
            startY: number
            endX: number
            endY: number
          },
          replacement: unknown,
        ) => {
          const sourceElement = document.querySelector(
            '[data-testid="file-row"][data-entry-id="a.md"]',
          ) as HTMLElement | null
          if (!sourceElement) throw new Error('stale-drag source missing')
          const pointerId = 71
          sourceElement.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              button: 0,
              pointerId,
              isPrimary: true,
              clientX: coordinates.startX,
              clientY: coordinates.startY,
            }),
          )
          window.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              buttons: 1,
              pointerId,
              isPrimary: true,
              clientX: coordinates.endX,
              clientY: coordinates.endY,
            }),
          )
          ;(window as unknown as {
            __alizarinFolder?: { adopt: (value: unknown) => void }
          }).__alizarinFolder?.adopt(replacement)
          window.dispatchEvent(
            new PointerEvent('pointerup', {
              bubbles: true,
              button: 0,
              pointerId,
              isPrimary: true,
              clientX: coordinates.endX,
              clientY: coordinates.endY,
            }),
          )
        },
        withExecuteOptions({ windowLabel: 'main' }),
        geometry,
        { displayName: opened.displayName, children: opened.children },
      )
      await browser.pause(100)
      assert.equal(
        existsSync(source),
        true,
        'stale pointer gesture must not mutate the replacement generation',
      )
      assert.equal(existsSync(path.join(destination, 'a.md')), false)

      const startX = Math.round(geometry.startX)
      const startY = Math.round(geometry.startY)
      const endX = Math.round(geometry.endX)
      const endY = Math.round(geometry.endY)

      execFileSync(NATIVE_DRAG_BIN, [
        String(startX),
        String(startY),
        String(endX),
        String(endY),
        '24',
        '18',
      ])

      try {
        await browser.waitUntil(() => existsSync(path.join(destination, 'a.md')), {
          timeout: 10000,
          timeoutMsg:
            'trusted CGEvent pointer drag must invoke the production B1 move into dest',
        })
      } catch (error) {
        const events = await browser.tauri.execute(
          () =>
            (window as unknown as { __R8B2_DRAG_EVENTS__?: string[] })
              .__R8B2_DRAG_EVENTS__ ?? [],
          withExecuteOptions({ windowLabel: 'main' }),
        )
        throw new Error(
          `${error instanceof Error ? error.message : String(error)}; geometry=${JSON.stringify(geometry)}; native events=${JSON.stringify(events)}`,
        )
      }
      assert.equal(existsSync(source), false, 'Move must remove the old entry')

      await destinationRow.click()
      await browser.waitUntil(
        async () =>
          await $(
            '[data-testid="file-row"][data-entry-id="dest/a.md"]',
          ).isExisting(),
        {
          timeout: 10000,
          timeoutMsg: 'destination branch refresh must show dest/a.md',
        },
      )
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  })
})
