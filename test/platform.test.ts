import { describe, it, expect, vi, beforeEach } from 'vitest'
import { invoke } from '@tauri-apps/api/core'

// The platform boundary calls Tauri's `invoke`. A pure Vitest run has no Tauri
// runtime, so mock @tauri-apps/api/core. This validates both the test runner
// and that src/platform is the single, typed invoke boundary (ARCHITECTURE §4):
// every wrapper must call `invoke('<command>')` with a fixed command string.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn(),
  Window: { getByLabel: vi.fn() },
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}))

import {
  platform,
  smoke,
  identity,
  ensureMain,
  goToWorkspace,
  routeNewDocument,
  reportWindowReady,
  reportBootstrapFailure,
  onNewDocumentRequested,
  onCloseRequested,
  destroyCurrent,
  saveDocument,
  openDocument,
  commitOpen,
  abortOpen,
  clearActive,
  saveAsDocument,
  commitSaveAs,
  abortSaveAs,
  materializeUntitled,
  checkpointRecovery,
  clearRecovery,
  listRecoveryCandidates,
  readRecovery,
  listFolderChildren,
  snapshot,
  prepareOpenFolderEntry,
  getPreferences,
  updatePreferences,
  getWorkspaceRuntime,
  chooseWorkspaceFolder,
  onPreferencesChanged,
  focusByLabel,
  toCommandError,
  openInNewWindow,
  onOpenPreparedRequested,
  listRecent,
  openRecent,
  clearRecent,
} from '../src/platform'
import { getCurrentWindow, Window } from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { openProjectRepository } from '../src/platform/smoke'

const mockedInvoke = vi.mocked(invoke)
const mockedGetCurrentWindow = vi.mocked(getCurrentWindow)
const mockedGetByLabel = vi.mocked(Window.getByLabel)
const mockedListen = vi.mocked(listen)

// Default happy-path for the R0 smoke command. Per-call overrides
// (mockResolvedValueOnce) drive the window-command assertions below.
const smokeResult = {
  ok: true,
  app: 'alizarin',
  version: '0.1.0',
  platform: 'test',
  architecture: 'aarch64',
  authors: 'Alizarin Authors',
  repository: 'https://github.com/sharebravery/alizarin',
  license: 'MIT',
}

describe('platform boundary (R0 smoke)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() => Promise.resolve(smokeResult))
  })

  it('exposes a typed smoke entry on the platform client', () => {
    expect(typeof platform.smoke).toBe('function')
    expect(platform.smoke).toBe(smoke)
  })

  it('invokes the Rust smoke command and returns a typed result', async () => {
    const result = await platform.smoke()
    expect(mockedInvoke).toHaveBeenCalledWith('smoke')
    expect(result.ok).toBe(true)
    expect(result.app).toBe('alizarin')
    expect(result.platform).toBe('test')
    expect(result.architecture).toBe('aarch64')
  })

  it('opens the bundled project repository without passing a caller-supplied URL', async () => {
    await openProjectRepository()
    expect(mockedInvoke).toHaveBeenCalledWith('open_project_repository')
  })
})

describe('platform.windows boundary (R1/R8)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() => Promise.resolve(smokeResult))
  })

  it('exposes typed windows methods on platform.windows', () => {
    expect(typeof platform.windows.identity).toBe('function')
    expect(typeof platform.windows.ensureMain).toBe('function')
    expect(typeof platform.windows.goToWorkspace).toBe('function')
    expect(typeof platform.windows.routeNewDocument).toBe('function')
    expect(typeof platform.windows.reportWindowReady).toBe('function')
    expect(typeof platform.windows.onNewDocumentRequested).toBe('function')
    expect(platform.windows.identity).toBe(identity)
    expect(platform.windows.ensureMain).toBe(ensureMain)
    expect(platform.windows.goToWorkspace).toBe(goToWorkspace)
    expect(platform.windows.routeNewDocument).toBe(routeNewDocument)
    expect(platform.windows.reportWindowReady).toBe(reportWindowReady)
    expect(platform.windows.onNewDocumentRequested).toBe(onNewDocumentRequested)
  })

  it('ensureMain invokes ensure_main command', async () => {
    mockedInvoke.mockResolvedValueOnce({ label: 'main', recreated: false })
    const result = await platform.windows.ensureMain()
    expect(mockedInvoke).toHaveBeenCalledWith('ensure_main')
    expect(result).toEqual({ label: 'main', recreated: false })
  })

  it('goToWorkspace invokes go_to_workspace command', async () => {
    mockedInvoke.mockResolvedValueOnce({ label: 'main', recreated: false })
    const result = await platform.windows.goToWorkspace()
    expect(mockedInvoke).toHaveBeenCalledWith('go_to_workspace')
    expect(result).toEqual({ label: 'main', recreated: false })
  })

  it('routeNewDocument invokes route_new_document command', async () => {
    mockedInvoke.mockResolvedValueOnce({ label: 'main', recreated: true })
    const result = await platform.windows.routeNewDocument()
    expect(mockedInvoke).toHaveBeenCalledWith('route_new_document')
    expect(result).toEqual({ label: 'main', recreated: true })
  })

  it('reportWindowReady invokes report_window_ready command', async () => {
    mockedInvoke.mockResolvedValueOnce(undefined)
    await platform.windows.reportWindowReady()
    expect(mockedInvoke).toHaveBeenCalledWith('report_window_ready')
  })

  it('reportBootstrapFailure invokes report_bootstrap_failure command', async () => {
    mockedInvoke.mockResolvedValueOnce(undefined)
    await platform.windows.reportBootstrapFailure('identity rejected')
    expect(mockedInvoke).toHaveBeenCalledWith('report_bootstrap_failure', {
      reason: 'identity rejected',
    })
  })

  it('onNewDocumentRequested listens to new-document-requested event via getCurrentWindow', async () => {
    const unlisten = vi.fn()
    const windowListen = vi.fn().mockResolvedValue(unlisten)
    mockedGetCurrentWindow.mockReturnValue({
      listen: windowListen,
    } as unknown as ReturnType<typeof getCurrentWindow>)
    const handler = vi.fn()
    const cleanup = await platform.windows.onNewDocumentRequested(handler)
    expect(windowListen).toHaveBeenCalledWith('new-document-requested', expect.any(Function))
    expect(cleanup).toBe(unlisten)
  })

  it('identity invokes the identity command with no caller argument', async () => {
    mockedInvoke.mockResolvedValueOnce({ label: 'main' })
    const result = await platform.windows.identity()
    expect(mockedInvoke).toHaveBeenCalledWith('identity')
    expect(result).toEqual({ label: 'main' })
  })

  it('ensureMain rejects with a typed CommandError on failure', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'window-create', message: 'boom' })
    await expect(platform.windows.ensureMain()).rejects.toEqual({
      kind: 'window-create',
      message: 'boom',
    })
  })

  it('toCommandError accepts only the known discriminant', () => {
    expect(toCommandError({ kind: 'window-create', message: 'x' })).toEqual({
      kind: 'window-create',
      message: 'x',
    })
    expect(toCommandError({ kind: 'future-error', message: 'future' })).toEqual({
      kind: 'window-create',
      message: 'future',
    })
    expect(toCommandError(new Error('nope'))).toEqual({
      kind: 'window-create',
      message: 'nope',
    })
  })
})

