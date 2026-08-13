// WebdriverIO + @wdio/tauri-service E2E config (ARCHITECTURE.md §1 testing).
//
// `driverProvider: 'embedded'` is the only free native path on macOS: the
// embedded WebDriver server is provided by the `tauri-plugin-wdio-webdriver`
// Rust plugin compiled into the app binary. `test:e2e` builds that binary
// (`tauri build --debug --no-bundle`) before launching it here.
//
// The binary path is relative to this config file. On macOS/Linux the Tauri
// binary has no extension; on Windows it is `alizarin.exe`. The config is a
// plain object so the typecheck step does not need to resolve WebdriverIO's
// global types; wdio validates it at load time.
export const config = {
  runner: 'local',
  specs: ['./test/e2e/**/*.spec.ts'],
  maxInstances: 1,

  services: [
    [
      '@wdio/tauri-service',
      {
        appBinaryPath: './src-tauri/target/debug/alizarin',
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
        application: './src-tauri/target/debug/alizarin',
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
