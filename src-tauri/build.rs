// The E2E capability references the `wdio:default` permission, which only
// exists when the `e2e` Cargo feature compiles the (optional) wdio plugins.
// Materialize `capabilities/e2e.json` only for E2E builds so a normal
// `tauri build` has zero WDIO capability - otherwise `generate_context!`
// would reject the unknown `wdio:default` permission (or, worse, leak WDIO
// into the default capability set). The file is generated; see .gitignore.
fn main() {
    let e2e_cap = std::path::Path::new("capabilities/e2e.json");

    #[cfg(feature = "e2e")]
    {
        std::fs::create_dir_all("capabilities").ok();
        std::fs::write(e2e_cap, E2E_CAPABILITY).expect("write capabilities/e2e.json");
    }
    #[cfg(not(feature = "e2e"))]
    {
        let _ = std::fs::remove_file(e2e_cap);
    }

    println!("cargo:rerun-if-changed=build.rs");
    tauri_build::build()
}

#[cfg(feature = "e2e")]
const E2E_CAPABILITY: &str = r#"{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "e2e",
  "description": "E2E-only capability for the WebdriverIO test harness. Not present in normal builds.",
  "windows": ["main", "editor-*"],
  "permissions": ["wdio:default"]
}"#;