describe('platform.windows guarded close boundary (R4E4D)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() => Promise.resolve(smokeResult))
    mockedGetCurrentWindow.mockReset()
  })

  it('exposes typed onCloseRequested and destroyCurrent wrappers', () => {
    expect(typeof platform.windows.onCloseRequested).toBe('function')
    expect(typeof platform.windows.destroyCurrent).toBe('function')
    expect(platform.windows.onCloseRequested).toBe(onCloseRequested)
    expect(platform.windows.destroyCurrent).toBe(destroyCurrent)
  })

  it('onCloseRequested preventDefaults the native close event before the controller callback', async () => {
    const preventDefault = vi.fn()
    const handler = vi.fn()
    const unlisten = vi.fn()
    const nativeOnCloseRequested = vi.fn(
      async (listener: (event: { preventDefault: () => void }) => unknown) => {
        await listener({ preventDefault })
        return unlisten
      },
    )
    mockedGetCurrentWindow.mockReturnValue({
      onCloseRequested: nativeOnCloseRequested,
      destroy: vi.fn(),
    } as never)

    const result = await platform.windows.onCloseRequested(handler)

    expect(nativeOnCloseRequested).toHaveBeenCalledTimes(1)
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(preventDefault.mock.invocationCallOrder[0]).toBeLessThan(
      handler.mock.invocationCallOrder[0],
    )
    expect(result).toBe(unlisten)
  })

  it('destroyCurrent force-destroys the current window without close()', async () => {
    const destroy = vi.fn(async () => undefined)
    mockedGetCurrentWindow.mockReturnValue({
      onCloseRequested: vi.fn(),
      destroy,
    } as never)

    await expect(platform.windows.destroyCurrent()).resolves.toBeUndefined()
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('focusByLabel focuses the official Tauri window by label', async () => {
    const setFocus = vi.fn(async () => undefined)
    mockedGetByLabel.mockResolvedValue({ setFocus } as never)

    await expect(platform.windows.focusByLabel('editor-1')).resolves.toBeUndefined()
    expect(mockedGetByLabel).toHaveBeenCalledWith('editor-1')
    expect(setFocus).toHaveBeenCalledTimes(1)
  })

  it('focusByLabel rejects for a missing window and propagates focus failure', async () => {
    mockedGetByLabel.mockResolvedValue(null)
    await expect(platform.windows.focusByLabel('ghost')).rejects.toThrow(
      'window not found: ghost',
    )

    mockedGetByLabel.mockResolvedValue({
      setFocus: vi.fn(async () => {
        throw new Error('focus failed')
      }),
    } as never)
    await expect(platform.windows.focusByLabel('editor-1')).rejects.toThrow(
      'focus failed',
    )
  })
})

describe('platform.documents saveDocument boundary (R4B)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() => Promise.resolve({ kind: 'saved' }))
  })

  it('exposes a typed saveDocument entry on platform.documents', () => {
    expect(typeof platform.documents.saveDocument).toBe('function')
    expect(platform.documents.saveDocument).toBe(saveDocument)
  })

  it('invokes save_document with exactly sessionId + markdown - never a path or baseline', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'saved' })

    const result = await platform.documents.saveDocument(
      '1f0f0f0f-0000-4000-8000-000000000000',
      '# title\n\nbody\n',
    )

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('save_document')
    expect(Object.keys(args).sort()).toEqual(['markdown', 'sessionId'])
    expect(args.sessionId).toBe('1f0f0f0f-0000-4000-8000-000000000000')
    expect(args.markdown).toBe('# title\n\nbody\n')
    expect(result).toEqual({ kind: 'saved' })
  })

  it('resolves conflict as a typed result', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'conflict' })
    await expect(platform.documents.saveDocument('s', 'x')).resolves.toEqual({
      kind: 'conflict',
    })
  })

  it('rejects with the stable semantic save error kinds', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'invalid-session', sessionId: 's' })
    await expect(platform.documents.saveDocument('s', 'x')).rejects.toEqual({
      kind: 'invalid-session',
      sessionId: 's',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'read-failed', message: 'boom' })
    await expect(platform.documents.saveDocument('s', 'x')).rejects.toEqual({
      kind: 'read-failed',
      message: 'boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'write-failed', message: 'boom' })
    await expect(platform.documents.saveDocument('s', 'x')).rejects.toEqual({
      kind: 'write-failed',
      message: 'boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'boom' })
    await expect(platform.documents.saveDocument('s', 'x')).rejects.toEqual({
      kind: 'recovery-error',
      message: 'boom',
    })
  })

  it('exposes no writable path or baseline parameter on the wrapper', () => {
    // The public API is exactly (sessionId, markdown); a renderer cannot
    // supply a path or baseline through it (FILE_SAFETY.md §9).
    expect(saveDocument.length).toBe(2)
  })
})

