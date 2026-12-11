// Alizarin - Tauri 2 native menu and semantic commands (R8C2).
//
// Native menus provide presentation and semantic dispatch only.
// All commands route to the focused editor window's DocumentLifecycleController,
// C1 router, or UI stores via a typed NativeCommand event seam.

pub const MENU_NEW_DOCUMENT: &str = "new-document";
pub const MENU_OPEN_FILE: &str = "open-file";
pub const MENU_OPEN_RECENT: &str = "open-recent";
pub const MENU_CLEAR_RECENT: &str = "clear-recent";
pub const MENU_SAVE: &str = "save";
pub const MENU_SAVE_AS: &str = "save-as";
pub const MENU_EXPORT_HTML: &str = "export-html";
pub const MENU_EXPORT_PDF: &str = "export-pdf";
pub const MENU_PRINT: &str = "print";
pub const MENU_CLOSE_WINDOW: &str = "close-window";
pub const MENU_SETTINGS: &str = "settings";
pub const MENU_QUIT: &str = "quit";
pub const MENU_FIND: &str = "find";
pub const MENU_QUICK_OPEN: &str = "quick-open";
pub const MENU_SEARCH_FOLDER: &str = "search-folder";
pub const MENU_REPLACE: &str = "replace";
pub const MENU_TOGGLE_SIDEBAR: &str = "toggle-sidebar";
pub const MENU_VIEW_FILES: &str = "view-files";
pub const MENU_VIEW_OUTLINE: &str = "view-outline";
pub const MENU_TOGGLE_SOURCE_MODE: &str = "toggle-source-mode";
pub const MENU_GO_TO_WORKSPACE: &str = "go-to-workspace";
pub const MENU_SHOW_IN_WORKSPACE: &str = "show-in-workspace";

use crate::locale::UiLanguage;
use tauri::menu::{
    AboutMetadata, Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder,
};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow};

use crate::recent::RecentFileDto;

/// Typed, discriminated semantic command emitted to the renderer.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum NativeCommand {
    NewDocument,
    OpenFile,
    OpenRecent {
        #[serde(rename = "recentId")]
        recent_id: String,
    },
    ClearRecent,
    Save,
    SaveAs,
    CloseWindow,
    Settings,
    Find,
    QuickOpen,
    SearchFolder,
    Replace,
    ToggleSidebar,
    ViewFiles,
    ViewOutline,
    ToggleSourceMode,
    GoToWorkspace,
    ShowInWorkspace,
    ExportHtml,
    ExportPdf,
    Print,
}

/// Envelope wrapping a native command and an expected target window instance (§4.3, B6).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCommandEnvelope {
    pub command: NativeCommand,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_window_instance: Option<crate::quit::WindowInstanceId>,
}

/// Parse a clicked menu item ID into an authoritative typed NativeCommand.
/// Predefined items return None.
pub fn parse_menu_id_to_command(menu_id: &str) -> Option<NativeCommand> {
    if menu_id.starts_with("recent:") {
        let recent_id = menu_id["recent:".len()..].to_string();
        return Some(NativeCommand::OpenRecent { recent_id });
    }
    match menu_id {
        MENU_NEW_DOCUMENT => Some(NativeCommand::NewDocument),
        MENU_OPEN_FILE => Some(NativeCommand::OpenFile),
        MENU_CLEAR_RECENT => Some(NativeCommand::ClearRecent),
        MENU_SAVE => Some(NativeCommand::Save),
        MENU_SAVE_AS => Some(NativeCommand::SaveAs),
        MENU_CLOSE_WINDOW => Some(NativeCommand::CloseWindow),
        MENU_SETTINGS => Some(NativeCommand::Settings),
        MENU_FIND => Some(NativeCommand::Find),
        MENU_QUICK_OPEN => Some(NativeCommand::QuickOpen),
        MENU_SEARCH_FOLDER => Some(NativeCommand::SearchFolder),
        MENU_REPLACE => Some(NativeCommand::Replace),
        MENU_TOGGLE_SIDEBAR => Some(NativeCommand::ToggleSidebar),
        MENU_VIEW_FILES => Some(NativeCommand::ViewFiles),
        MENU_VIEW_OUTLINE => Some(NativeCommand::ViewOutline),
        MENU_TOGGLE_SOURCE_MODE => Some(NativeCommand::ToggleSourceMode),
        MENU_GO_TO_WORKSPACE => Some(NativeCommand::GoToWorkspace),
        MENU_SHOW_IN_WORKSPACE => Some(NativeCommand::ShowInWorkspace),
        MENU_EXPORT_HTML => Some(NativeCommand::ExportHtml),
        MENU_EXPORT_PDF => Some(NativeCommand::ExportPdf),
        MENU_PRINT => Some(NativeCommand::Print),
        _ => None,
    }
}

/// Authoritative workspace capabilities derived from Rust FileSession + WorkspaceRuntime.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowWorkspaceCapabilities {
    pub is_main: bool,
    pub can_go_to_workspace: bool,
    pub can_show_in_workspace: bool,
}

pub fn get_window_workspace_capabilities(
    state: &crate::state::AppState,
    window_label: &str,
) -> WindowWorkspaceCapabilities {
    let is_main = window_label == "main";
    let can_go_to_workspace = !is_main;
    let can_show_in_workspace = if is_main {
        false
    } else {
        let docs = match state.lock_documents() {
            Ok(d) => d,
            Err(_) => {
                return WindowWorkspaceCapabilities {
                    is_main,
                    can_go_to_workspace,
                    can_show_in_workspace: false,
                }
            }
        };
        let window_state = match docs.window(&window_label.to_string()) {
            Some(w) => w,
            None => {
                return WindowWorkspaceCapabilities {
                    is_main,
                    can_go_to_workspace,
                    can_show_in_workspace: false,
                }
            }
        };
        match &window_state.active {
            Some(session) => {
                let canonical = &session.canonical_path;
                let root = state.workspace_runtime().effective_root();
                canonical.starts_with(root) && canonical != root
            }
            None => false,
        }
    };

    WindowWorkspaceCapabilities {
        is_main,
        can_go_to_workspace,
        can_show_in_workspace,
    }
}

