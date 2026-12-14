# CI and GitHub Releases

| Workflow | Trigger | Checks and output |
| --- | --- | --- |
| CI | Pull requests targeting `main`, pushes to `main`, or manual dispatch | One Linux job runs TypeScript checks, Vitest, the production frontend build and `cargo check --locked --all-targets`. |
| Platform CI | Manual dispatch | Native macOS and Windows `cargo test --locked`. Both jobs use the default Cargo features and skip the shared frontend setup and checks. |
| Release | Initial version tag push, or manual dispatch from Actions | Validates versions, builds and verifies the macOS disk image, Windows installer and Ubuntu preview `.deb`, and keeps the three packages and shared checksum as Actions artifacts for 7 days. Only a tag push to `sharebravery/alizarin` can publish a Release. |
| Ubuntu 24.04 preview | Push to `sharebravery/alizarin-ubuntu-lts`, or called by the Release workflow | Builds the native x86_64 production `.deb`, validates the bundle and runs an installed-app smoke test plus a focused WebKitGTK WDIO spec. Artifacts are retained for 90 days. |

For a packaging preview, use **Actions → Release → Run workflow** and select
the branch to build. Its checked-in version determines the filenames. The
read-only preview creates no tag or GitHub Release. Download the
`release-files-attempt-*` artifact for the three verified packages and their
shared `SHA256SUMS`. The workflow builds on `macos-15` (Apple Silicon),
`windows-2025` (x64) and `ubuntu-24.04` (amd64).
[GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)

