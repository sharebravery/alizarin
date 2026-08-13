// Private IPC channel names shared between the Electron main process and the
// preload script. These are intentionally NOT exposed to the renderer; the
// renderer only sees the typed `window.desktop` bridge. Channel names are
// never accepted from the renderer side (no generic `invoke(channel)`).

export const DESKTOP_APP_GET_PLATFORM = 'desktop:app:get-platform' as const
export const DESKTOP_APP_NEW_WINDOW = 'desktop:app:new-window' as const
export const DESKTOP_FILES_OPEN_FILE = 'desktop:files:open-file' as const
export const DESKTOP_FILES_PREPARE_OPEN = 'desktop:files:prepare-open' as const
export const DESKTOP_FILES_COMMIT_OPEN = 'desktop:files:commit-open' as const
export const DESKTOP_FILES_ABORT_OPEN = 'desktop:files:abort-open' as const
export const DESKTOP_FILES_SAVE_FILE = 'desktop:files:save-file' as const
export const DESKTOP_FILES_SAVE_FILE_AS = 'desktop:files:save-file-as' as const
export const DESKTOP_FILES_CLEAR_ACTIVE_FILE = 'desktop:files:clear-active-file' as const
export const DESKTOP_FILES_CONFIRM_DISCARD = 'desktop:files:confirm-discard' as const