describe('platform.documents Open identity boundary (R4C)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() => Promise.resolve({ kind: 'canceled' }))
  })

  it('exposes typed openDocument/commitOpen/abortOpen entries', () => {
    expect(typeof platform.documents.openDocument).toBe('function')
    expect(typeof platform.documents.commitOpen).toBe('function')
    expect(typeof platform.documents.abortOpen).toBe('function')
    expect(platform.documents.openDocument).toBe(openDocument)
    expect(platform.documents.commitOpen).toBe(commitOpen)
    expect(platform.documents.abortOpen).toBe(abortOpen)
  })

  it('openDocument invokes open_document with no renderer path or args', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'canceled' })
    const result = await platform.documents.openDocument()
    expect(mockedInvoke).toHaveBeenCalledWith('open_document')
    expect(result).toEqual({ kind: 'canceled' })
  })

  it('openDocument resolves typed prepared/already-open/busy results', async () => {
    mockedInvoke.mockResolvedValueOnce({
      kind: 'prepared',
      opId: '11111111-1111-4111-8111-111111111111',
      markdown: '# hello\n',
      displayPath: 'hello.md',
    })
    await expect(platform.documents.openDocument()).resolves.toEqual({
      kind: 'prepared',
      opId: '11111111-1111-4111-8111-111111111111',
      markdown: '# hello\n',
      displayPath: 'hello.md',
    })

    mockedInvoke.mockResolvedValueOnce({
      kind: 'already-open',
      window: 'editor-1',
      displayPath: 'hello.md',
    })
    await expect(platform.documents.openDocument()).resolves.toEqual({
      kind: 'already-open',
      window: 'editor-1',
      displayPath: 'hello.md',
    })

    mockedInvoke.mockResolvedValueOnce({ kind: 'busy', displayPath: 'hello.md' })
    await expect(platform.documents.openDocument()).resolves.toEqual({
      kind: 'busy',
      displayPath: 'hello.md',
    })
  })

  it('openDocument rejects with read-failed / superseded / recovery-error', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'read-failed', message: 'boom' })
    await expect(platform.documents.openDocument()).rejects.toEqual({
      kind: 'read-failed',
      message: 'boom',
    })

    mockedInvoke.mockRejectedValueOnce({
      kind: 'superseded',
      opId: '11111111-1111-4111-8111-111111111111',
    })
    await expect(platform.documents.openDocument()).rejects.toEqual({
      kind: 'superseded',
      opId: '11111111-1111-4111-8111-111111111111',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'boom' })
    await expect(platform.documents.openDocument()).rejects.toEqual({
      kind: 'recovery-error',
      message: 'boom',
    })
  })

  it('commitOpen invokes commit_open with exactly opId', async () => {
    mockedInvoke.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: '22222222-2222-4222-8222-222222222222',
      displayPath: 'hello.md',
    })
    const result = await platform.documents.commitOpen(
      '11111111-1111-4111-8111-111111111111',
    )

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('commit_open')
    expect(Object.keys(args).sort()).toEqual(['opId'])
    expect(args.opId).toBe('11111111-1111-4111-8111-111111111111')
    expect(result).toEqual({
      kind: 'committed',
      sessionId: '22222222-2222-4222-8222-222222222222',
      displayPath: 'hello.md',
    })
  })

  it('commitOpen rejects with the stable semantic error kinds', async () => {
    mockedInvoke.mockRejectedValueOnce({
      kind: 'superseded',
      opId: '11111111-1111-4111-8111-111111111111',
    })
    await expect(
      platform.documents.commitOpen('11111111-1111-4111-8111-111111111111'),
    ).rejects.toEqual({
      kind: 'superseded',
      opId: '11111111-1111-4111-8111-111111111111',
    })

  })

  it('abortOpen invokes abort_open with exactly opId', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'aborted' })
    const result = await platform.documents.abortOpen(
      '11111111-1111-4111-8111-111111111111',
    )

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('abort_open')
    expect(Object.keys(args).sort()).toEqual(['opId'])
    expect(result).toEqual({ kind: 'aborted' })
  })

  it('abortOpen rejects superseded / recovery-error without removing', async () => {
    mockedInvoke.mockRejectedValueOnce({
      kind: 'superseded',
      opId: '11111111-1111-4111-8111-111111111111',
    })
    await expect(
      platform.documents.abortOpen('11111111-1111-4111-8111-111111111111'),
    ).rejects.toEqual({
      kind: 'superseded',
      opId: '11111111-1111-4111-8111-111111111111',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'boom' })
    await expect(
      platform.documents.abortOpen('11111111-1111-4111-8111-111111111111'),
    ).rejects.toEqual({
      kind: 'recovery-error',
      message: 'boom',
    })
  })

  it('exposes no path parameter on any Open wrapper', () => {
    // The renderer can never supply a path: the native dialog is Rust-side
    // and the two-phase continuation only passes the Rust-issued opId.
    expect(openDocument.length).toBe(0)
    expect(commitOpen.length).toBe(1)
    expect(abortOpen.length).toBe(1)
  })
})

