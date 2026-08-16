// WebdriverIO + @wdio/tauri-service E2E config (ARCHITECTURE.md §1 testing).
//
// `driverProvider: 'embedded'` is the only free native path on macOS: the
// embedded WebDriver server is provided by the `tauri-plugin-wdio-webdriver`
// Rust plugin compiled into the app binary. `test:e2e` builds that binary
// (`tauri build --debug --no-bundle`) before launching it here.
//
// The binary path is relative to this config file. On macOS/Linux the Tauri
// binary has no extension; on Windows it is `alizarin.exe`. One platform check
// feeds both the tauri-service binary path and the capability application path
// so they can never drift apart. The config is a plain object so the typecheck
// step does not need to resolve WebdriverIO's global types; wdio validates it
// at load time.
const isWindows = process.platform === 'win32'
const appBinaryPath = `./src-tauri/target/debug/${isWindows ? 'alizarin.exe' : 'alizarin'}`

export const config = {
  runner: 'local',
  // Explicit order: the whole suite shares ONE app instance, so windows.spec
  // asserts the fresh-app state (only `main`, first editor label is
  // `editor-1`).
  specs: [
    './test/e2e/startup-window.spec.ts',
    './test/e2e/shell.spec.ts',
    './test/e2e/windows.spec.ts',
    './test/e2e/ui-foundation.spec.ts',
    './test/e2e/editor.spec.ts',
    './test/e2e/conflict.spec.ts',
    './test/e2e/files-sidebar.spec.ts',
    './test/e2e/outline.spec.ts',
    './test/e2e/r6d-integration.spec.ts',
    './test/e2e/r6-5b1-materialize.spec.ts',
    // recovery-acceptance irreversibly poisons the Documents lock and
    // destroys the main window, so it must run after every spec that needs a
    // healthy main window.
    './test/e2e/recovery-acceptance.spec.ts',
  ],
  maxInstances: 1,

  services: [
    [
      '@wdio/tauri-service',
      {
        appBinaryPath,
        driverProvider: 'embedded',
        windowLabel: 'main',
        startTimeout: 60000,
        commandTimeout: 30000,
      },
    ],
  ],

  capabilities: [
    {
      browserName: 'tauri',
      'tauri:options': {
        application: appBinaryPath,
      },
    },
  ],

  logLevel: 'info',
  bail: 0,
  waitforTimeout: 10000,
  connectionRetryTimeout: 90000,
  connectionRetryCount: 3,

  framework: 'mocha',
  mochaOpts: {
    ui: 'bdd',
    timeout: 60000,
  },

  reporters: ['spec'],
}
