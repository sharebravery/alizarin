#!/usr/bin/env bash
set -euo pipefail

tag="${1:?Pass the version tag, such as v0.1.0}"
output="${2:?Pass the output directory}"
mkdir -p "$output"
output="$(cd "$output" && pwd)"
cd "$(dirname "$0")/../.."

if [[ "$(uname -sm)" != "Darwin arm64" ]]; then
  echo "This package requires a macOS Apple Silicon host." >&2
  exit 1
fi

node .github/scripts/check-release.mjs "$tag"
target=aarch64-apple-darwin
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/src-tauri/target}"
app_bundle="$CARGO_TARGET_DIR/$target/release/bundle/macos/Alizarin.app"
APPLE_SIGNING_IDENTITY=- pnpm tauri build --ci --target "$target" --bundles app -- --locked

verify_app() {
  local app="$1" plist="$1/Contents/Info.plist" signature executable
  codesign --verify --deep --strict --verbose=2 "$app"
  signature="$(codesign --display --verbose=4 "$app" 2>&1)"
  executable="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$plist")"
  if [[ "$signature" != *"Signature=adhoc"* ||
    "$(lipo -archs "$app/Contents/MacOS/$executable")" != arm64 ||
    "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist")" != com.alizarin.editor ||
    "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist")" != "${tag#v}" ]]; then
    echo "Expected the ad hoc signed arm64 production app for $tag." >&2
    return 1
  fi
}

verify_app "$app_bundle"
archive="Alizarin-$tag-macos-arm64-adhoc.zip"
stage="$(mktemp -d "$output/.package.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
ditto -c -k --sequesterRsrc --keepParent "$app_bundle" "$stage/$archive"
ditto -x -k "$stage/$archive" "$stage/unpacked.noindex"
verify_app "$stage/unpacked.noindex/Alizarin.app"

(
  cd "$stage"
  shasum -a 256 "$archive" > SHA256SUMS
  shasum -a 256 -c SHA256SUMS
)
mv "$stage/$archive" "$stage/SHA256SUMS" "$output/"