describe('platform.documents New identity boundary (R4C)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() => Promise.resolve({ kind: 'cleared' }))
  })

  it('exposes a typed clearActive entry on platform.documents', () => {
    expect(typeof platform.documents.clearActive).toBe('function')
    expect(platform.documents.clearActive).toBe(clearActive)
  })

  it('clearActive invokes clear_active with no args and no Markdown', async () => {
    const result = await platform.documents.clearActive()
    expect(mockedInvoke).toHaveBeenCalledWith('clear_active')
    expect(result).toEqual({ kind: 'cleared' })
    expect(clearActive.length).toBe(0)
  })

  it('clearActive rejects with recovery-error', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'boom' })
    await expect(platform.documents.clearActive()).rejects.toEqual({
      kind: 'recovery-error',
      message: 'boom',
    })
  })
})

describe('platform.documents Save As boundary (R4D2)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() => Promise.resolve({ kind: 'canceled' }))
  })

  it('exposes typed saveAsDocument/commitSaveAs/abortSaveAs entries', () => {
    expect(typeof platform.documents.saveAsDocument).toBe('function')
    expect(typeof platform.documents.commitSaveAs).toBe('function')
    expect(typeof platform.documents.abortSaveAs).toBe('function')
    expect(platform.documents.saveAsDocument).toBe(saveAsDocument)
    expect(platform.documents.commitSaveAs).toBe(commitSaveAs)
    expect(platform.documents.abortSaveAs).toBe(abortSaveAs)
  })

  it('saveAsDocument invokes save_as_document with exactly markdown - never a path', async () => {
    mockedInvoke.mockResolvedValueOnce({
      kind: 'written',
      opId: '33333333-3333-4333-8333-333333333333',
      displayPath: 'new.md',
    })

    const result = await platform.documents.saveAsDocument('# new\n\nbody\n')

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('save_as_document')
    expect(Object.keys(args).sort()).toEqual(['markdown'])
    expect(args.markdown).toBe('# new\n\nbody\n')
    expect(result).toEqual({
      kind: 'written',
      opId: '33333333-3333-4333-8333-333333333333',
      displayPath: 'new.md',
    })
  })

  it('saveAsDocument resolves typed canceled/saved-current/conflict/already-open/busy results', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'canceled' })
    await expect(platform.documents.saveAsDocument('# x\n')).resolves.toEqual({
      kind: 'canceled',
    })

    mockedInvoke.mockResolvedValueOnce({ kind: 'saved-current' })
    await expect(platform.documents.saveAsDocument('# x\n')).resolves.toEqual({
      kind: 'saved-current',
    })

    mockedInvoke.mockResolvedValueOnce({ kind: 'conflict' })
    await expect(platform.documents.saveAsDocument('# x\n')).resolves.toEqual({
      kind: 'conflict',
    })

    mockedInvoke.mockResolvedValueOnce({
      kind: 'already-open',
      window: 'editor-1',
      displayPath: 'taken.md',
    })
    await expect(platform.documents.saveAsDocument('# x\n')).resolves.toEqual({
      kind: 'already-open',
      window: 'editor-1',
      displayPath: 'taken.md',
    })

    mockedInvoke.mockResolvedValueOnce({
      kind: 'busy',
      displayPath: 'busy.md',
    })
    await expect(platform.documents.saveAsDocument('# x\n')).resolves.toEqual({
      kind: 'busy',
      displayPath: 'busy.md',
    })
  })

  it('saveAsDocument rejects with the stable semantic error kinds', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'superseded' })
    await expect(platform.documents.saveAsDocument('# x\n')).rejects.toEqual({
      kind: 'superseded',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'read-failed', message: 'boom' })
    await expect(platform.documents.saveAsDocument('# x\n')).rejects.toEqual({
      kind: 'read-failed',
      message: 'boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'write-failed', message: 'boom' })
    await expect(platform.documents.saveAsDocument('# x\n')).rejects.toEqual({
      kind: 'write-failed',
      message: 'boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'boom' })
    await expect(platform.documents.saveAsDocument('# x\n')).rejects.toEqual({
      kind: 'recovery-error',
      message: 'boom',
    })
  })

  it('commitSaveAs invokes commit_save_as with exactly opId', async () => {
    mockedInvoke.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: '44444444-4444-4444-8444-444444444444',
      displayPath: 'new.md',
    })
    const result = await platform.documents.commitSaveAs(
      '33333333-3333-4333-8333-333333333333',
    )

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('commit_save_as')
    expect(Object.keys(args).sort()).toEqual(['opId'])
    expect(args.opId).toBe('33333333-3333-4333-8333-333333333333')
    expect(result).toEqual({
      kind: 'committed',
      sessionId: '44444444-4444-4444-8444-444444444444',
      displayPath: 'new.md',
    })
  })

  it('commitSaveAs resolves already-open and rejects superseded / recovery-error', async () => {
    mockedInvoke.mockResolvedValueOnce({
      kind: 'already-open',
      window: 'editor-1',
      displayPath: 'new.md',
    })
    await expect(
      platform.documents.commitSaveAs('33333333-3333-4333-8333-333333333333'),
    ).resolves.toEqual({
      kind: 'already-open',
      window: 'editor-1',
      displayPath: 'new.md',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'superseded' })
    await expect(
      platform.documents.commitSaveAs('33333333-3333-4333-8333-333333333333'),
    ).rejects.toEqual({ kind: 'superseded' })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'boom' })
    await expect(
      platform.documents.commitSaveAs('33333333-3333-4333-8333-333333333333'),
    ).rejects.toEqual({ kind: 'recovery-error', message: 'boom' })
  })

  it('abortSaveAs invokes abort_save_as with exactly opId', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'aborted' })
    const result = await platform.documents.abortSaveAs(
      '33333333-3333-4333-8333-333333333333',
    )

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('abort_save_as')
    expect(Object.keys(args).sort()).toEqual(['opId'])
    expect(args.opId).toBe('33333333-3333-4333-8333-333333333333')
    expect(result).toEqual({ kind: 'aborted' })
  })

  it('abortSaveAs rejects superseded / recovery-error', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'superseded' })
    await expect(
      platform.documents.abortSaveAs('33333333-3333-4333-8333-333333333333'),
    ).rejects.toEqual({ kind: 'superseded' })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'boom' })
    await expect(
      platform.documents.abortSaveAs('33333333-3333-4333-8333-333333333333'),
    ).rejects.toEqual({ kind: 'recovery-error', message: 'boom' })
  })

  it('exposes no path parameter on any Save As wrapper', () => {
    // The renderer can never supply a path: the native dialog is Rust-side
    // and the two-phase continuation only passes the Rust-issued opId.
    expect(saveAsDocument.length).toBe(1)
    expect(commitSaveAs.length).toBe(1)
    expect(abortSaveAs.length).toBe(1)
  })
})

