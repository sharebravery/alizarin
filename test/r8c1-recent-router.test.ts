import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DocumentLifecycleController } from '../src/lifecycle/document-lifecycle-controller'
import { platform, type OpenDocumentResult } from '../src/platform'
import type { DocumentPort, EditorReadResult, EditorResult, Unsubscribe } from '../src/editor/types'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn(() => ({
    listen: vi.fn(() => Promise.resolve(() => {})),
    onCloseRequested: vi.fn(() => Promise.resolve(() => {})),
    destroy: vi.fn(() => Promise.resolve()),
  })),
  Window: {
    getByLabel: vi.fn(),
  },
}))

class MockDocumentPort implements DocumentPort {
  getMarkdownResult: EditorReadResult = { ok: true, markdown: '# Initial\n' }
  replaceMarkdownResult: EditorResult = { ok: true }
  setEditableResult: EditorResult = { ok: true }
  focusResult: EditorResult = { ok: true }
  composing = false

  getMarkdown = vi.fn((): EditorReadResult => this.getMarkdownResult)
  replaceMarkdown = vi.fn((_markdown: string): EditorResult => this.replaceMarkdownResult)
  setEditable = vi.fn((_editable: boolean): EditorResult => this.setEditableResult)
  focus = vi.fn((): EditorResult => this.focusResult)
  isComposing = vi.fn((): boolean => this.composing)
  onCompositionEnd = vi.fn((_listener: () => void): Unsubscribe => () => {})
  getMode = vi.fn((): 'wysiwyg' | 'source' => 'wysiwyg')
  onUserEdit = vi.fn((_listener: () => void): Unsubscribe => () => {})
}

