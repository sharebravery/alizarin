use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum LanguagePreference {
    #[default]
    #[serde(rename = "system")]
    System,
    #[serde(rename = "en")]
    English,
    #[serde(rename = "zh-CN")]
    SimplifiedChinese,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub enum UiLanguage {
    #[default]
    #[serde(rename = "en")]
    English,
    #[serde(rename = "zh-CN")]
    SimplifiedChinese,
}

impl LanguagePreference {
    pub fn effective(self) -> UiLanguage {
        static SYSTEM_LANGUAGE: OnceLock<UiLanguage> = OnceLock::new();
        match self {
            Self::English => UiLanguage::English,
            Self::SimplifiedChinese => UiLanguage::SimplifiedChinese,
            Self::System => *SYSTEM_LANGUAGE
                .get_or_init(|| language_for_locale(preferred_system_locale().as_deref())),
        }
    }
}

fn language_for_locale(locale: Option<&str>) -> UiLanguage {
    if locale
        .and_then(|tag| tag.split(['-', '_']).next())
        .is_some_and(|primary| primary.eq_ignore_ascii_case("zh"))
    {
        UiLanguage::SimplifiedChinese
    } else {
        UiLanguage::English
    }
}

#[cfg(target_os = "macos")]
fn preferred_system_locale() -> Option<String> {
    objc2_foundation::NSLocale::preferredLanguages()
        .firstObject()
        .map(|locale| locale.to_string())
}

#[cfg(target_os = "windows")]
fn preferred_system_locale() -> Option<String> {
    use std::ptr::null_mut;
    use windows_sys::Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME};

    let mut count = 0;
    let mut length = 0;
    // The sizing call accepts a null buffer and reports the length in UTF-16 units.
    if unsafe {
        GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, null_mut(), &mut length)
    } == 0
        || length == 0
    {
        return None;
    }
    let mut buffer = vec![0_u16; length as usize];
    // The buffer has the capacity requested by Win32. The result is a multi-string.
    if unsafe {
        GetUserPreferredUILanguages(
            MUI_LANGUAGE_NAME,
            &mut count,
            buffer.as_mut_ptr(),
            &mut length,
        )
    } == 0
    {
        return None;
    }
    let end = buffer.iter().position(|unit| *unit == 0)?;
    String::from_utf16(&buffer[..end]).ok()
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn preferred_system_locale() -> Option<String> {
    std::env::var("LC_ALL")
        .or_else(|_| std::env::var("LC_MESSAGES"))
        .or_else(|_| std::env::var("LANG"))
        .ok()
}

impl UiLanguage {
    pub(crate) fn text(self, english: &str) -> &str {
        if self == Self::English {
            return english;
        }
        match english {
            "File" => "文件",
            "Edit" => "编辑",
            "View" => "显示",
            "Window" => "窗口",
            "Help" => "帮助",
            "New Document" => "新建文档",
            "Open File…" => "打开文件…",
            "Open Recent" => "最近打开",
            "No Recent Files" => "没有最近打开的文件",
            "Clear Recent" => "清除最近记录",
            "Save" => "保存",
            "Save As…" => "另存为…",
            "Some Image Links Cannot Be Updated" => "部分图片引用无法更新",
            "Some image links cannot be updated for the chosen folder. Choose Cancel to keep editing, or save a copy with the existing links." => "所选目录下的部分图片引用无法更新。可取消并继续编辑，也可保留原引用另存。",
            "Some image links cannot be updated for the chosen folder. Choose Cancel to leave the document in place, or move it with the existing links." => "所选目录下的部分图片引用无法更新。可取消并保留原位置，也可保留原引用继续移动。",
            "Updating the image links would change file properties the system cannot preserve. Choose Cancel to leave the document in place, or move it with its existing links and file properties." => "更新图片引用会改变系统无法保留的文件属性。可取消并保留原位置，也可保留原引用和文件属性继续移动。",
            "Save Anyway" => "仍要另存",
            "Move Anyway" => "仍要移动",
            "Cancel" => "取消",
            "Export as HTML…" => "导出为 HTML…",
            "Export as HTML" => "导出为 HTML",
            "HTML Document" => "HTML 文档",
            "Export as PDF…" => "导出为 PDF…",
            "Print…" => "打印…",
            "Close Window" => "关闭窗口",
            "Find" => "查找",
            "Quick Open" => "快速打开",
            "Search in Folder" => "搜索目录正文",
            "Replace" => "替换",
            "Toggle Sidebar" => "显示或隐藏侧栏",
            "Files" => "文件",
            "Outline" => "大纲",
            "Source Mode" => "源码模式",
            "Go to Workspace" => "前往工作区",
            "Show in Workspace" => "在工作区中显示",
            "Settings…" => "设置…",
            "Quit Alizarin" => "退出 Alizarin",
            "Exit" => "退出",
            "About Alizarin" => "关于 Alizarin",
            "Hide Alizarin" => "隐藏 Alizarin",
            "Hide Others" => "隐藏其他应用",
            "Show All" => "显示全部",
            "Services" => "服务",
            "Undo" => "撤销",
            "Redo" => "重做",
            "Cut" => "剪切",
            "Copy" => "复制",
            "Paste" => "粘贴",
            "Select All" => "全选",
            "Minimize" => "最小化",
            "Zoom" => "缩放",
            "Bring All to Front" => "全部置于顶层",
            "Open Markdown" => "打开 Markdown",
            "Save Markdown As" => "另存 Markdown",
            "Choose Workspace Folder" => "选择工作区文件夹",
            _ => english,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_the_primary_chinese_language_and_falls_back_to_english() {
        assert_eq!(
            language_for_locale(Some("zh-Hant-HK")),
            UiLanguage::SimplifiedChinese
        );
        assert_eq!(
            language_for_locale(Some("ZH_CN")),
            UiLanguage::SimplifiedChinese
        );
        assert_eq!(language_for_locale(Some("es-ES")), UiLanguage::English);
        assert_eq!(language_for_locale(None), UiLanguage::English);
        assert_eq!(LanguagePreference::English.effective(), UiLanguage::English);
        assert_eq!(
            LanguagePreference::SimplifiedChinese.effective(),
            UiLanguage::SimplifiedChinese
        );
    }
}