describe('platform.documents materializeUntitled boundary (R6.5B1)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() =>
      Promise.resolve({
        kind: 'materialized',
        sessionId: '55555555-5555-4555-8555-555555555555',
        displayPath: 'Untitled.md',
      }),
    )
  })

  it('exposes a typed materializeUntitled entry on platform.documents', () => {
    expect(typeof platform.documents.materializeUntitled).toBe('function')
    expect(platform.documents.materializeUntitled).toBe(materializeUntitled)
  })

  it('materializeUntitled invokes materialize_untitled with exactly markdown', async () => {
    const result = await platform.documents.materializeUntitled('# Untitled Text\n')

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('materialize_untitled')
    expect(Object.keys(args).sort()).toEqual(['markdown'])
    expect(args.markdown).toBe('# Untitled Text\n')
    expect(result).toEqual({
      kind: 'materialized',
      sessionId: '55555555-5555-4555-8555-555555555555',
      displayPath: 'Untitled.md',
    })
    expect(materializeUntitled.length).toBe(1)
  })

  it('materializeUntitled resolves with superseded', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'superseded' })
    const result = await platform.documents.materializeUntitled('# Stale Text\n')
    expect(result).toEqual({ kind: 'superseded' })
  })

  it('materializeUntitled rejects read-failed / write-failed / recovery-error', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'read-failed', message: 'read boom' })
    await expect(platform.documents.materializeUntitled('# text')).rejects.toEqual({
      kind: 'read-failed',
      message: 'read boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'write-failed', message: 'write boom' })
    await expect(platform.documents.materializeUntitled('# text')).rejects.toEqual({
      kind: 'write-failed',
      message: 'write boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'lock boom' })
    await expect(platform.documents.materializeUntitled('# text')).rejects.toEqual({
      kind: 'recovery-error',
      message: 'lock boom',
    })
  })
})

