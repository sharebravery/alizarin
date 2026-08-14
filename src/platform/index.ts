/**
 * The ONLY boundary renderer code may use to reach the Rust core
 * (ARCHITECTURE.md §4). All Tauri `invoke` calls live behind typed wrappers
 * under this directory; components and features must never scatter raw
 * `invoke('xxx')` strings.
 *
 * R0 exposes a side-effect-free `smoke` command. R1 adds `windows`:
 * `newWindow` (Rust creates an editor window and assigns its label) and
 * `identity` (Rust returns the calling window's real label). Document/file
 * commands arrive in later phases as additional typed entries (e.g.
 * `platform.documents.*`).
 */

import { smoke } from './smoke'
import * as windows from './windows'

export type { SmokeResult } from './smoke'
export { smoke }

export type {
  NewWindowResult,
  WindowIdentity,
} from './windows'
export { newWindow, identity } from './windows'

export type { CommandError } from './errors'
export { toCommandError } from './errors'

/** Typed platform client. The single entry point for renderer -> Rust calls. */
export const platform = {
  smoke,
  windows: {
    newWindow: windows.newWindow,
    identity: windows.identity,
  },
}