// -----------------------------------------------------------------------------
// Pure Menu Specification Model (for platform-independent IA verification)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuItemSpec {
    Item {
        id: String,
        text: String,
        accelerator: Option<String>,
        enabled: bool,
    },
    Predefined(String),
    Separator,
    Submenu {
        title: String,
        items: Vec<MenuItemSpec>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuSpec {
    pub submenus: Vec<MenuItemSpec>,
}

pub fn build_recent_submenu_spec(recent_items: &[RecentFileDto]) -> Vec<MenuItemSpec> {
    let mut items = Vec::new();
    if recent_items.is_empty() {
        items.push(MenuItemSpec::Item {
            id: "recent-empty".to_string(),
            text: "No Recent Files".to_string(),
            accelerator: None,
            enabled: false,
        });
        items.push(MenuItemSpec::Separator);
        items.push(MenuItemSpec::Item {
            id: MENU_CLEAR_RECENT.to_string(),
            text: "Clear Recent".to_string(),
            accelerator: None,
            enabled: false,
        });
    } else {
        for item in recent_items.iter().take(crate::recent::MAX_RECENT_FILES) {
            items.push(MenuItemSpec::Item {
                id: format!("recent:{}", item.id),
                text: item.display_name.clone(),
                accelerator: None,
                enabled: true,
            });
        }
        items.push(MenuItemSpec::Separator);
        items.push(MenuItemSpec::Item {
            id: MENU_CLEAR_RECENT.to_string(),
            text: "Clear Recent".to_string(),
            accelerator: None,
            enabled: true,
        });
    }
    items
}

pub fn build_macos_menu_spec(
    recent_items: &[RecentFileDto],
    capabilities: Option<&WindowWorkspaceCapabilities>,
) -> MenuSpec {
    let can_go_to_workspace = capabilities.map_or(false, |c| c.can_go_to_workspace);
    let can_show_in_workspace = capabilities.map_or(false, |c| c.can_show_in_workspace);

    let app_submenu = MenuItemSpec::Submenu {
        title: "Alizarin".to_string(),
        items: vec![
            MenuItemSpec::Predefined("about".to_string()),
            MenuItemSpec::Item {
                id: MENU_SETTINGS.to_string(),
                text: "Settings…".to_string(),
                accelerator: Some("Cmd+,".to_string()),
                enabled: true,
            },
            MenuItemSpec::Separator,
            MenuItemSpec::Predefined("services".to_string()),
            MenuItemSpec::Separator,
            MenuItemSpec::Predefined("hide".to_string()),
            MenuItemSpec::Predefined("hide_others".to_string()),
            MenuItemSpec::Predefined("show_all".to_string()),
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_QUIT.to_string(),
                text: "Quit Alizarin".to_string(),
                accelerator: Some("Cmd+Q".to_string()),
                enabled: true,
            },
        ],
    };

    let file_submenu = MenuItemSpec::Submenu {
        title: "File".to_string(),
        items: vec![
            MenuItemSpec::Item {
                id: MENU_NEW_DOCUMENT.to_string(),
                text: "New Document".to_string(),
                accelerator: Some("Cmd+N".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_OPEN_FILE.to_string(),
                text: "Open File…".to_string(),
                accelerator: Some("Cmd+O".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_QUICK_OPEN.to_string(),
                text: "Quick Open".to_string(),
                accelerator: Some("Cmd+Shift+O".to_string()),
                enabled: true,
            },
            MenuItemSpec::Submenu {
                title: "Open Recent".to_string(),
                items: build_recent_submenu_spec(recent_items),
            },
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_SAVE.to_string(),
                text: "Save".to_string(),
                accelerator: Some("Cmd+S".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_SAVE_AS.to_string(),
                text: "Save As…".to_string(),
                accelerator: Some("Cmd+Shift+S".to_string()),
                enabled: true,
            },
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_EXPORT_HTML.to_string(),
                text: "Export as HTML…".to_string(),
                accelerator: None,
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_EXPORT_PDF.to_string(),
                text: "Export as PDF…".to_string(),
                accelerator: None,
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_PRINT.to_string(),
                text: "Print…".to_string(),
                accelerator: Some("Cmd+P".to_string()),
                enabled: true,
            },
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_CLOSE_WINDOW.to_string(),
                text: "Close Window".to_string(),
                accelerator: Some("Cmd+W".to_string()),
                enabled: true,
            },
        ],
    };

    let edit_submenu = MenuItemSpec::Submenu {
        title: "Edit".to_string(),
        items: vec![
            MenuItemSpec::Predefined("undo".to_string()),
            MenuItemSpec::Predefined("redo".to_string()),
            MenuItemSpec::Separator,
            MenuItemSpec::Predefined("cut".to_string()),
            MenuItemSpec::Predefined("copy".to_string()),
            MenuItemSpec::Predefined("paste".to_string()),
            MenuItemSpec::Predefined("select_all".to_string()),
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_FIND.to_string(),
                text: "Find".to_string(),
                accelerator: Some("Cmd+F".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_SEARCH_FOLDER.to_string(),
                text: "Search in Folder".to_string(),
                accelerator: Some("Cmd+Shift+F".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_REPLACE.to_string(),
                text: "Replace".to_string(),
                accelerator: Some("Option+Cmd+F".to_string()),
                enabled: true,
            },
        ],
    };

    let view_submenu = MenuItemSpec::Submenu {
        title: "View".to_string(),
        items: vec![
            MenuItemSpec::Item {
                id: MENU_TOGGLE_SIDEBAR.to_string(),
                text: "Toggle Sidebar".to_string(),
                accelerator: Some("Cmd+Shift+L".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_VIEW_FILES.to_string(),
                text: "Files".to_string(),
                accelerator: None,
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_VIEW_OUTLINE.to_string(),
                text: "Outline".to_string(),
                accelerator: None,
                enabled: true,
            },
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_TOGGLE_SOURCE_MODE.to_string(),
                text: "Source Mode".to_string(),
                accelerator: Some("Cmd+/".to_string()),
                enabled: true,
            },
        ],
    };

    let window_submenu = MenuItemSpec::Submenu {
        title: "Window".to_string(),
        items: vec![
            MenuItemSpec::Predefined("minimize".to_string()),
            MenuItemSpec::Predefined("maximize".to_string()),
            MenuItemSpec::Predefined("bring_all_to_front".to_string()),
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_GO_TO_WORKSPACE.to_string(),
                text: "Go to Workspace".to_string(),
                accelerator: Some("Cmd+Shift+H".to_string()),
                enabled: can_go_to_workspace,
            },
            MenuItemSpec::Item {
                id: MENU_SHOW_IN_WORKSPACE.to_string(),
                text: "Show in Workspace".to_string(),
                accelerator: None,
                enabled: can_show_in_workspace,
            },
        ],
    };

    let help_submenu = MenuItemSpec::Submenu {
        title: "Help".to_string(),
        items: vec![],
    };

    MenuSpec {
        submenus: vec![
            app_submenu,
            file_submenu,
            edit_submenu,
            view_submenu,
            window_submenu,
            help_submenu,
        ],
    }
}