describe('platform.recovery boundary (R6.5B2)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() =>
      Promise.resolve({
        kind: 'checkpointed',
        recoveryId: '11111111-1111-4111-8111-111111111111',
      }),
    )
  })

  it('exposes typed checkpoint and clear entries on platform.recovery', () => {
    expect(typeof platform.recovery.checkpoint).toBe('function')
    expect(typeof platform.recovery.clear).toBe('function')
    expect(platform.recovery.checkpoint).toBe(checkpointRecovery)
    expect(platform.recovery.clear).toBe(clearRecovery)
  })

  it('checkpoint invokes checkpoint_recovery with exact args (recoveryId, editRevision, markdown)', async () => {
    const result = await platform.recovery.checkpoint(
      '11111111-1111-4111-8111-111111111111',
      5,
      '# Markdown Content\n',
    )

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('checkpoint_recovery')
    expect(Object.keys(args).sort()).toEqual(['editRevision', 'markdown', 'recoveryId'])
    expect(args.recoveryId).toBe('11111111-1111-4111-8111-111111111111')
    expect(args.editRevision).toBe(5)
    expect(args.markdown).toBe('# Markdown Content\n')
    expect(result).toEqual({
      kind: 'checkpointed',
      recoveryId: '11111111-1111-4111-8111-111111111111',
    })
    expect(checkpointRecovery.length).toBe(3)
  })

  it('checkpoint passes null recoveryId for new lineages', async () => {
    const result = await platform.recovery.checkpoint(null, 0, '# New doc\n')

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('checkpoint_recovery')
    expect(args.recoveryId).toBeNull()
    expect(args.editRevision).toBe(0)
    expect(args.markdown).toBe('# New doc\n')
    expect(result).toEqual({
      kind: 'checkpointed',
      recoveryId: '11111111-1111-4111-8111-111111111111',
    })
  })

  it('clear invokes clear_recovery with exact args (recoveryId only)', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'cleared' })
    const result = await platform.recovery.clear('11111111-1111-4111-8111-111111111111')

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('clear_recovery')
    expect(Object.keys(args).sort()).toEqual(['recoveryId'])
    expect(args.recoveryId).toBe('11111111-1111-4111-8111-111111111111')
    expect(result).toEqual({ kind: 'cleared' })
    expect(clearRecovery.length).toBe(1)
  })

  it('checkpoint rejects read-failed / write-failed / recovery-error', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'read-failed', message: 'read boom' })
    await expect(
      platform.recovery.checkpoint('11111111-1111-4111-8111-111111111111', 1, '# text'),
    ).rejects.toEqual({
      kind: 'read-failed',
      message: 'read boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'write-failed', message: 'write boom' })
    await expect(
      platform.recovery.checkpoint('11111111-1111-4111-8111-111111111111', 1, '# text'),
    ).rejects.toEqual({
      kind: 'write-failed',
      message: 'write boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'lock boom' })
    await expect(
      platform.recovery.checkpoint('11111111-1111-4111-8111-111111111111', 1, '# text'),
    ).rejects.toEqual({
      kind: 'recovery-error',
      message: 'lock boom',
    })
  })

  it('clear rejects write-failed / recovery-error', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'write-failed', message: 'write boom' })
    await expect(
      platform.recovery.clear('11111111-1111-4111-8111-111111111111'),
    ).rejects.toEqual({
      kind: 'write-failed',
      message: 'write boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'lock boom' })
    await expect(
      platform.recovery.clear('11111111-1111-4111-8111-111111111111'),
    ).rejects.toEqual({
      kind: 'recovery-error',
      message: 'lock boom',
    })
  })

  it('exposes typed listCandidates and read entries on platform.recovery', () => {
    expect(typeof platform.recovery.listCandidates).toBe('function')
    expect(typeof platform.recovery.read).toBe('function')
    expect(platform.recovery.listCandidates).toBe(listRecoveryCandidates)
    expect(platform.recovery.read).toBe(readRecovery)
  })

  it('listCandidates invokes list_recovery_candidates with no arguments', async () => {
    const candidates = [
      {
        recoveryId: '11111111-1111-4111-8111-111111111111',
        status: 'ready' as const,
        displayName: 'Doc.md',
        updatedAtUnixMs: 12345678,
      },
    ]
    mockedInvoke.mockResolvedValueOnce(candidates)

    const result = await platform.recovery.listCandidates()
    expect(mockedInvoke).toHaveBeenCalledWith('list_recovery_candidates')
    expect(result).toEqual(candidates)
    expect(listRecoveryCandidates.length).toBe(0)
  })

  it('listCandidates rejects with typed error', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'read-failed', message: 'list boom' })
    await expect(platform.recovery.listCandidates()).rejects.toEqual({
      kind: 'read-failed',
      message: 'list boom',
    })
  })

  it('read invokes read_recovery with exact recoveryId parameter', async () => {
    const readResult = {
      recoveryId: '11111111-1111-4111-8111-111111111111',
      markdown: '# Content',
      editRevision: 3,
      displayName: 'Doc.md',
    }
    mockedInvoke.mockResolvedValueOnce(readResult)

    const result = await platform.recovery.read('11111111-1111-4111-8111-111111111111')

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('read_recovery')
    expect(Object.keys(args).sort()).toEqual(['recoveryId'])
    expect(args.recoveryId).toBe('11111111-1111-4111-8111-111111111111')
    expect(result).toEqual(readResult)
    expect(readRecovery.length).toBe(1)
  })

  it('read rejects with typed read-failed / recovery-error', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'read-failed', message: 'read boom' })
    await expect(
      platform.recovery.read('11111111-1111-4111-8111-111111111111'),
    ).rejects.toEqual({
      kind: 'read-failed',
      message: 'read boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'recovery boom' })
    await expect(
      platform.recovery.read('11111111-1111-4111-8111-111111111111'),
    ).rejects.toEqual({
      kind: 'recovery-error',
      message: 'recovery boom',
    })
  })
})

