import { useUiLanguage } from '@/lib/locale'
import type { UiLanguage } from '@/platform/preferences'

/**
 * Renderer-owned lifecycle copy boundary (DESIGN_HANDOFF §24).
 *
 * All app-owned lifecycle user copy lives here in one small file so semantic
 * outcomes carry stable meanings. Filenames and paths stay as user data.
 */
export const lifecycleCopy = {
  /** Display label for a window with no file identity (DESIGN_HANDOFF §23.7). */
  untitled: 'Untitled',

  /** Compact titlebar overflow menu (R4F document commands). */
  documentMenu: {
    openMenu: 'Document menu',
    newDocument: 'New Document',
    newDocumentDestination: 'Saves to the default Workspace on first edit.',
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
    version: 'Version',
    about: 'About Alizarin',
    aboutDescription: 'A local Markdown editor for distraction-free writing.',
    platform: 'Platform',
    license: 'License',
    authors: 'Authors',
    repository: 'Repository',
    repositoryFailed: 'Could not open the repository. Copy the address to open it in your browser.',
    unavailable: 'Unavailable',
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

const simplifiedChinese: typeof lifecycleCopy = {
  untitled: '未命名',
  documentMenu: {
    openMenu: '文档菜单',
    newDocument: '新建文档',
    newDocumentDestination: '首次编辑时保存到默认工作区。',
    openFile: '打开文件…',
    save: '保存',
    saveAs: '另存为…',
    recoverChanges: '恢复更改…',
    sourceMode: '源码模式',
    visualMode: '可视化模式',
    goToWorkspace: '前往工作区',
    showInWorkspace: '在工作区中显示',
    settings: '设置…',
  },
  settings: {
    title: '设置',
    version: '版本',
    about: '关于 Alizarin',
    aboutDescription: '一款专注写作的本地 Markdown 编辑器。',
    platform: '运行平台',
    license: '许可证',
    authors: '作者',
    repository: '仓库',
    repositoryFailed: '无法打开仓库。可复制地址到浏览器打开。',
    unavailable: '暂不可用',
    close: '关闭',
    appearance: '外观',
    themes: {
      pure: '纯白',
      paper: '纸张',
      dark: '深色',
      pompon: '绒菊',
    },
    editorTextSize: {
      title: '编辑器字号',
      subtitle: '适用于可视化和源码模式，13–24 px。',
      decrease: '减小字号',
      increase: '增大字号',
    },
    wordCount: {
      title: '显示字数',
      subtitle: '适用于所有窗口，默认关闭。',
    },
    rememberSidebar: {
      title: '记住侧栏状态',
      subtitle: '应用于新窗口和下次启动。',
    },
    workspace: {
      title: '工作区',
      folderTitle: '工作区文件夹',
      changeButton: '更改…',
      restartNote: '重启 Alizarin 后生效。',
      restartNoteChanged: '已保存，重启 Alizarin 后生效。',
    },
    sidebarFooter: '设置',
  },
  sourceModeNotice: {
    unsafeLoss: '此文档含有可视化模式无法完整保留的格式。',
  },
  titlebarStatus: {
    dirty: '有未保存的更改',
    conflict: '保存冲突',
    error: '保存失败',
    showError: '查看错误详情',
    saving: '正在保存…',
  },
  dirtyGuard: {
    title: '保存更改？',
    body: '如果不保存，更改将会丢失。',
    save: '保存',
    discard: '不保存',
    cancel: '取消',
  },
  conflict: {
    title: '文件已在 Alizarin 之外更改',
    body: '覆盖保存可能丢失磁盘上的较新更改。当前编辑内容仍保留在编辑器中。',
    saveAs: '另存为…',
    keepEditing: '继续编辑',
  },
  readError: {
    title: '无法打开文件',
    body: '原文档仍处于打开状态，内容未变。',
    ok: '确定',
  },
  writeError: {
    titleFor: (filename: string) => `无法保存“${filename}”`,
    body: '当前编辑内容仍保留在编辑器中。',
    saveAs: '另存为…',
    ok: '确定',
  },
  recovery: {
    title: '此窗口无法安全地继续操作',
    body: '文档操作已停用。请关闭此窗口，然后重新打开文档。',
    closeWindow: '关闭窗口',
  },
  recoveryNotice: {
    message: '有可恢复的更改',
    review: '查看',
  },
  recoveryDialog: {
    title: '恢复更改',
    description: '请选择要打开的文档。恢复的内容将作为未保存的草稿打开。',
    open: '打开',
    unavailable: '不可用',
    later: '稍后',
  },
}

export function lifecycleCopyFor(language: UiLanguage): typeof lifecycleCopy {
  return language === 'zh-CN' ? simplifiedChinese : lifecycleCopy
}

export function useLifecycleCopy() {
  return lifecycleCopyFor(useUiLanguage())
}