pub fn build_windows_menu_spec(
    recent_items: &[RecentFileDto],
    capabilities: Option<&WindowWorkspaceCapabilities>,
) -> MenuSpec {
    let can_go_to_workspace = capabilities.map_or(false, |c| c.can_go_to_workspace);
    let can_show_in_workspace = capabilities.map_or(false, |c| c.can_show_in_workspace);

    let file_submenu = MenuItemSpec::Submenu {
        title: "File".to_string(),
        items: vec![
            MenuItemSpec::Item {
                id: MENU_NEW_DOCUMENT.to_string(),
                text: "New Document".to_string(),
                accelerator: Some("Ctrl+N".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_OPEN_FILE.to_string(),
                text: "Open File…".to_string(),
                accelerator: Some("Ctrl+O".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_QUICK_OPEN.to_string(),
                text: "Quick Open".to_string(),
                accelerator: Some("Ctrl+Shift+O".to_string()),
                enabled: true,
            },
            MenuItemSpec::Submenu {
                title: "Open Recent".to_string(),
                items: build_recent_submenu_spec(recent_items),
            },
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_SAVE.to_string(),
                text: "Save".to_string(),
                accelerator: Some("Ctrl+S".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_SAVE_AS.to_string(),
                text: "Save As…".to_string(),
                accelerator: Some("Ctrl+Shift+S".to_string()),
                enabled: true,
            },
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_EXPORT_HTML.to_string(),
                text: "Export as HTML…".to_string(),
                accelerator: None,
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_EXPORT_PDF.to_string(),
                text: "Export as PDF…".to_string(),
                accelerator: None,
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_PRINT.to_string(),
                text: "Print…".to_string(),
                accelerator: Some("Ctrl+P".to_string()),
                enabled: true,
            },
            MenuItemSpec::Separator,

            MenuItemSpec::Item {
                id: MENU_SETTINGS.to_string(),
                text: "Settings…".to_string(),
                accelerator: Some("Ctrl+,".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_CLOSE_WINDOW.to_string(),
                text: "Close Window".to_string(),
                accelerator: Some("Ctrl+W".to_string()),
                enabled: true,
            },
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_QUIT.to_string(),
                text: "Exit".to_string(),
                accelerator: None,
                enabled: true,
            },
        ],
    };


    let edit_submenu = MenuItemSpec::Submenu {
        title: "Edit".to_string(),
        items: vec![
            MenuItemSpec::Predefined("cut".to_string()),
            MenuItemSpec::Predefined("copy".to_string()),
            MenuItemSpec::Predefined("paste".to_string()),
            MenuItemSpec::Predefined("select_all".to_string()),
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_FIND.to_string(),
                text: "Find".to_string(),
                accelerator: Some("Ctrl+F".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_SEARCH_FOLDER.to_string(),
                text: "Search in Folder".to_string(),
                accelerator: Some("Ctrl+Shift+F".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_REPLACE.to_string(),
                text: "Replace".to_string(),
                accelerator: Some("Ctrl+H".to_string()),
                enabled: true,
            },
        ],
    };

    let view_submenu = MenuItemSpec::Submenu {
        title: "View".to_string(),
        items: vec![
            MenuItemSpec::Item {
                id: MENU_TOGGLE_SIDEBAR.to_string(),
                text: "Toggle Sidebar".to_string(),
                accelerator: Some("Ctrl+Shift+L".to_string()),
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_VIEW_FILES.to_string(),
                text: "Files".to_string(),
                accelerator: None,
                enabled: true,
            },
            MenuItemSpec::Item {
                id: MENU_VIEW_OUTLINE.to_string(),
                text: "Outline".to_string(),
                accelerator: None,
                enabled: true,
            },
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_TOGGLE_SOURCE_MODE.to_string(),
                text: "Source Mode".to_string(),
                accelerator: Some("Ctrl+/".to_string()),
                enabled: true,
            },
        ],
    };

    let window_submenu = MenuItemSpec::Submenu {
        title: "Window".to_string(),
        items: vec![
            MenuItemSpec::Predefined("minimize".to_string()),
            MenuItemSpec::Predefined("maximize".to_string()),
            MenuItemSpec::Separator,
            MenuItemSpec::Item {
                id: MENU_GO_TO_WORKSPACE.to_string(),
                text: "Go to Workspace".to_string(),
                accelerator: Some("Ctrl+Shift+H".to_string()),
                enabled: can_go_to_workspace,
            },
            MenuItemSpec::Item {
                id: MENU_SHOW_IN_WORKSPACE.to_string(),
                text: "Show in Workspace".to_string(),
                accelerator: None,
                enabled: can_show_in_workspace,
            },
        ],
    };

    let help_submenu = MenuItemSpec::Submenu {
        title: "Help".to_string(),
        items: vec![MenuItemSpec::Predefined("about".to_string())],
    };

    MenuSpec {
        submenus: vec![
            file_submenu,
            edit_submenu,
            view_submenu,
            window_submenu,
            help_submenu,
        ],
    }
}

// -----------------------------------------------------------------------------
// Tauri Menu Construction
// -----------------------------------------------------------------------------

fn render_submenu_spec<R: Runtime>(
    app: &AppHandle<R>,
    title: &str,
    items: &[MenuItemSpec],
    language: UiLanguage,
) -> Result<Submenu<R>, tauri::Error> {
    let mut builder = SubmenuBuilder::new(app, language.text(title));
    for item_spec in items {
        match item_spec {
            MenuItemSpec::Item {
                id,
                text,
                accelerator,
                enabled,
            } => {
                let label = if id.starts_with("recent:") {
                    text
                } else {
                    language.text(text)
                };
                let mut item_builder = MenuItemBuilder::with_id(id, label).enabled(*enabled);
                if let Some(acc) = accelerator {
                    item_builder = item_builder.accelerator(acc);
                }
                let item = item_builder.build(app)?;
                builder = builder.item(&item);
            }
            MenuItemSpec::Separator => {
                builder = builder.separator();
            }
            MenuItemSpec::Predefined(kind) => match kind.as_str() {
                "about" => {
                    let package = app.package_info();
                    let metadata = AboutMetadata {
                        name: Some(package.name.clone()),
                        version: Some(package.version.to_string()),
                        // AppKit otherwise repeats the same value from CFBundleVersion.
                        #[cfg(target_os = "macos")]
                        short_version: Some(String::new()),
                        ..Default::default()
                    };
                    let about_item = PredefinedMenuItem::about(
                        app,
                        Some(language.text("About Alizarin")),
                        Some(metadata),
                    )?;
                    builder = builder.item(&about_item);
                }
                "services" => {
                    let services_item = PredefinedMenuItem::services(
                        app,
                        localized_title(language, "Services"),
                    )?;
                    builder = builder.item(&services_item);
                }
                "hide" => {
                    let hide_item = PredefinedMenuItem::hide(
                        app,
                        localized_title(language, "Hide Alizarin"),
                    )?;
                    builder = builder.item(&hide_item);
                }
                "hide_others" => {
                    let hide_others_item = PredefinedMenuItem::hide_others(
                        app,
                        localized_title(language, "Hide Others"),
                    )?;
                    builder = builder.item(&hide_others_item);
                }
                "show_all" => {
                    let show_all_item = PredefinedMenuItem::show_all(
                        app,
                        localized_title(language, "Show All"),
                    )?;
                    builder = builder.item(&show_all_item);
                }
                "undo" => {
                    let undo_item = PredefinedMenuItem::undo(
                        app,
                        localized_title(language, "Undo"),
                    )?;
                    builder = builder.item(&undo_item);
                }
                "redo" => {
                    let redo_item = PredefinedMenuItem::redo(
                        app,
                        localized_title(language, "Redo"),
                    )?;
                    builder = builder.item(&redo_item);
                }
                "cut" => {
                    let cut_item = PredefinedMenuItem::cut(app, localized_title(language, "Cut"))?;
                    builder = builder.item(&cut_item);
                }
                "copy" => {
                    let copy_item = PredefinedMenuItem::copy(
                        app,
                        localized_title(language, "Copy"),
                    )?;
                    builder = builder.item(&copy_item);
                }
                "paste" => {
                    let paste_item = PredefinedMenuItem::paste(
                        app,
                        localized_title(language, "Paste"),
                    )?;
                    builder = builder.item(&paste_item);
                }
                "select_all" => {
                    let select_all_item = PredefinedMenuItem::select_all(
                        app,
                        localized_title(language, "Select All"),
                    )?;
                    builder = builder.item(&select_all_item);
                }
                "minimize" => {
                    let minimize_item = PredefinedMenuItem::minimize(
                        app,
                        localized_title(language, "Minimize"),
                    )?;
                    builder = builder.item(&minimize_item);
                }
                "maximize" => {
                    let maximize_item = PredefinedMenuItem::maximize(
                        app,
                        localized_title(language, "Zoom"),
                    )?;
                    builder = builder.item(&maximize_item);
                }
                "bring_all_to_front" => {
                    let bring_all_item = PredefinedMenuItem::bring_all_to_front(
                        app,
                        localized_title(language, "Bring All to Front"),
                    )?;
                    builder = builder.item(&bring_all_item);
                }
                _ => {}
            },
            MenuItemSpec::Submenu { title, items } => {
                let nested = render_submenu_spec(app, title, items, language)?;
                builder = builder.item(&nested);
            }
        }
    }
    builder.build()
}

// Preserve the platform-native titles in English, including its app-name interpolation.
fn localized_title(language: UiLanguage, english: &str) -> Option<&str> {
    (language != UiLanguage::English).then(|| language.text(english))
}

fn render_menu_spec<R: Runtime>(
    app: &AppHandle<R>,
    spec: &MenuSpec,
    language: UiLanguage,
) -> Result<Menu<R>, tauri::Error> {
    let mut menu_builder = MenuBuilder::new(app);
    for submenu_spec in &spec.submenus {
        if let MenuItemSpec::Submenu { title, items } = submenu_spec {
            let submenu = render_submenu_spec(app, title, items, language)?;
            menu_builder = menu_builder.item(&submenu);
        }
    }
    menu_builder.build()
}

pub fn build_app_menu<R: Runtime>(
    app: &AppHandle<R>,
    recent_items: &[RecentFileDto],
    capabilities: Option<&WindowWorkspaceCapabilities>,
) -> Result<Menu<R>, tauri::Error> {
    #[cfg(target_os = "macos")]
    let spec = build_macos_menu_spec(recent_items, capabilities);
    #[cfg(not(target_os = "macos"))]
    let spec = build_windows_menu_spec(recent_items, capabilities);

    let language = app
        .try_state::<crate::state::AppState>()
        .map(|state| state.preferences().get().language.effective())
        .unwrap_or_default();
    render_menu_spec(app, &spec, language)
}

pub fn get_focused_or_active_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    for (_label, window) in app.webview_windows() {
        if window.is_focused().unwrap_or(false) {
            return Some(window);
        }
    }
    if let Some(state) = app.try_state::<crate::state::AppState>() {
        if let Some(label) = state.last_focused_window() {
            if let Some(window) = app.get_webview_window(&label) {
                if window.is_visible().unwrap_or(false) {
                    return Some(window);
                }
            }
        }
    }
    if let Some(main) = app.get_webview_window("main") {
        if main.is_visible().unwrap_or(false) {
            return Some(main);
        }
    }
    for (_label, window) in app.webview_windows() {
        if window.is_visible().unwrap_or(false) {
            return Some(window);
        }
    }
    None
}

