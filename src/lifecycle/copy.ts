/**
 * Renderer-owned lifecycle copy boundary (DESIGN_HANDOFF §24).
 *
 * All app-owned lifecycle user copy lives here in one small file so semantic
 * outcomes never carry display strings and a later first-party localization
 * pass can replace this module without touching lifecycle/UI logic. English
 * literals are acceptable here until internationalization lands; filenames and
 * paths remain data, never translation keys.
 */
export const lifecycleCopy = {
  /** Display label for a window with no file identity (DESIGN_HANDOFF §23.7). */
  untitled: 'Untitled',

  /** Compact titlebar overflow menu (R4F document commands). */
  documentMenu: {
    openMenu: 'Document menu',
    newDocument: 'New Document',
    openFile: 'Open File…',
    save: 'Save',
    saveAs: 'Save As…',
    recoverChanges: 'Recover Changes…',
    sourceMode: 'Source Mode',
    visualMode: 'Visual Mode',
    goToWorkspace: 'Go to Workspace',
    showInWorkspace: 'Show in Workspace',
    settings: 'Settings…',
  },

  /** Compact Settings dialog copy (R8A3). */
  settings: {
    title: 'Settings',
    close: 'Close',
    appearance: 'Appearance',
    themes: {
      pure: 'Pure',
      paper: 'Paper',
      dark: 'Dark',
      pompon: 'Pompon',
    },
    editorTextSize: {
      title: 'Editor text size',
      subtitle: 'Application-wide · WYSIWYG + Source · 13–24 px.',
      decrease: 'Decrease font size',
      increase: 'Increase font size',
    },
    wordCount: {
      title: 'Show word count',
      subtitle: 'Application-wide · off by default.',
    },
    rememberSidebar: {
      title: 'Remember sidebar state',
      subtitle: 'Seeds future windows and next launch; does not force-change open windows.',
    },
    workspace: {
      title: 'Workspace',
      folderTitle: 'Workspace Folder',
      changeButton: 'Change…',
      restartNote: 'Takes effect after restarting Alizarin.',
      restartNoteChanged: 'Saved. Takes effect after restarting Alizarin.',
    },
    sidebarFooter: 'Settings',
  },

  sourceModeNotice: {
    unsafeLoss:
      'This document contains formatting that cannot be represented in Visual Mode without changes.',
    dismiss: 'Dismiss',
  },

  /**
   * Titlebar status signals (DESIGN_HANDOFF §20, §23.7). The warning
   * indicator is an accessible button that reopens the existing recoverable
   * error dialog while the condition remains actionable.
   */
  titlebarStatus: {
    dirty: 'Unsaved changes',
    conflict: 'Save conflict',
    error: 'Save error',
    showError: 'Show error details',
    saving: 'Saving…',
  },

  dirtyGuard: {
    title: 'Save changes?',
    body: "Your changes will be lost if you don't save them.",
    save: 'Save',
    discard: "Don't Save",
    cancel: 'Cancel',
  },

  conflict: {
    title: 'This file changed outside Alizarin',
    body: 'Saving over it could destroy newer disk changes. Your current edits are still preserved in the editor.',
    saveAs: 'Save As…',
    keepEditing: 'Keep Editing',
  },

  readError: {
    title: "Couldn't open the file",
    body: 'The original document stays open and unchanged.',
    ok: 'OK',
  },

  writeError: {
    titleFor: (filename: string) => `Couldn't save “${filename}”`,
    body: 'Your current edits are still preserved in the editor.',
    saveAs: 'Save As…',
    ok: 'OK',
  },

  recovery: {
    title: "This window can't continue safely",
    body: 'Document operations are disabled. Close this window and reopen the document to continue.',
    closeWindow: 'Close Window',
  },

  recoveryNotice: {
    message: 'Recovered changes are available',
    review: 'Review',
  },

  recoveryDialog: {
    title: 'Recover Changes',
    description: 'Select a recovered document to open. It will open as an unsaved draft.',
    open: 'Open',
    unavailable: 'Unavailable',
    later: 'Later',
  },
}