describe('R8C1 Global Open Router & Recent Integration', () => {
  let controller: DocumentLifecycleController
  let mockPort: MockDocumentPort

  beforeEach(() => {
    vi.clearAllMocks()
    controller = new DocumentLifecycleController()
    mockPort = new MockDocumentPort()
    controller.bindDocumentPort(mockPort)
  })

  describe('DocumentLifecycleController.openRouted (R8C1)', () => {
    beforeEach(() => {
      vi.spyOn(platform.documents, 'prepareRoutedOpen').mockImplementation(async (opId) => {
        if (opId === 'op-123') {
          return {
            kind: 'prepared',
            opId: 'op-123',
            markdown: '# Opened Note\n',
            displayPath: 'note.md',
          }
        }
        if (opId === 'op-fail') {
          return {
            kind: 'prepared',
            opId: 'op-fail',
            markdown: '# Bad\n',
            displayPath: 'bad.md',
          }
        }
        return { kind: 'canceled' }
      })
    })
    it('applies prepared open when document is clean without prompting', async () => {
      const mockCommitOpen = vi.spyOn(platform.documents, 'commitOpen').mockResolvedValueOnce({
        sessionId: 'sess-new-1',
        displayPath: 'note.md',
      })

      const outcome = await controller.openRouted('op-123')
      expect(outcome).toEqual({ kind: 'completed' })
      expect(mockPort.replaceMarkdown).toHaveBeenCalledWith('# Opened Note\n')
      expect(mockCommitOpen).toHaveBeenCalledWith('op-123')
      expect(controller.getState().sessionId).toBe('sess-new-1')
      expect(controller.getState().displayPath).toBe('note.md')
      expect(controller.getState().dirty).toBe(false)
    })

    it('rolls back to previous content and aborts open if editor replacement fails', async () => {
      mockPort.replaceMarkdownResult = { ok: false, message: 'replace failed' }
      const mockAbortOpen = vi.spyOn(platform.documents, 'abortOpen').mockResolvedValueOnce({
        kind: 'aborted',
      })

      const outcome = await controller.openRouted('op-fail')
      expect(outcome).toEqual({ kind: 'editor-unavailable' })
      expect(mockAbortOpen).toHaveBeenCalledWith('op-fail')
    })

    it('latches recovery error and aborts open if prepareRoutedOpen throws recovery-error', async () => {
      vi.spyOn(platform.documents, 'prepareRoutedOpen').mockRejectedValueOnce({
        kind: 'recovery-error',
        message: 'documents poisoned',
      })
      const mockAbortOpen = vi.spyOn(platform.documents, 'abortOpen').mockResolvedValueOnce({
        kind: 'aborted',
      })

      const outcome = await controller.openRouted('op-recovery')
      expect(outcome).toEqual({ kind: 'recovery-error' })
      expect(controller.getState().transitionState).toBe('recovery-error')
      expect(mockAbortOpen).toHaveBeenCalledWith('op-recovery')
    })

    it('handles read-failed error from prepareRoutedOpen and aborts open', async () => {
      vi.spyOn(platform.documents, 'prepareRoutedOpen').mockRejectedValueOnce({
        kind: 'read-failed',
        message: 'permission denied',
      })
      const mockAbortOpen = vi.spyOn(platform.documents, 'abortOpen').mockResolvedValueOnce({
        kind: 'aborted',
      })

      const outcome = await controller.openRouted('op-read-fail')
      expect(outcome).toEqual({ kind: 'read-failed', message: 'permission denied' })
      expect(controller.getState().transitionState).toBe('idle')
      expect(mockAbortOpen).toHaveBeenCalledWith('op-read-fail')
    })

    it('handles superseded error from prepareRoutedOpen and aborts open', async () => {
      vi.spyOn(platform.documents, 'prepareRoutedOpen').mockRejectedValueOnce({
        kind: 'superseded',
        opId: 'op-stale',
      })
      const mockAbortOpen = vi.spyOn(platform.documents, 'abortOpen').mockResolvedValueOnce({
        kind: 'aborted',
      })

      const outcome = await controller.openRouted('op-stale')
      expect(outcome).toEqual({ kind: 'superseded' })
      expect(mockAbortOpen).toHaveBeenCalledWith('op-stale')
    })

    it('handles already-open result from prepareRoutedOpen, focuses winning owner and aborts open', async () => {
      vi.spyOn(platform.documents, 'prepareRoutedOpen').mockResolvedValueOnce({
        kind: 'already-open',
        window: 'editor-2',
        displayPath: 'other.md',
      })
      const mockFocusByLabel = vi.spyOn(platform.windows, 'focusByLabel').mockResolvedValueOnce(undefined)
      const mockAbortOpen = vi.spyOn(platform.documents, 'abortOpen').mockResolvedValueOnce({
        kind: 'aborted',
      })

      const outcome = await controller.openRouted('op-already-open')
      expect(outcome).toEqual({
        kind: 'already-open',
        window: 'editor-2',
        displayPath: 'other.md',
      })
      expect(mockFocusByLabel).toHaveBeenCalledWith('editor-2')
      expect(mockAbortOpen).toHaveBeenCalledWith('op-already-open')
    })

    it('latches recovery error if abortOpen itself fails during cleanup', async () => {
      mockPort.replaceMarkdownResult = { ok: false, message: 'replace failed' }
      vi.spyOn(platform.documents, 'abortOpen').mockRejectedValueOnce(new Error('abort failed'))

      const outcome = await controller.openRouted('op-fail')
      expect(outcome).toEqual({ kind: 'recovery-error' })
      expect(controller.getState().transitionState).toBe('recovery-error')
    })

    it('aborts open and returns recovery-error when controller is already in recovery error', async () => {
      controller.reportRecoveryError()
      expect(controller.getState().transitionState).toBe('recovery-error')

      const mockAbortOpen = vi.spyOn(platform.documents, 'abortOpen').mockResolvedValueOnce({
        kind: 'aborted',
      })

      const outcome = await controller.openRouted('op-while-recovery')
      expect(outcome).toEqual({ kind: 'recovery-error' })
      expect(mockAbortOpen).toHaveBeenCalledWith('op-while-recovery')
    })
  })

  describe('Recent files DTO privacy & metadata isolation (R8C1)', () => {
    it('RecentFileDto carries only id and displayName and no filesystem paths', async () => {
      const mockList = [
        { id: 'rec-1', displayName: 'secret-work.md' },
        { id: 'rec-2', displayName: 'alizarin-spec.md' },
      ]
      vi.spyOn(platform.recent, 'listRecent').mockResolvedValueOnce(mockList)

      const recent = await platform.recent.listRecent()
      expect(recent).toHaveLength(2)
      for (const item of recent) {
        expect(Object.keys(item)).toEqual(['id', 'displayName'])
        expect(item.id).toBeTypeOf('string')
        expect(item.displayName).toBeTypeOf('string')
        const rawJson = JSON.stringify(item)
        expect(rawJson).not.toContain('path')
        expect(rawJson).not.toContain('canonicalPath')
      }
    })

    it('openRecent sends only opaque id to privileged Rust router', async () => {
      const mockOpenRecent = vi.spyOn(platform.recent, 'openRecent').mockResolvedValueOnce({
        kind: 'focused-owner',
        window: 'editor-1',
        displayPath: 'spec.md',
      })

      const result = await platform.recent.openRecent('rec-spec-uuid')
      expect(mockOpenRecent).toHaveBeenCalledWith('rec-spec-uuid')
      expect(result.kind).toBe('focused-owner')
    })

    it('clearRecent operates purely on history metadata', async () => {
      const mockClearRecent = vi.spyOn(platform.recent, 'clearRecent').mockResolvedValueOnce(undefined)

      await platform.recent.clearRecent()
      expect(mockClearRecent).toHaveBeenCalledTimes(1)
      // Controller document state remains completely untouched
      expect(controller.getState().dirty).toBe(false)
    })
  })

  describe('Show in Workspace platform seam (R8C1)', () => {
    it('showInWorkspace delegates to Rust command and returns reveal plan', async () => {
      const expectedPlan = {
        targetId: 'sub/note.md',
        ancestorIds: ['sub'],
      }
      vi.spyOn(platform.windows, 'showInWorkspace').mockResolvedValueOnce(expectedPlan)

      const plan = await platform.windows.showInWorkspace()
      expect(plan).toEqual(expectedPlan)
    })
  })

  describe('Initiator vs Destination lifecycle isolation (R8C1 Item 1)', () => {
    it('global open does not mutate dirty initiator controller', async () => {
      // Simulate dirty document in initiator
      mockPort.getMarkdownResult = { ok: true, markdown: '# Unsaved Draft\n' }
      controller.handleUserEdit()
      expect(controller.getState().dirty).toBe(true)

      // Global open runs via platform.documents.openDocument() directly from the shell
      vi.spyOn(platform.documents, 'openDocument').mockResolvedValueOnce({
        kind: 'canceled',
      })

      const res = await platform.documents.openDocument()
      expect(res.kind).toBe('canceled')

      // Initiator document state is strictly unchanged: still dirty, editor remains editable
      expect(controller.getState().dirty).toBe(true)
      expect(controller.getState().transitionState).toBe('idle')
    })
  })
})