describe('platform.folders boundary (R6A)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() => Promise.resolve({ kind: 'canceled' }))
  })

  it('exposes typed listFolderChildren/snapshot/prepareOpenFolderEntry entries', () => {
    expect(typeof platform.folders.listFolderChildren).toBe('function')
    expect(typeof platform.folders.snapshot).toBe('function')
    expect(typeof platform.folders.prepareOpenFolderEntry).toBe('function')
    expect(platform.folders.listFolderChildren).toBe(listFolderChildren)
    expect(platform.folders.snapshot).toBe(snapshot)
    expect(platform.folders.prepareOpenFolderEntry).toBe(prepareOpenFolderEntry)
  })

  it('listFolderChildren omits parentEntryId for the root listing', async () => {
    mockedInvoke.mockResolvedValueOnce({
      kind: 'children',
      children: [{ id: 'a.md', name: 'a.md', kind: 'file' }],
    })
    const result = await platform.folders.listFolderChildren()
    expect(mockedInvoke).toHaveBeenCalledWith('list_folder_children')
    expect(result).toEqual({
      kind: 'children',
      children: [{ id: 'a.md', name: 'a.md', kind: 'file' }],
    })
  })

  it('listFolderChildren passes exactly the relative parentEntryId', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'children', children: [] })
    const result = await platform.folders.listFolderChildren('sub')

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('list_folder_children')
    expect(Object.keys(args).sort()).toEqual(['parentEntryId'])
    expect(args.parentEntryId).toBe('sub')
    expect(result).toEqual({ kind: 'children', children: [] })
  })

  it('listFolderChildren rejects the stable semantic error kinds', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'no-folder-context' })
    await expect(platform.folders.listFolderChildren()).rejects.toEqual({
      kind: 'no-folder-context',
    })

    mockedInvoke.mockRejectedValueOnce({
      kind: 'entry-unavailable',
      message: 'gone',
    })
    await expect(platform.folders.listFolderChildren('ghost')).rejects.toEqual({
      kind: 'entry-unavailable',
      message: 'gone',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'read-failed', message: 'boom' })
    await expect(platform.folders.listFolderChildren('sub')).rejects.toEqual({
      kind: 'read-failed',
      message: 'boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'boom' })
    await expect(platform.folders.listFolderChildren()).rejects.toEqual({
      kind: 'recovery-error',
      message: 'boom',
    })
  })

  it('snapshot invokes folder_snapshot with no args and resolves none/ready', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'none' })
    const none = await platform.folders.snapshot()
    expect(mockedInvoke).toHaveBeenCalledWith('folder_snapshot')
    expect(none).toEqual({ kind: 'none' })

    mockedInvoke.mockResolvedValueOnce({
      kind: 'ready',
      displayName: 'docs',
      activeEntryId: 'sub/a.md',
    })
    await expect(platform.folders.snapshot()).resolves.toEqual({
      kind: 'ready',
      displayName: 'docs',
      activeEntryId: 'sub/a.md',
    })

    mockedInvoke.mockResolvedValueOnce({
      kind: 'ready',
      displayName: 'docs',
      activeEntryId: null,
    })
    await expect(platform.folders.snapshot()).resolves.toEqual({
      kind: 'ready',
      displayName: 'docs',
      activeEntryId: null,
    })
  })

  it('snapshot rejects only recovery-error and never takes a path argument', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'boom' })
    await expect(platform.folders.snapshot()).rejects.toEqual({
      kind: 'recovery-error',
      message: 'boom',
    })
    expect(snapshot.length).toBe(0)
  })

  it('prepareOpenFolderEntry passes exactly the relative entryId - never a path', async () => {
    mockedInvoke.mockResolvedValueOnce({
      kind: 'prepared',
      opId: '44444444-4444-4444-8444-444444444444',
      markdown: '# hello\n',
      displayPath: 'a.md',
    })
    const result = await platform.folders.prepareOpenFolderEntry('sub/a.md')

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('prepare_open_folder_entry')
    expect(Object.keys(args).sort()).toEqual(['entryId'])
    expect(args.entryId).toBe('sub/a.md')
    expect(result).toEqual({
      kind: 'prepared',
      opId: '44444444-4444-4444-8444-444444444444',
      markdown: '# hello\n',
      displayPath: 'a.md',
    })
  })

  it('prepareOpenFolderEntry resolves the existing already-open/busy semantics', async () => {
    mockedInvoke.mockResolvedValueOnce({
      kind: 'already-open',
      window: 'editor-1',
      displayPath: 'a.md',
    })
    await expect(platform.folders.prepareOpenFolderEntry('a.md')).resolves.toEqual({
      kind: 'already-open',
      window: 'editor-1',
      displayPath: 'a.md',
    })

    mockedInvoke.mockResolvedValueOnce({ kind: 'busy', displayPath: 'a.md' })
    await expect(platform.folders.prepareOpenFolderEntry('a.md')).resolves.toEqual({
      kind: 'busy',
      displayPath: 'a.md',
    })
  })

  it('prepareOpenFolderEntry rejects the stable semantic error kinds', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'no-folder-context' })
    await expect(platform.folders.prepareOpenFolderEntry('a.md')).rejects.toEqual({
      kind: 'no-folder-context',
    })

    mockedInvoke.mockRejectedValueOnce({
      kind: 'entry-unavailable',
      message: 'not markdown',
    })
    await expect(platform.folders.prepareOpenFolderEntry('notes.txt')).rejects.toEqual({
      kind: 'entry-unavailable',
      message: 'not markdown',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'read-failed', message: 'boom' })
    await expect(platform.folders.prepareOpenFolderEntry('a.md')).rejects.toEqual({
      kind: 'read-failed',
      message: 'boom',
    })

    mockedInvoke.mockRejectedValueOnce({
      kind: 'superseded',
      opId: '44444444-4444-4444-8444-444444444444',
    })
    await expect(platform.folders.prepareOpenFolderEntry('a.md')).rejects.toEqual({
      kind: 'superseded',
      opId: '44444444-4444-4444-8444-444444444444',
    })

    mockedInvoke.mockRejectedValueOnce({
      kind: 'already-open',
      window: 'editor-1',
      displayPath: 'a.md',
    })
    await expect(platform.folders.prepareOpenFolderEntry('a.md')).rejects.toEqual({
      kind: 'already-open',
      window: 'editor-1',
      displayPath: 'a.md',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'boom' })
    await expect(platform.folders.prepareOpenFolderEntry('a.md')).rejects.toEqual({
      kind: 'recovery-error',
      message: 'boom',
    })
  })

  it('exposes no path parameter on any folder wrapper', () => {
    // The renderer can never supply a path:
    // listing takes only a relative parent id and prepare takes only a
    // relative entry id (R6_FOLDER_SIDEBAR.md §4).
    expect(listFolderChildren.length).toBe(1)
    expect(prepareOpenFolderEntry.length).toBe(1)
  })
})

