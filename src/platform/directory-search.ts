import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { WindowInstanceId } from './windows'

export type SearchMode = 'files' | 'contents'

export interface MatchHint {
  query: string
  prefix: string
  suffix: string
  line: number
  column: number
  preview: string
}

export interface SearchRow {
  id: string
  name: string
  parent: string
  match: MatchHint | null
}

export interface SearchPage {
  generation: string
  scopeName: string
  rows: SearchRow[]
  limited: boolean
}

export type SearchOutcome = 'opened' | 'located' | 'match-changed' | 'superseded' | 'unavailable'

export interface SearchDestination {
  token: string
  instance: WindowInstanceId
  sessionId: string | null
}

export type SearchReveal =
  | { kind: 'opened' | 'superseded' }
  | { kind: 'locate'; hint: MatchHint }

export function query(sequence: number, mode: SearchMode, query: string): Promise<SearchPage | null> {
  return invoke('search_directory', { sequence, mode, query })
}

export function cancel(sequence: number): Promise<void> {
  return invoke('cancel_directory_search', { sequence })
}

export function open(generation: string, resultId: string): Promise<SearchOutcome> {
  return invoke('open_search_result', { generation, resultId })
}

export function onOwnerRequested(handler: (destination: SearchDestination) => void): Promise<() => void> {
  return listen<SearchDestination>('search-owner-requested', (event) => handler(event.payload))
}

export function authorize(token: string, sessionId: string, operation: string | null): Promise<SearchReveal> {
  return invoke('authorize_search_reveal', { token, sessionId, operation })
}

export function finish(token: string, operation: string | null, outcome: SearchOutcome): Promise<void> {
  return invoke('finish_search_result', { token, operation, outcome })
}

export function onScopeChanged(handler: () => void): Promise<() => void> {
  return listen('directory-search-scope-changed', handler)
}
