# Local desktop E2E / real-input acceptance notes

Host-specific techniques that are NOT Alizarin architecture rules. Follow the binding
contract in `docs/E2E_TESTING.md`; use this file for how to run things on a macOS host.

## Launching the debug app for real-app checks

- Fast iteration: `pnpm tauri dev`.
- Detached real-input acceptance: `pnpm tauri build --debug` once, then
  `open src-tauri/target/debug/bundle/macos/Alizarin.app`. The bundle runs detached and
  is not reaped when an exec session ends.
- Never `open -n <bare executable>`: LaunchServices routes non-bundle executables to the
  default terminal app, spawning a blank terminal window per call. `open` is only safe on
  a `.app` bundle.
- Bare-binary `nohup` launches of the debug executable get reaped by the host and are
  unreliable.

## Real-input tooling (macOS)

- Accessibility tree + real keyboard/pointer: AppleScript System Events
  (`keystroke`, `key code`, `click at`, AX element roles/descriptions). Requires
  Accessibility permission for the hosting terminal.
- Real mouse drags: a tiny CGEvent helper (Swift `swiftc`, CoreGraphics) posting
  `leftMouseDown`/`leftMouseDragged`/`leftMouseUp`.
- Screenshots: `screencapture -x -R x,y,w,h`.

The WDIO configuration selects the System Events Workspace picker and the
CoreGraphics divider-resize and file-drag specs on macOS. The other specs use
the shared desktop driver, including the
native protection checks for external changes, guarded windows and recovery.
The macOS drag results cover WKWebView. Real Windows drag remains part of
WebView2 acceptance.

These tools are supporting evidence only; the product contract is defined by real
behavior and the binding docs.

## Full-suite runs: keep the app foreground

The full `pnpm test:e2e` suite is timing/focus-sensitive. Intermittent failures
have been traced to the app window losing OS focus mid-run (in a background
WKWebView, rAF is throttled, so Base UI popup unmount and focus-dependent
assertions can stall). The confirmed trigger is another window taking OS focus
during the run - e.g. clicking into another application - which deactivates the
Alizarin window. Treat "the Alizarin window stays foreground for the whole run"
as a host precondition: do not click/switch to other windows while the suite is
running. Do not add retries/pauses or production workarounds to paper over focus
contention.
