import { createContext, useContext } from 'react'
import type { UiLanguage } from '@/platform/preferences'

export const UiLanguageContext = createContext<UiLanguage>('en')

export function useUiLanguage(): UiLanguage {
  return useContext(UiLanguageContext)
}

const simplifiedChinese: Partial<Record<string, string>> = {
  'Quick Open': '快速打开',
  'Search in Folder': '搜索目录正文',
  'Search by name or path': '搜索文件名或路径',
  'Search Markdown text': '搜索 Markdown 正文',
  'Searching…': '正在搜索…',
  'The folder changed or could not be searched.': '目录已更改或无法搜索。',
  'No results': '没有找到结果',
  '{count} file': '{count} 个文件',
  '{count} files': '{count} 个文件',
  '{count} match': '{count} 处匹配',
  '{count} matches': '{count} 处匹配',
  'Showing {count} result. {hint}': '已显示 {count} 条结果。{hint}',
  'Showing {count} results. {hint}': '已显示 {count} 条结果。{hint}',
  'No recent files in this folder': '此目录没有最近文档',
  'Enter text to search this folder': '输入文字以搜索此目录',
  'Search results may be incomplete. Try a smaller folder or a more specific name or path.': '搜索结果可能不完整。请缩小目录范围，或输入更具体的文件名或路径。',
  'Search results may be incomplete. Try a smaller folder or use Find in the document.': '搜索结果可能不完整。请缩小目录范围，或打开文档后使用“查找”。',
  'Current folder': '当前目录',
  'The selected document is no longer available.': '所选文档已不可用。',
  'The selected Workspace folder is unavailable. Using the default Workspace.': '所选工作区文件夹不可用，当前使用默认工作区。',
  'The document opened, but the selected match changed.': '文档已打开，所选匹配已更改。',
  'The search selection was canceled or superseded.': '此次搜索选择已取消或被取代。',
  'Choose a supported local image under 8 MB.': '请选择小于 8 MB 的受支持本地图片。',
  'Could not paste the image. Drag the image file into the editor.': '无法粘贴图片。请将图片文件拖入编辑器。',
  'Could not save the image beside this document. Check the folder and paste it again.': '无法将图片保存到本文档目录。请检查该文件夹后重新粘贴。',
  'Could not save the image beside this document. Check the folder and drag it in again.': '无法将图片保存到本文档目录。请检查该文件夹后重新拖入图片。',
  'Inserting image…': '正在插入图片…',
  'Wait for the current image to finish inserting, then paste again.': '请等当前图片插入完成后再粘贴。',
  'Wait for the current image to finish inserting, then drag it in again.': '请等当前图片插入完成后再拖入。',
  'Image insertion was canceled. Paste the image again.': '图片插入已取消。请重新粘贴图片。',
  'Image insertion was canceled. Drag the image in again.': '图片插入已取消。请重新拖入图片。',
  'Toggle sidebar': '显示或隐藏侧栏',
  Sidebar: '侧栏',
  'Sidebar views': '侧栏视图',
  'Resize sidebar': '调整侧栏宽度',
  'Displays the sidebar.': '显示侧栏。',
  Files: '文件',
  Workspace: '工作区',
  'New Document in Workspace': '在工作区新建文档',
  Outline: '大纲',
  Editor: '编辑器',
  'Source editor': '源码编辑器',
  'No headings': '没有标题',
  'No folder': '没有文件夹',
  'Loading…': '正在加载…',
  'Folder is no longer open.': '文件夹已关闭。',
  'This item is no longer available.': '此项目已不可用。',
  'Could not read this folder.': '无法读取此文件夹。',
  'Choose a valid name.': '请输入有效的名称。',
  'That name is already in use.': '此名称已被使用。',
  'That item can’t be moved there.': '无法将此项目移到该位置。',
  'Close documents in that folder first.': '请先关闭该文件夹内已打开的文档。',
  'That item can’t be moved across drives.': '无法跨磁盘移动此项目。',
  'The saved document changed. Reopen it before moving.': '磁盘上的文档已更改，请重新打开后再移动。',
  'Could not finish moving. Check the original and destination copies.': '未能完成移动，请检查原位置和目标位置的文档。',
  'Close the document before moving it so its image links can be updated.': '请先关闭文档再移动，以便更新图片引用。',
  'The document changed. Nothing was moved to Trash.': '文档已更改，未移到回收站。',
  'Could not show this item in the file manager.': '无法在文件管理器中显示此项目。',
  'Could not change this item.': '无法更改此项目。',
  'This item is busy. Try again shortly.': '此项目正忙，请稍后重试。',
  'This item is open in another window.': '此项目已在其他窗口中打开。',
  'Alizarin cannot continue safely in this window.': '此窗口无法安全地继续操作。',
  'Something went wrong.': '操作失败。',
  'Use .md or .markdown.': '请使用 .md 或 .markdown 扩展名。',
  'Rename item': '重命名项目',
  'New item name': '新项目名称',
  'Show in File Explorer': '在文件资源管理器中显示',
  'Show in File Manager': '在文件管理器中显示',
  'Show in Finder': '在访达中显示',
  'Move to Recycle Bin': '移到回收站',
  'Move to Trash': '移到废纸篓',
  Open: '打开',
  'Open in New Window': '在新窗口中打开',
  Rename: '重命名',
  'New Folder': '新建文件夹',
  'New Markdown File': '新建 Markdown 文件',
  'Find and Replace': '查找与替换',
  Find: '查找',
  'Find…': '查找…',
  'Previous (Shift+Enter)': '上一个（Shift+Enter）',
  'Next (Enter)': '下一个（Enter）',
  'Close (Escape)': '关闭（Esc）',
  'Replace with': '替换为',
  'Replace with…': '替换为…',
  Replace: '替换',
  'Replace All': '全部替换',
  Writing: '写作',
  Interface: '界面',
  Language: '语言',
  'Follow System': '跟随系统',
  Close: '关闭',
  Dismiss: '关闭提示',
  'Couldn’t export HTML. Check the destination and try again.': '无法导出 HTML。请检查保存位置后重试。',
  'Couldn’t print this document. Try Print again from the File menu.': '无法打印此文档。请在“文件”菜单中重试打印。',
  'Couldn’t save settings. Try again.': '无法保存设置，请重试。',
  'Couldn’t change the workspace folder.': '无法更改工作区文件夹。',
  'Selection toolbar': '选区工具栏',
  Bold: '粗体',
  Italic: '斜体',
  Link: '链接',
  'Inline code': '行内代码',
  Edit: '编辑',
  Remove: '移除',
  Done: '完成',
  'Paste link…': '粘贴链接…',
}

const englishText = (text: string) => text
const chineseText = (text: string) => simplifiedChinese[text] ?? text

export function textFor(language: UiLanguage) {
  return language === 'zh-CN' ? chineseText : englishText
}

export function useText() {
  return textFor(useUiLanguage())
}

// Editor-owned popup surfaces are outside the React shell's context.
export function currentUiLanguage(): UiLanguage {
  return document.documentElement.lang === 'zh-CN' ? 'zh-CN' : 'en'
}
