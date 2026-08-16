import { invoke } from '@tauri-apps/api/core'

export type CheckpointRecoveryResult = {
  kind: 'checkpointed'
  recoveryId: string
}

export type ClearRecoveryResult = {
  kind: 'cleared'
}

export type RecoveryCandidateStatus = 'ready' | 'unreadable'

export type RecoveryCandidate = {
  recoveryId: string
  status: RecoveryCandidateStatus
  displayName: string
  updatedAtUnixMs: number
}

export type ReadRecoveryResult = {
  recoveryId: string
  markdown: string
  editRevision: number
  displayName: string
}

export type RecoveryError =
  | { kind: 'read-failed'; message: string }
  | { kind: 'write-failed'; message: string }
  | { kind: 'recovery-error'; message: string }

/**
 * Checkpoint the current document revision into the app-private Recovery Journal
 * (R6_5B2_RECOVERY_JOURNAL.md §5.1).
 *
 * The renderer passes ONLY `recoveryId` (null for a new lineage), `editRevision`,
 * and `markdown`. Source path, session id, and baseline are derived strictly in Rust
 * from the caller window's authoritative state.
 */
export function checkpoint(
  recoveryId: string | null,
  editRevision: number,
  markdown: string,
): Promise<CheckpointRecoveryResult> {
  return invoke<CheckpointRecoveryResult>('checkpoint_recovery', {
    recoveryId,
    editRevision,
    markdown,
  })
}

/**
 * Clear a durable recovery record by recoveryId (R6_5B2_RECOVERY_JOURNAL.md §5.2).
 *
 * Idempotent. The renderer passes ONLY `recoveryId`.
 */
export function clear(recoveryId: string): Promise<ClearRecoveryResult> {
  return invoke<ClearRecoveryResult>('clear_recovery', {
    recoveryId,
  })
}

/**
 * List recovery candidates from app-private Recovery Journal (R6_5D1 §3).
 *
 * The renderer passes no arguments.
 */
export function listCandidates(): Promise<RecoveryCandidate[]> {
  return invoke<RecoveryCandidate[]>('list_recovery_candidates')
}

/**
 * Read a recovery record by recoveryId (R6_5D1 §3).
 *
 * The renderer passes ONLY `recoveryId`.
 */
export function read(recoveryId: string): Promise<ReadRecoveryResult> {
  return invoke<ReadRecoveryResult>('read_recovery', {
    recoveryId,
  })
}
