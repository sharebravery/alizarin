// Private IPC channel names shared between the Electron main process and the
// preload script. These are intentionally NOT exposed to the renderer; the
// renderer only sees the typed `window.desktop` bridge. Channel names are
// never accepted from the renderer side (no generic `invoke(channel)`).

export const DESKTOP_APP_GET_PLATFORM = 'desktop:app:get-platform' as const