pub fn refresh_app_menu<R: Runtime>(app: &AppHandle<R>) -> Result<(), tauri::Error> {
    // Rebuild all app-owned labels and enabled states on the UI thread.
    // A queued request reads current preferences, Recent, and focus together
    // when it runs, so a previous open or focus event cannot restore old labels.
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Err(error) = rebuild_app_menu(&handle) {
            eprintln!("Failed to refresh application menu: {error}");
        }
    })
}

fn rebuild_app_menu<R: Runtime>(app: &AppHandle<R>) -> Result<(), tauri::Error> {
    let recent_items = if let Some(state) = app.try_state::<crate::state::AppState>() {
        state.recent().list()
    } else {
        Vec::new()
    };
    let focused_window = get_focused_or_active_window(app);
    let capabilities = if let (Some(state), Some(window)) = (
        app.try_state::<crate::state::AppState>(),
        focused_window.as_ref(),
    ) {
        Some(get_window_workspace_capabilities(&state, window.label()))
    } else {
        None
    };
    let menu = build_app_menu(app, &recent_items, capabilities.as_ref())?;
    app.set_menu(menu)?;
    Ok(())
}



pub fn handle_menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let menu_id = event.id().as_ref();
    if menu_id == MENU_QUIT {
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Some(state) = app_clone.try_state::<crate::state::AppState>() {
                crate::quit::begin_app_quit_flow(&app_clone, &state).await;
            }
        });
        return;
    }
    let command = match parse_menu_id_to_command(menu_id) {
        Some(cmd) => cmd,
        None => return,
    };

    let target_window = get_focused_or_active_window(app);

    if target_window.is_none() {
        if matches!(
            command,
            NativeCommand::NewDocument
                | NativeCommand::OpenFile
                | NativeCommand::GoToWorkspace
                | NativeCommand::OpenRecent { .. }
        ) {
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(state) = app_clone.try_state::<crate::state::AppState>() {
                    match command {
                        NativeCommand::NewDocument => {
                            let _ = crate::commands::route_new_document(app_clone.clone(), state).await;
                        }
                        NativeCommand::GoToWorkspace => {
                            let _ = crate::commands::go_to_workspace(app_clone.clone(), state).await;
                        }
                        NativeCommand::OpenRecent { recent_id } => {
                            if let Some(path) = state.recent().get_canonical_path(&recent_id) {
                                let _ = crate::router::route_target_with_request(
                                    &app_clone,
                                    &state,
                                    &path,
                                    crate::router::OpenRoutingIntent::Global,
                                    None,
                                )
                                .await;
                            }
                        }
                        NativeCommand::OpenFile => {
                            let lease = match state.app_quit().acquire_route_lease() {
                                Ok(l) => l,
                                Err(_) => return,
                            };
                            if let Ok(res) = crate::commands::ensure_main_flow(&app_clone, &state).await {
                                drop(lease);
                                if let Some(main) = app_clone.get_webview_window(&res.label) {
                                    let gen = crate::bootstrap::parse_window_bootstrap_generation(&main)
                                        .unwrap_or_else(|_| state.coordinator().generation());
                                    let instance = crate::quit::WindowInstanceId::main(gen);
                                    let payload = NativeCommandEnvelope {
                                        command,
                                        expected_window_instance: Some(instance),
                                    };
                                    let _ = main.emit("native-command-requested", &payload);
                                }
                            } else {
                                drop(lease);
                            }
                        }
                        _ => {}
                    }
                }
            });
        }
        return;
    }

    if let Some(window) = target_window {
        let instance = if window.label() == "main" {
            let gen = crate::bootstrap::parse_window_bootstrap_generation(&window).unwrap_or(0);
            crate::quit::WindowInstanceId::main(gen)
        } else {
            crate::quit::WindowInstanceId::editor(window.label())
        };
        let payload = NativeCommandEnvelope {
            command,
            expected_window_instance: Some(instance),
        };
        let _ = window.emit("native-command-requested", &payload);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::FileSession;
    use crate::files::{DiskSnapshot, TextEnvelope};
    use crate::preferences::{PreferencesState, PreferencesV1};
    use crate::recent::RecentFilesState;
    use crate::state::AppState;
    use crate::workspace::WorkspaceRuntime;
    use uuid::Uuid;

    fn make_session(path: std::path::PathBuf) -> FileSession {
        FileSession {
            id: Uuid::new_v4(),
            canonical_path: path,
            baseline: DiskSnapshot {
                exists: true,
                size: Some(5),
                modified: None,
                raw_fingerprint: None,
            },
            envelope: TextEnvelope::new_default(),
        }
    }

    #[test]
    fn capabilities_main_window_has_go_to_and_show_in_workspace_disabled() {
        let state = AppState::new();
        let caps = get_window_workspace_capabilities(&state, "main");
        assert_eq!(
            caps,
            WindowWorkspaceCapabilities {
                is_main: true,
                can_go_to_workspace: false,
                can_show_in_workspace: false,
            }
        );
    }

    #[test]
    fn capabilities_secondary_untitled_has_go_to_workspace_enabled_and_show_disabled() {
        let state = AppState::new();
        state
            .lock_documents()
            .unwrap()
            .register_window("editor-1".to_string())
            .unwrap();

        let caps = get_window_workspace_capabilities(&state, "editor-1");
        assert_eq!(
            caps,
            WindowWorkspaceCapabilities {
                is_main: false,
                can_go_to_workspace: true,
                can_show_in_workspace: false,
            }
        );
    }

    #[test]
    fn capabilities_secondary_workspace_member_has_both_enabled() {
        let temp_dir = std::env::temp_dir().join(format!("alizarin-test-menu-{}", Uuid::new_v4()));
        let ws_root = temp_dir.join("workspace");
        std::fs::create_dir_all(&ws_root).unwrap();
        let file_path = ws_root.join("notes.md");
        std::fs::write(&file_path, "hello").unwrap();

        let ws_runtime = WorkspaceRuntime::new(ws_root.clone(), None);
        let state = AppState::with_runtime_preferences_and_recent(
            ws_runtime,
            PreferencesState::new(PreferencesV1::default()),
            RecentFilesState::new(Vec::new()),
        );

        let editor_label = "editor-1".to_string();
        let mut docs = state.lock_documents().unwrap();
        docs.register_window(editor_label.clone()).unwrap();
        docs.attach_session(&editor_label, make_session(file_path))
            .unwrap();
        drop(docs);

        let caps = get_window_workspace_capabilities(&state, "editor-1");
        assert_eq!(
            caps,
            WindowWorkspaceCapabilities {
                is_main: false,
                can_go_to_workspace: true,
                can_show_in_workspace: true,
            }
        );

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn capabilities_secondary_external_file_has_go_to_enabled_and_show_disabled() {
        let temp_dir = std::env::temp_dir().join(format!("alizarin-test-menu-{}", Uuid::new_v4()));
        let ws_root = temp_dir.join("workspace");
        let ext_dir = temp_dir.join("external");
        std::fs::create_dir_all(&ws_root).unwrap();
        std::fs::create_dir_all(&ext_dir).unwrap();
        let file_path = ext_dir.join("other.md");
        std::fs::write(&file_path, "external").unwrap();

        let ws_runtime = WorkspaceRuntime::new(ws_root, None);
        let state = AppState::with_runtime_preferences_and_recent(
            ws_runtime,
            PreferencesState::new(PreferencesV1::default()),
            RecentFilesState::new(Vec::new()),
        );

        let editor_label = "editor-1".to_string();
        let mut docs = state.lock_documents().unwrap();
        docs.register_window(editor_label.clone()).unwrap();
        docs.attach_session(&editor_label, make_session(file_path))
            .unwrap();
        drop(docs);

        let caps = get_window_workspace_capabilities(&state, "editor-1");
        assert_eq!(
            caps,
            WindowWorkspaceCapabilities {
                is_main: false,
                can_go_to_workspace: true,
                can_show_in_workspace: false,
            }
        );

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_parse_menu_id_to_command_exhaustive() {
        assert_eq!(
            parse_menu_id_to_command("recent:abc-123"),
            Some(NativeCommand::OpenRecent {
                recent_id: "abc-123".to_string()
            })
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_NEW_DOCUMENT),
            Some(NativeCommand::NewDocument)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_OPEN_FILE),
            Some(NativeCommand::OpenFile)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_CLEAR_RECENT),
            Some(NativeCommand::ClearRecent)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_SAVE),
            Some(NativeCommand::Save)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_SAVE_AS),
            Some(NativeCommand::SaveAs)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_CLOSE_WINDOW),
            Some(NativeCommand::CloseWindow)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_SETTINGS),
            Some(NativeCommand::Settings)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_FIND),
            Some(NativeCommand::Find)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_REPLACE),
            Some(NativeCommand::Replace)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_TOGGLE_SIDEBAR),
            Some(NativeCommand::ToggleSidebar)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_VIEW_FILES),
            Some(NativeCommand::ViewFiles)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_VIEW_OUTLINE),
            Some(NativeCommand::ViewOutline)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_TOGGLE_SOURCE_MODE),
            Some(NativeCommand::ToggleSourceMode)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_GO_TO_WORKSPACE),
            Some(NativeCommand::GoToWorkspace)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_SHOW_IN_WORKSPACE),
            Some(NativeCommand::ShowInWorkspace)
        );

        assert_eq!(
            parse_menu_id_to_command(MENU_EXPORT_HTML),
            Some(NativeCommand::ExportHtml)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_EXPORT_PDF),
            Some(NativeCommand::ExportPdf)
        );
        assert_eq!(
            parse_menu_id_to_command(MENU_PRINT),
            Some(NativeCommand::Print)
        );

        // Predefined, quit, or unrecognized IDs return None
        assert_eq!(parse_menu_id_to_command(MENU_QUIT), None);
        assert_eq!(parse_menu_id_to_command("unknown-id"), None);
    }

    #[test]
    fn test_native_command_serialization_and_round_trip() {
        let commands = vec![
            (NativeCommand::NewDocument, "{\"kind\":\"new-document\"}"),
            (NativeCommand::OpenFile, "{\"kind\":\"open-file\"}"),
            (
                NativeCommand::OpenRecent {
                    recent_id: "opq-999".to_string(),
                },
                "{\"kind\":\"open-recent\",\"recentId\":\"opq-999\"}",
            ),
            (NativeCommand::ClearRecent, "{\"kind\":\"clear-recent\"}"),
            (NativeCommand::Save, "{\"kind\":\"save\"}"),
            (NativeCommand::SaveAs, "{\"kind\":\"save-as\"}"),
            (NativeCommand::CloseWindow, "{\"kind\":\"close-window\"}"),
            (NativeCommand::Settings, "{\"kind\":\"settings\"}"),
            (NativeCommand::Find, "{\"kind\":\"find\"}"),
            (NativeCommand::Replace, "{\"kind\":\"replace\"}"),
            (
                NativeCommand::ToggleSidebar,
                "{\"kind\":\"toggle-sidebar\"}",
            ),
            (NativeCommand::ViewFiles, "{\"kind\":\"view-files\"}"),
            (NativeCommand::ViewOutline, "{\"kind\":\"view-outline\"}"),
            (
                NativeCommand::ToggleSourceMode,
                "{\"kind\":\"toggle-source-mode\"}",
            ),
            (
                NativeCommand::GoToWorkspace,
                "{\"kind\":\"go-to-workspace\"}",
            ),
            (
                NativeCommand::ShowInWorkspace,
                "{\"kind\":\"show-in-workspace\"}",
            ),
            (NativeCommand::ExportHtml, "{\"kind\":\"export-html\"}"),
            (NativeCommand::ExportPdf, "{\"kind\":\"export-pdf\"}"),
            (NativeCommand::Print, "{\"kind\":\"print\"}"),
        ];

        for (cmd, expected_json) in commands {
            let serialized = serde_json::to_string(&cmd).unwrap();
            assert_eq!(serialized, expected_json);
            let deserialized: NativeCommand = serde_json::from_str(&serialized).unwrap();
            assert_eq!(deserialized, cmd);
        }
    }

    #[test]
    fn test_macos_menu_ia_specification() {
        let spec = build_macos_menu_spec(&[], None);
        assert_eq!(spec.submenus.len(), 6);

        let titles: Vec<&str> = spec
            .submenus
            .iter()
            .map(|s| match s {
                MenuItemSpec::Submenu { title, .. } => title.as_str(),
                _ => "",
            })
            .collect();
        assert_eq!(
            titles,
            vec!["Alizarin", "File", "Edit", "View", "Window", "Help"]
        );

        // Verify absence of "New Window" and "Open Folder…"
        for sub in &spec.submenus {
            if let MenuItemSpec::Submenu { items, .. } = sub {
                for item in items {
                    if let MenuItemSpec::Item { text, .. } = item {
                        assert_ne!(text, "New Window");
                        assert_ne!(text, "Open Folder…");
                        assert_ne!(text, "Open Folder");
                    }
                }
            }
        }

        // Verify Alizarin App menu has predefined About and disabled Quit
        if let MenuItemSpec::Submenu { items, .. } = &spec.submenus[0] {
            assert_eq!(items[0], MenuItemSpec::Predefined("about".to_string()));
            assert_eq!(
                items[1],
                MenuItemSpec::Item {
                    id: MENU_SETTINGS.to_string(),
                    text: "Settings…".to_string(),
                    accelerator: Some("Cmd+,".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items.last().unwrap(),
                &MenuItemSpec::Item {
                    id: MENU_QUIT.to_string(),
                    text: "Quit Alizarin".to_string(),
                    accelerator: Some("Cmd+Q".to_string()),
                    enabled: true,
                }
            );
        }

        // Verify File menu accelerators & disabled exports
        if let MenuItemSpec::Submenu { items, .. } = &spec.submenus[1] {
            assert_eq!(
                items[0],
                MenuItemSpec::Item {
                    id: MENU_NEW_DOCUMENT.to_string(),
                    text: "New Document".to_string(),
                    accelerator: Some("Cmd+N".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[1],
                MenuItemSpec::Item {
                    id: MENU_OPEN_FILE.to_string(),
                    text: "Open File…".to_string(),
                    accelerator: Some("Cmd+O".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[2],
                MenuItemSpec::Item {
                    id: MENU_QUICK_OPEN.to_string(),
                    text: "Quick Open".to_string(),
                    accelerator: Some("Cmd+Shift+O".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[5],
                MenuItemSpec::Item {
                    id: MENU_SAVE.to_string(),
                    text: "Save".to_string(),
                    accelerator: Some("Cmd+S".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[6],
                MenuItemSpec::Item {
                    id: MENU_SAVE_AS.to_string(),
                    text: "Save As…".to_string(),
                    accelerator: Some("Cmd+Shift+S".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[8],
                MenuItemSpec::Item {
                    id: MENU_EXPORT_HTML.to_string(),
                    text: "Export as HTML…".to_string(),
                    accelerator: None,
                    enabled: true,
                }
            );
            assert_eq!(
                items[9],
                MenuItemSpec::Item {
                    id: MENU_EXPORT_PDF.to_string(),
                    text: "Export as PDF…".to_string(),
                    accelerator: None,
                    enabled: true,
                }
            );
            assert_eq!(
                items[10],
                MenuItemSpec::Item {
                    id: MENU_PRINT.to_string(),
                    text: "Print…".to_string(),
                    accelerator: Some("Cmd+P".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[12],
                MenuItemSpec::Item {
                    id: MENU_CLOSE_WINDOW.to_string(),
                    text: "Close Window".to_string(),
                    accelerator: Some("Cmd+W".to_string()),
                    enabled: true,
                }
            );
        }

        // Verify Edit menu accelerators
        if let MenuItemSpec::Submenu { items, .. } = &spec.submenus[2] {
            assert_eq!(
                items[8],
                MenuItemSpec::Item {
                    id: MENU_FIND.to_string(),
                    text: "Find".to_string(),
                    accelerator: Some("Cmd+F".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[9],
                MenuItemSpec::Item {
                    id: MENU_SEARCH_FOLDER.to_string(),
                    text: "Search in Folder".to_string(),
                    accelerator: Some("Cmd+Shift+F".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[10],
                MenuItemSpec::Item {
                    id: MENU_REPLACE.to_string(),
                    text: "Replace".to_string(),
                    accelerator: Some("Option+Cmd+F".to_string()),
                    enabled: true,
                }
            );
        }

        // Verify View menu accelerators
        if let MenuItemSpec::Submenu { items, .. } = &spec.submenus[3] {
            assert_eq!(
                items[0],
                MenuItemSpec::Item {
                    id: MENU_TOGGLE_SIDEBAR.to_string(),
                    text: "Toggle Sidebar".to_string(),
                    accelerator: Some("Cmd+Shift+L".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[4],
                MenuItemSpec::Item {
                    id: MENU_TOGGLE_SOURCE_MODE.to_string(),
                    text: "Source Mode".to_string(),
                    accelerator: Some("Cmd+/".to_string()),
                    enabled: true,
                }
            );
        }

        // Verify Window menu Zoom/Maximize semantics (not fullscreen)
        if let MenuItemSpec::Submenu { items, .. } = &spec.submenus[4] {
            assert_eq!(items[0], MenuItemSpec::Predefined("minimize".to_string()));
            assert_eq!(items[1], MenuItemSpec::Predefined("maximize".to_string()));
            assert_eq!(
                items[2],
                MenuItemSpec::Predefined("bring_all_to_front".to_string())
            );
            assert_eq!(
                items[4],
                MenuItemSpec::Item {
                    id: MENU_GO_TO_WORKSPACE.to_string(),
                    text: "Go to Workspace".to_string(),
                    accelerator: Some("Cmd+Shift+H".to_string()),
                    enabled: false,
                }
            );
            assert_eq!(
                items[5],
                MenuItemSpec::Item {
                    id: MENU_SHOW_IN_WORKSPACE.to_string(),
                    text: "Show in Workspace".to_string(),
                    accelerator: None,
                    enabled: false,
                }
            );
        }
    }

    #[test]
    fn test_windows_menu_ia_specification() {
        let spec = build_windows_menu_spec(&[], None);
        assert_eq!(spec.submenus.len(), 5);

        let titles: Vec<&str> = spec
            .submenus
            .iter()
            .map(|s| match s {
                MenuItemSpec::Submenu { title, .. } => title.as_str(),
                _ => "",
            })
            .collect();
        assert_eq!(titles, vec!["File", "Edit", "View", "Window", "Help"]);

        // Verify File menu has Settings, Close Window, and disabled Exit
        if let MenuItemSpec::Submenu { items, .. } = &spec.submenus[0] {
            assert_eq!(
                items[0],
                MenuItemSpec::Item {
                    id: MENU_NEW_DOCUMENT.to_string(),
                    text: "New Document".to_string(),
                    accelerator: Some("Ctrl+N".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[1],
                MenuItemSpec::Item {
                    id: MENU_OPEN_FILE.to_string(),
                    text: "Open File…".to_string(),
                    accelerator: Some("Ctrl+O".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[2],
                MenuItemSpec::Item {
                    id: MENU_QUICK_OPEN.to_string(),
                    text: "Quick Open".to_string(),
                    accelerator: Some("Ctrl+Shift+O".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[8],
                MenuItemSpec::Item {
                    id: MENU_EXPORT_HTML.to_string(),
                    text: "Export as HTML…".to_string(),
                    accelerator: None,
                    enabled: true,
                }
            );
            assert_eq!(
                items[9],
                MenuItemSpec::Item {
                    id: MENU_EXPORT_PDF.to_string(),
                    text: "Export as PDF…".to_string(),
                    accelerator: None,
                    enabled: true,
                }
            );
            assert_eq!(
                items[10],
                MenuItemSpec::Item {
                    id: MENU_PRINT.to_string(),
                    text: "Print…".to_string(),
                    accelerator: Some("Ctrl+P".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[12],
                MenuItemSpec::Item {
                    id: MENU_SETTINGS.to_string(),
                    text: "Settings…".to_string(),
                    accelerator: Some("Ctrl+,".to_string()),
                    enabled: true,
                }
            );

            assert_eq!(
                items[13],
                MenuItemSpec::Item {
                    id: MENU_CLOSE_WINDOW.to_string(),
                    text: "Close Window".to_string(),
                    accelerator: Some("Ctrl+W".to_string()),
                    enabled: true,
                }
            );
            assert_eq!(
                items[15],
                MenuItemSpec::Item {
                    id: MENU_QUIT.to_string(),
                    text: "Exit".to_string(),
                    accelerator: None,
                    enabled: true,
                }
            );
        }

        // Verify Windows Window menu has Minimize and Maximize
        if let MenuItemSpec::Submenu { items, .. } = &spec.submenus[3] {
            assert_eq!(items[0], MenuItemSpec::Predefined("minimize".to_string()));
            assert_eq!(items[1], MenuItemSpec::Predefined("maximize".to_string()));
            assert_eq!(
                items[3],
                MenuItemSpec::Item {
                    id: MENU_GO_TO_WORKSPACE.to_string(),
                    text: "Go to Workspace".to_string(),
                    accelerator: Some("Ctrl+Shift+H".to_string()),
                    enabled: false,
                }
            );
        }

        // Verify Windows Help menu contains predefined About
        if let MenuItemSpec::Submenu { items, .. } = &spec.submenus[4] {
            assert_eq!(items[0], MenuItemSpec::Predefined("about".to_string()));
        }
    }

    #[test]
    fn test_recent_submenu_specification_states() {
        // 1. Empty recent files
        let empty_spec = build_recent_submenu_spec(&[]);
        assert_eq!(empty_spec.len(), 3);
        assert_eq!(
            empty_spec[0],
            MenuItemSpec::Item {
                id: "recent-empty".to_string(),
                text: "No Recent Files".to_string(),
                accelerator: None,
                enabled: false,
            }
        );
        assert_eq!(empty_spec[1], MenuItemSpec::Separator);
        assert_eq!(
            empty_spec[2],
            MenuItemSpec::Item {
                id: MENU_CLEAR_RECENT.to_string(),
                text: "Clear Recent".to_string(),
                accelerator: None,
                enabled: false,
            }
        );

        // 2. Populated list with 12 items -> capped at 10
        let items: Vec<RecentFileDto> = (0..12)
            .map(|i| RecentFileDto {
                id: format!("id-{i}"),
                display_name: format!("doc-{i}.md"),
            })
            .collect();
        let populated_spec = build_recent_submenu_spec(&items);
        assert_eq!(populated_spec.len(), 12); // 10 items + separator + clear

        for i in 0..10 {
            assert_eq!(
                populated_spec[i],
                MenuItemSpec::Item {
                    id: format!("recent:id-{i}"),
                    text: format!("doc-{i}.md"),
                    accelerator: None,
                    enabled: true,
                }
            );
        }
        assert_eq!(populated_spec[10], MenuItemSpec::Separator);
        assert_eq!(
            populated_spec[11],
            MenuItemSpec::Item {
                id: MENU_CLEAR_RECENT.to_string(),
                text: "Clear Recent".to_string(),
                accelerator: None,
                enabled: true,
            }
        );
    }
}