describe('platform.preferences boundary (R8A1)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedListen.mockReset()
  })

  it('exposes typed preferences wrappers on platform.preferences', () => {
    expect(typeof platform.preferences.getPreferences).toBe('function')
    expect(typeof platform.preferences.updatePreferences).toBe('function')
    expect(typeof platform.preferences.getWorkspaceRuntime).toBe('function')
    expect(typeof platform.preferences.chooseWorkspaceFolder).toBe('function')
    expect(typeof platform.preferences.onPreferencesChanged).toBe('function')

    expect(platform.preferences.getPreferences).toBe(getPreferences)
    expect(platform.preferences.updatePreferences).toBe(updatePreferences)
    expect(platform.preferences.getWorkspaceRuntime).toBe(getWorkspaceRuntime)
    expect(platform.preferences.chooseWorkspaceFolder).toBe(chooseWorkspaceFolder)
    expect(platform.preferences.onPreferencesChanged).toBe(onPreferencesChanged)
  })

  it('getPreferences invokes get_preferences command', async () => {
    const mockPrefs = {
      theme: 'pure' as const,
      editorTextSize: 16,
      showWordCount: false,
      rememberSidebarState: true,
      sidebarSeed: { open: false, preferredWidth: 232, view: 'files' as const },
      workspaceFolder: null,
    }
    mockedInvoke.mockResolvedValueOnce(mockPrefs)

    const result = await platform.preferences.getPreferences()
    expect(mockedInvoke).toHaveBeenCalledWith('get_preferences')
    expect(result).toEqual(mockPrefs)
  })

  it('updatePreferences invokes update_preferences with partial update', async () => {
    const update = {
      theme: 'pompon' as const,
      editorTextSize: 18,
    }
    const updatedPrefs = {
      theme: 'pompon' as const,
      editorTextSize: 18,
      showWordCount: false,
      rememberSidebarState: true,
      sidebarSeed: { open: false, preferredWidth: 232, view: 'files' as const },
      workspaceFolder: null,
    }
    mockedInvoke.mockResolvedValueOnce(updatedPrefs)

    const result = await platform.preferences.updatePreferences(update)
    expect(mockedInvoke).toHaveBeenCalledWith('update_preferences', { update })
    expect(result).toEqual(updatedPrefs)
  })

  it('getWorkspaceRuntime invokes get_workspace_runtime command', async () => {
    const snapshot = {
      effectiveRoot: '/path/to/Documents/Alizarin',
      fallbackNotice: null,
    }
    mockedInvoke.mockResolvedValueOnce(snapshot)

    const result = await platform.preferences.getWorkspaceRuntime()
    expect(mockedInvoke).toHaveBeenCalledWith('get_workspace_runtime')
    expect(result).toEqual(snapshot)
  })

  it('chooseWorkspaceFolder invokes choose_workspace_folder command', async () => {
    const chooseResult = {
      kind: 'selected' as const,
      path: '/custom/workspace',
      preferences: {
        theme: 'pure' as const,
        editorTextSize: 16,
        showWordCount: false,
        rememberSidebarState: true,
        sidebarSeed: { open: false, preferredWidth: 232, view: 'files' as const },
        workspaceFolder: '/custom/workspace',
      },
    }
    mockedInvoke.mockResolvedValueOnce(chooseResult)

    const result = await platform.preferences.chooseWorkspaceFolder()
    expect(mockedInvoke).toHaveBeenCalledWith('choose_workspace_folder')
    expect(result).toEqual(chooseResult)
  })

  it('onPreferencesChanged subscribes to preferences-changed event', async () => {
    const mockUnlisten = vi.fn()
    let capturedHandler: (event: { payload: unknown }) => void = () => {}
    mockedListen.mockImplementationOnce(async (_event, handler) => {
      capturedHandler = handler as (event: { payload: unknown }) => void
      return mockUnlisten
    })

    const callback = vi.fn()
    const unlisten = await platform.preferences.onPreferencesChanged(callback)

    expect(mockedListen).toHaveBeenCalledWith('preferences-changed', expect.any(Function))

    const mockPayload = {
      theme: 'paper' as const,
      editorTextSize: 17,
      showWordCount: true,
      rememberSidebarState: true,
      sidebarSeed: { open: true, preferredWidth: 240, view: 'outline' as const },
      workspaceFolder: null,
    }
    capturedHandler({ payload: mockPayload })
    expect(callback).toHaveBeenCalledWith(mockPayload)

    unlisten()
    expect(mockUnlisten).toHaveBeenCalledTimes(1)
  })
})

describe('platform.recent boundary (R8C1)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
  })

  it('listRecent calls list_recent and returns RecentFileDto array', async () => {
    const mockList = [
      { id: 'rec-1', displayName: 'doc1.md' },
      { id: 'rec-2', displayName: 'doc2.md' },
    ]
    mockedInvoke.mockResolvedValueOnce(mockList)

    const result = await listRecent()
    expect(mockedInvoke).toHaveBeenCalledWith('list_recent')
    expect(result).toEqual(mockList)
    expect(platform.recent.listRecent).toBe(listRecent)
  })

  it('openRecent calls open_recent with opaque id', async () => {
    const mockResult = {
      kind: 'focused-owner' as const,
      window: 'editor-1',
      displayPath: 'doc1.md',
    }
    mockedInvoke.mockResolvedValueOnce(mockResult)

    const result = await openRecent('rec-1')
    expect(mockedInvoke).toHaveBeenCalledWith('open_recent', { id: 'rec-1' })
    expect(result).toEqual(mockResult)
    expect(platform.recent.openRecent).toBe(openRecent)
  })

  it('clearRecent calls clear_recent', async () => {
    mockedInvoke.mockResolvedValueOnce(undefined)

    await clearRecent()
    expect(mockedInvoke).toHaveBeenCalledWith('clear_recent')
    expect(platform.recent.clearRecent).toBe(clearRecent)
  })
})

describe('platform.windows openInNewWindow boundary (R8C1)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
  })

  it('openInNewWindow calls open_in_new_window with entryId', async () => {
    const mockResult = {
      kind: 'opened-in-secondary' as const,
      window: 'editor-2',
      displayPath: 'sub/note.md',
    }
    mockedInvoke.mockResolvedValueOnce(mockResult)

    const result = await openInNewWindow('sub/note.md')
    expect(mockedInvoke).toHaveBeenCalledWith('open_in_new_window', { entryId: 'sub/note.md' })
    expect(result).toEqual(mockResult)
    expect(platform.windows.openInNewWindow).toBe(openInNewWindow)
  })
})
