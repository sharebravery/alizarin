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
import fs from 'node:fs'
import net, { type AddressInfo } from 'node:net'
import path from 'node:path'
import os from 'node:os'
import { SevereServiceError } from 'webdriverio'

const isWindows = process.platform === 'win32'
const appBinaryPath = `./src-tauri/target/debug/${isWindows ? 'alizarin.exe' : 'alizarin'}`
const macosNativeSpecs = [
  './test/e2e/r8a3-workspace-picker.macos.spec.ts',
  './test/e2e/r8a4-sidebar-seed-resize.spec.ts',
  './test/e2e/r8b2-drag.spec.ts',
]

function getE2EDataDir(): string {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'com.alizarin.editor.e2e')
  } else if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'com.alizarin.editor.e2e')
  } else {
    return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'com.alizarin.editor.e2e')
  }
}

// Check the port before the service starts the binary. Otherwise the service
// can mistake an older app listening on its default port for this run's app.
function selectEmbeddedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const listener = net.createServer()
    listener.once('error', reject)
    listener.listen(Number(process.env.TAURI_WEBDRIVER_PORT ?? 0), '127.0.0.1', () => {
      const { port } = listener.address() as AddressInfo
      listener.close((error) => error ? reject(error) : resolve(port))
    })
  })
}

export const config = {
  runner: 'local',
  async onPrepare() {
    try {
      process.env.TAURI_WEBDRIVER_PORT = String(await selectEmbeddedPort())
      const dir = getE2EDataDir()
      fs.rmSync(dir, { recursive: true, force: true })
      fs.mkdirSync(dir, { recursive: true })
      // English copy assertions share this test-only initial preference.
      fs.writeFileSync(path.join(dir, 'preferences.json'), JSON.stringify({
        preferences: { schemaVersion: 1, preferences: { language: 'en' } },
      }))
    } catch (error) {
      throw new SevereServiceError(`Could not initialize the isolated desktop run: ${error}`)
    }
  },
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
    './test/e2e/r8a2-main-bootstrap.spec.ts',
    './test/e2e/r8a3-settings.spec.ts',
    ...(process.platform === 'darwin' ? macosNativeSpecs : []),
    ...(process.platform === 'linux' ? ['./test/e2e/linux-preview.spec.ts'] : []),
    './test/e2e/writing-flow.spec.ts',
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
