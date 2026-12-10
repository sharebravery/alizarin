# CI and GitHub Releases

| Workflow | Trigger | Checks and output |
| --- | --- | --- |
| CI | Pull requests targeting `main`, pushes to `main`, or manual dispatch | One Linux job runs TypeScript checks, Vitest, the production frontend build and `cargo check --locked --all-targets`. |
| Platform CI | Manual dispatch | Native macOS and Windows `cargo test --locked`. Both jobs use the default Cargo features and skip the shared frontend setup and checks. |
| Release | Initial version tag push, or manual dispatch from Actions | Checks versions and builds the macOS arm64 production app. The ZIP and checksum are kept as an Actions artifact for 7 days. Only a tag push to `sharebravery/alizarin` can publish a Release. |
| Ubuntu 24.04 preview | Push to `sharebravery/alizarin-ubuntu-lts` in the private repository | Builds the native x86_64 production `.deb`, validates the bundle and runs an installed-app smoke test plus a focused WebKitGTK WDIO spec. Artifacts are retained for 90 days. |

For a packaging preview, use **Actions → Release → Run workflow** and select
the branch to build. Its checked-in version determines the artifact filename.
The preview has read-only repository permissions. It needs no tag and creates
no GitHub Release. PRs also use read-only permissions. The manual platform
matrix keeps macOS and Windows runner use on demand. The release workflow uses
an arm64 `macos-15` runner only when packaging a version or preview. Hosted
jobs in the private repository draw from the account's Actions allowance.
[GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)

## Publish a version

1. Set the same version in `package.json`, `src-tauri/tauri.conf.json` and
   `src-tauri/Cargo.toml`. Update `src-tauri/Cargo.lock` for the new root
   package version and verify the locked build. Merge the release commit into
   `main` and check its CI result before tagging.
2. Push one new tag for that commit, for example `v0.1.0` or
   `v0.2.0-rc.1`. Use SemVer with a `v` prefix and no `+build` metadata.
   Keep version tags fixed. Where available, configure a GitHub tag ruleset
   for `v*` that restricts updates and deletions. GitHub's immutable releases
   setting can protect a published release's tag and assets.
   [Tag rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) · [Immutable releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
3. The workflow checks the tag, event and checked-out commit against each
   other, and checks that the commit is in `main` history. After packaging
   succeeds, the publishing job rechecks the tag and stages the two verified
   files in a GitHub draft with generated release notes. It publishes the
   draft after checking both uploaded SHA-256 digests and rechecking the tag.
   A prerelease version creates a GitHub prerelease. The published Release
   follows the repository's existing visibility and access.

If publishing fails after a draft is created, use **Re-run failed jobs** so
the publish job can reuse the original artifact. The workflow resumes its own
draft, reusing matching assets and uploading missing ones. It leaves published
releases and other drafts alone. If the draft contains an incomplete or
mismatched asset, inspect the unfinished draft and remove the affected asset
before retrying with the original artifact. If that artifact has expired,
remove the unfinished draft before rerunning the full workflow. Wait for the
active publisher to stop before editing an unfinished draft.

## Assets and platform coverage

The release assets list contains `Alizarin-vX.Y.Z-macos-arm64-adhoc.zip`
and `SHA256SUMS`. The ZIP contains `Alizarin.app`, the project license and
third-party notices at its root. Download both files into the same directory
and run `shasum -a 256 -c SHA256SUMS`.
The workflow strictly verifies the app's ad hoc signature before archiving
and after extraction. The signature has no Apple Developer ID or notarization
ticket. If Gatekeeper warns or blocks the downloaded app, see
[Apple's guidance](https://support.apple.com/en-us/102445) or
[build from source](../README.md#preview-or-run-locally).
[Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/#ad-hoc-signing)

Production builds and WKWebView have been exercised locally on Apple Silicon
with macOS 26.6. macOS 14 is the configured deployment minimum. Intel and
older supported macOS runtime versions still need acceptance. Windows has
manual native CI. A Windows download requires real Windows 11 / Evergreen
WebView2 acceptance and a validated installer. Each additional target needs
its own verified package before joining the publish job's required assets.

## Ubuntu 24.04 preview

The dedicated Ubuntu preview workflow uses read-only repository permissions
and publishes an Actions artifact for repository members. Open the run and
download `alizarin-ubuntu-24.04-x64-attempt-*` before the 90-day retention
period ends. The archive includes `Alizarin-vX.Y.Z-ubuntu-24.04-amd64.deb`,
`SHA256SUMS` and the package, installation and desktop verification logs.
The run also retains a separate WebdriverIO log artifact.
The Ubuntu preview runs independently of the tag release workflow.
[Ubuntu preview runs](https://github.com/sharebravery/alizarin/actions/workflows/ubuntu-preview.yml)

On Ubuntu 24.04 Desktop x86_64, verify `SHA256SUMS` with `sha256sum -c SHA256SUMS`,
then install the downloaded package with `sudo apt install ./<filename>.deb`.
The package registers the Markdown MIME handler for **Open With**. Project
and third-party license notices are installed under `/usr/share/doc/alizarin/`.

The hosted smoke test uses Xvfb, Openbox and a dedicated D-Bus session.
The logs record the actual installed-app checks. GNOME Wayland and IME
acceptance remain pending. [Tauri Debian bundling](https://v2.tauri.app/distribute/debian/) · [Tauri WebDriver CI](https://v2.tauri.app/develop/tests/webdriver/ci/)

## Local macOS packaging

On an Apple Silicon development host with the README's toolchain, run the
same packaging script as CI after `pnpm install --frozen-lockfile`:

```sh
rustup target add aarch64-apple-darwin
rustup component add rust-docs
cargo install cargo-about --version 0.9.3 --locked
output="$(mktemp -d)"
CARGO_TARGET_DIR="$output/target.noindex" bash .github/scripts/package-macos.sh \
  v0.1.0 "$output/files"
(cd "$output/files" && shasum -a 256 -c SHA256SUMS)
```

Use the version checked into your branch. The temporary directory contains the
build and download files.
For the source and license notices included in the ZIP, see
[Third-party notices](../THIRD_PARTY_NOTICES.md).

[Tauri CLI build reference](https://v2.tauri.app/reference/cli/#build)
