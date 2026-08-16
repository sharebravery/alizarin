import { invoke } from '@tauri-apps/api/core'

export type CheckpointRecoveryResult = {
  kind: 'checkpointed'
  recoveryId: string
}

export type ClearRecoveryResult = {
  kind: 'cleared'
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
