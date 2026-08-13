/**
 * The ONLY boundary renderer code may use to reach the Rust core
 * (ARCHITECTURE.md §4). All Tauri `invoke` calls live behind typed wrappers
 * under this directory; components and features must never scatter raw
 * `invoke('xxx')` strings.
 *
 * R0 exposes a single side-effect-free `smoke` command. Document/file/window
 * commands arrive in later phases and are added as typed entries on this same
 * object (e.g. `platform.documents.*`, `platform.windows.*`).
 */

import { smoke } from './smoke'

export type { SmokeResult } from './smoke'
export { smoke }

/** Typed platform client. The single entry point for renderer -> Rust calls. */
export const platform = {
  smoke,
}