Run the publish candidate's preview on `main` to warm the Windows Rust
cache. A successful manual preview saves compiled dependencies, and the tag
build restores a compatible cache from the default branch. Each tag build
compiles Alizarin from the validated checkout, creates a fresh installer, and
verifies it by installing and launching the editor.
[GitHub Actions cache scope](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#restrictions-for-accessing-a-cache)

## Publish a version

1. Set the same version in `package.json`, `src-tauri/tauri.conf.json` and
   `src-tauri/Cargo.toml`. Update `src-tauri/Cargo.lock` for the new root
   package version and verify the locked build. Check CI on `main` and the
   read-only packaging preview for the same commit before tagging.
2. Push one new tag for that commit, for example `v1.0.0` or
   `v1.1.0-rc.1`. Use SemVer with a `v` prefix and no `+build` metadata.
   Keep version tags fixed. Where available, configure a GitHub tag ruleset
   for `v*` that restricts updates and deletions. GitHub's immutable releases
   setting can protect a published release's tag and assets.
   [Tag rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) · [Immutable releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
3. The workflow checks the tag, event and checked-out commit against each
   other, and checks that the commit is in `main` history. All three packaging
   jobs check out that commit. After they pass, the assembly job downloads the
   exact artifact IDs from the current run, reads each package from its own
   directory, and generates the single checksum file. The publishing job
   alone has `contents: write`. It stages the four verified assets in a
   GitHub draft with generated release notes and makes the whole release
   visible after checking all uploaded digests and rechecking the tag.
   A prerelease version creates a GitHub prerelease. The published Release
   follows the repository's existing visibility and access.

If publishing fails after a draft is created, use **Re-run failed jobs** so
the publish job can reuse the original assembled artifact. The workflow
resumes its own draft, reusing matching assets and uploading missing ones.
It leaves published releases and other drafts alone. If the draft contains
an incomplete or mismatched asset, inspect the unfinished draft and remove
the affected asset before retrying with the original artifact. If a required
artifact has expired,
remove the unfinished draft before rerunning the full workflow. Wait for the
active publisher to stop before editing an unfinished draft.

## Assets and platform coverage

Starting with v1.0.0, the release contains `Alizarin-vX.Y.Z-macos-arm64.dmg`,
`Alizarin-vX.Y.Z-windows-x64-setup.exe`, `Alizarin-vX.Y.Z-ubuntu-24.04-amd64.deb`
and `SHA256SUMS`. Each package includes the project license and third-party
notices. When downloading one platform, compare the hash of that package
with its line in `SHA256SUMS`. To verify all three packages at once on macOS,
place them beside the checksum file and run
`shasum -a 256 -c SHA256SUMS`.

### macOS arm64

Open the DMG and drag `Alizarin.app` to Applications. The image also contains
the project license and third-party notices. The workflow strictly verifies
the app's ad hoc signature before creating the image and again from the
mounted image. The signature has no Apple Developer ID or notarization ticket.
If Gatekeeper warns or blocks the downloaded app, see
[Apple's guidance](https://support.apple.com/en-us/102445) or
[build from source](../README.md#preview-or-run-locally).
[Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/#ad-hoc-signing)

Production builds and WKWebView have been exercised locally on Apple Silicon
with macOS 26.6. macOS 14 is the configured deployment minimum.

On an Apple Silicon development host with the README's toolchain, run the
same packaging script as CI after `pnpm install --frozen-lockfile`:

```sh
rustup target add aarch64-apple-darwin
rustup component add rust-docs
cargo install cargo-about --version 0.9.3 --locked --features cli
output="$(mktemp -d)"
CARGO_TARGET_DIR="$output/target.noindex" bash .github/scripts/package-macos.sh \
  v1.0.0 "$output/files"
```

Use the version checked into your branch. The temporary directory contains the
build and DMG.

### Windows x64

Open `Alizarin-vX.Y.Z-windows-x64-setup.exe`. The NSIS installer installs
Alizarin and its license notices for the current account. It downloads
Microsoft's Evergreen WebView2 bootstrapper if the runtime is missing.
SmartScreen may warn about the unsigned installer.
[Tauri Windows Installer](https://v2.tauri.app/distribute/windows-installer/) ·
[Tauri bundle configuration](https://v2.tauri.app/reference/config/#nsisinstallermode) ·
[Rust MSVC targets](https://doc.rust-lang.org/stable/rustc/platform-support/windows-msvc.html) ·
[Microsoft WebView2 distribution](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)

The release job runs `cargo check --locked --all-targets` for
`x86_64-pc-windows-msvc` and builds the production NSIS package using the
frozen pnpm and Cargo locks. It runs the built installer silently in a
temporary directory before upload. It verifies the NSIS setup version,
current-user registration, WebView2 Runtime registration, and the installed
x64 executable's version and hash against the NSIS payload. The assembly job
downloads the uploaded installer by artifact ID after the Windows job completes.
When the runner has an
interactive desktop, it checks the installed WebView2 editor window and
normal process exit. See the Windows job log for the recorded outcome.
Hosted Windows Server 2025 coverage leaves physical Windows 11 acceptance
and Authenticode signing pending.

### Ubuntu 24.04 preview

The same read-only Ubuntu workflow verifies the `.deb` for each release and
can build a standalone preview on the dedicated branch. The release includes
the `.deb` and shared `SHA256SUMS`. Actions keeps the installation and desktop
verification logs under `alizarin-ubuntu-24.04-x64-attempt-*` and the WebdriverIO
logs in a separate artifact for 90 days.
[Ubuntu preview runs](https://github.com/sharebravery/alizarin/actions/workflows/ubuntu-preview.yml)

On Ubuntu 24.04 Desktop x86_64, verify the downloaded `.deb` with
`sha256sum --ignore-missing -c SHA256SUMS`,
then install the downloaded package with `sudo apt install ./<filename>.deb`.
The package registers the Markdown MIME handler for **Open With**. Project
and third-party license notices are installed under `/usr/share/doc/alizarin/`.

The hosted smoke test uses Xvfb, Openbox and a dedicated D-Bus session.
The logs record the actual installed-app checks. GNOME Wayland and IME
acceptance remain pending. [Tauri Debian bundling](https://v2.tauri.app/distribute/debian/) · [Tauri WebDriver CI](https://v2.tauri.app/develop/tests/webdriver/ci/)

For bundled
dependency source and license attribution, see
[Third-party notices](../THIRD_PARTY_NOTICES.md).

[Tauri CLI build reference](https://v2.tauri.app/reference/cli/#build)
