// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { SettingsDialog, type SettingsDialogProps } from '../src/components/SettingsDialog'
import type { PreferencesV1 } from '../src/platform'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

const defaultPreferences: PreferencesV1 = {
  theme: 'pure',
  editorTextSize: 16,
  showWordCount: false,
  rememberSidebarState: true,
  sidebarSeed: {
    open: false,
    preferredWidth: 232,
    view: 'files',
  },
  workspaceFolder: '/Users/test/Documents/Alizarin',
}

function renderSettings(props: Partial<SettingsDialogProps> = {}) {
  const fullProps: SettingsDialogProps = {
    open: true,
    preferences: defaultPreferences,
    effectiveWorkspaceRoot: '/Users/test/Documents/Alizarin',
    workspaceChangedThisSession: false,
    onClose: vi.fn(),
    onUpdatePreferences: vi.fn(),
    onChooseWorkspaceFolder: vi.fn(),
    ...props,
  }
  act(() => {
    root.render(<SettingsDialog {...fullProps} />)
  })
  return fullProps
}

describe('SettingsDialog (R8A3)', () => {
  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('does not render anything when open is false', () => {
    renderSettings({ open: false })
    expect(document.querySelector('[data-testid="settings-dialog"]')).toBeNull()
  })

  it('renders all 4 themes and handles theme switching', () => {
    const onUpdatePreferences = vi.fn()
    renderSettings({ onUpdatePreferences })

    const pureBtn = document.querySelector<HTMLButtonElement>('[data-testid="settings-theme-pure"]')
    const paperBtn = document.querySelector<HTMLButtonElement>('[data-testid="settings-theme-paper"]')
    const darkBtn = document.querySelector<HTMLButtonElement>('[data-testid="settings-theme-dark"]')
    const pomponBtn = document.querySelector<HTMLButtonElement>('[data-testid="settings-theme-pompon"]')

    expect(pureBtn).not.toBeNull()
    expect(paperBtn).not.toBeNull()
    expect(darkBtn).not.toBeNull()
    expect(pomponBtn).not.toBeNull()

    expect(pureBtn?.getAttribute('data-active')).toBe('true')
    expect(paperBtn?.getAttribute('data-active')).toBe('false')

    act(() => {
      darkBtn?.click()
    })
    expect(onUpdatePreferences).toHaveBeenCalledWith({ theme: 'dark' })

    act(() => {
      pomponBtn?.click()
    })
    expect(onUpdatePreferences).toHaveBeenCalledWith({ theme: 'pompon' })
  })

  it('handles editor text size increment and decrement within 13-24 px bounds', () => {
    const onUpdatePreferences = vi.fn()
    renderSettings({ onUpdatePreferences })

    const sizeValue = document.querySelector('[data-testid="settings-text-size-value"]')
    const decreaseBtn = document.querySelector<HTMLButtonElement>('[data-testid="settings-text-size-decrease"]')
    const increaseBtn = document.querySelector<HTMLButtonElement>('[data-testid="settings-text-size-increase"]')

    expect(sizeValue?.textContent).toBe('16 px')

    act(() => {
      decreaseBtn?.click()
    })
    expect(onUpdatePreferences).toHaveBeenCalledWith({ editorTextSize: 15 })

    act(() => {
      increaseBtn?.click()
    })
    expect(onUpdatePreferences).toHaveBeenCalledWith({ editorTextSize: 17 })

    // Test minimum boundary (13 px)
    renderSettings({
      preferences: { ...defaultPreferences, editorTextSize: 13 },
      onUpdatePreferences,
    })
    const decreaseBtnMin = document.querySelector<HTMLButtonElement>('[data-testid="settings-text-size-decrease"]')
    expect(decreaseBtnMin?.disabled).toBe(true)

    // Test maximum boundary (24 px)
    renderSettings({
      preferences: { ...defaultPreferences, editorTextSize: 24 },
      onUpdatePreferences,
    })
    const increaseBtnMax = document.querySelector<HTMLButtonElement>('[data-testid="settings-text-size-increase"]')
    expect(increaseBtnMax?.disabled).toBe(true)
  })

  it('toggles show word count switch', () => {
    const onUpdatePreferences = vi.fn()
    renderSettings({
      preferences: { ...defaultPreferences, showWordCount: false },
      onUpdatePreferences,
    })

    const wordCountSwitch = document.querySelector<HTMLButtonElement>('[data-testid="settings-word-count-switch"]')
    expect(wordCountSwitch?.getAttribute('aria-checked')).toBe('false')

    act(() => {
      wordCountSwitch?.click()
    })
    expect(onUpdatePreferences).toHaveBeenCalledWith({ showWordCount: true })

    renderSettings({
      preferences: { ...defaultPreferences, showWordCount: true },
      onUpdatePreferences,
    })
    const wordCountSwitchOn = document.querySelector<HTMLButtonElement>('[data-testid="settings-word-count-switch"]')
    expect(wordCountSwitchOn?.getAttribute('aria-checked')).toBe('true')
  })

  it('toggles remember sidebar state switch', () => {
    const onUpdatePreferences = vi.fn()
    renderSettings({
      preferences: { ...defaultPreferences, rememberSidebarState: true },
      onUpdatePreferences,
    })

    const sidebarSwitch = document.querySelector<HTMLButtonElement>('[data-testid="settings-remember-sidebar-switch"]')
    expect(sidebarSwitch?.getAttribute('aria-checked')).toBe('true')

    act(() => {
      sidebarSwitch?.click()
    })
    expect(onUpdatePreferences).toHaveBeenCalledWith({ rememberSidebarState: false })

    renderSettings({
      preferences: { ...defaultPreferences, rememberSidebarState: false },
      onUpdatePreferences,
    })
    const sidebarSwitchOff = document.querySelector<HTMLButtonElement>('[data-testid="settings-remember-sidebar-switch"]')
    expect(sidebarSwitchOff?.getAttribute('aria-checked')).toBe('false')

    act(() => {
      sidebarSwitchOff?.click()
    })
    expect(onUpdatePreferences).toHaveBeenCalledWith({
      rememberSidebarState: true,
      sidebarSeed: {
        open: false,
        preferredWidth: 232,
        view: 'files',
      },
    })
  })

  it('displays workspace folder and handles native Change… action', () => {
    const onChooseWorkspaceFolder = vi.fn()
    renderSettings({
      preferences: defaultPreferences,
      workspaceChangedThisSession: false,
      onChooseWorkspaceFolder,
    })

    const workspacePath = document.querySelector('[data-testid="settings-workspace-path"]')
    const restartNote = document.querySelector('[data-testid="settings-workspace-restart-note"]')
    const changeBtn = document.querySelector<HTMLButtonElement>('[data-testid="settings-change-workspace-button"]')

    expect(workspacePath?.textContent).toBe('/Users/test/Documents/Alizarin')
    expect(restartNote?.textContent).toBe('Takes effect after restarting Alizarin.')

    act(() => {
      changeBtn?.click()
    })
    expect(onChooseWorkspaceFolder).toHaveBeenCalledTimes(1)

    // When changed this session
    renderSettings({
      preferences: {
        ...defaultPreferences,
        workspaceFolder: '/Users/test/NewWorkspace',
      },
      workspaceChangedThisSession: true,
      onChooseWorkspaceFolder,
    })

    const workspacePathChanged = document.querySelector('[data-testid="settings-workspace-path"]')
    const restartNoteChanged = document.querySelector('[data-testid="settings-workspace-restart-note"]')

    expect(workspacePathChanged?.textContent).toBe('/Users/test/NewWorkspace')
    expect(restartNoteChanged?.textContent).toBe('Saved. Takes effect after restarting Alizarin.')
  })

  it('handles closing via close button and Escape key', () => {
    const onClose = vi.fn()
    renderSettings({ onClose })

    const closeBtn = document.querySelector<HTMLButtonElement>('[data-testid="settings-close-button"]')
    act(() => {
      closeBtn?.click()
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    const dialog = document.querySelector('[data-testid="settings-dialog"]')
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
