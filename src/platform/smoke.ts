import { invoke } from '@tauri-apps/api/core'

/**
 * Typed result of the R0 Rust `smoke` command (src-tauri/src/lib.rs).
 *
 * Side-effect free: proves the React -> src/platform -> Tauri invoke -> Rust
 * -> typed result boundary end to end. No filesystem, no state. File/window/
 * document commands arrive in later phases as additional typed wrappers.
 */
export interface SmokeResult {
  ok: boolean
  app: string
  version: string
  platform: string
  architecture: string
  authors: string
  repository: string
  license: string
}

/** Invoke the Rust `smoke` command and return its typed result. */
export function smoke(): Promise<SmokeResult> {
  return invoke<SmokeResult>('smoke')
}

export function openProjectRepository(): Promise<void> {
  return invoke('open_project_repository')
}
