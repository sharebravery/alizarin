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

command -v cargo-about > /dev/null || { echo "Install cargo-about 0.9.3 to generate native notices." >&2; exit 1; }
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
image="Alizarin-$tag-macos-arm64.dmg"
stage="$(mktemp -d "$output/.package.XXXXXXXX")"
mountpoint="$stage/mount"

detach_if_mounted() {
  local stage_device mount_device
  [[ -d "$mountpoint" ]] || return 0
  stage_device="$(stat -f '%d' "$stage")" || return 1
  mount_device="$(stat -f '%d' "$mountpoint")" || return 1
  if [[ "$stage_device" != "$mount_device" ]]; then
    hdiutil detach "$mountpoint" || hdiutil detach -force "$mountpoint"
  fi
}

cleanup() {
  local status=$?
  trap - EXIT
  trap '' INT TERM
  if ! detach_if_mounted; then
    echo "Could not detach the verification volume. Staging files remain at $stage." >&2
    exit 1
  fi
  rm -rf "$stage"
  exit "$status"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
distribution="$stage/distribution.noindex"
notices="$distribution/Third-Party-Notices"
mkdir -p "$notices" "$mountpoint"
ditto "$app_bundle" "$distribution/Alizarin.app"
ln -s /Applications "$distribution/Applications"
cp LICENSE "$distribution/LICENSE"
cp licenses/SHADCN.txt licenses/FORMAT.txt licenses/NATIVE-UPSTREAM.md dist/renderer-licenses.md "$notices/"
cp node_modules/tailwindcss/LICENSE "$notices/TAILWIND-CSS.txt"
cp node_modules/tw-animate-css/LICENSE "$notices/TW-ANIMATE-CSS.txt"
cp "$(rustc --print sysroot)/share/doc/rust/COPYRIGHT-library.html" "$notices/RUST-STANDARD-LIBRARY.html"
cargo about generate --manifest-path src-tauri/Cargo.toml --config licenses/about.toml \
  --locked --fail --features tauri/custom-protocol \
  --output-file "$notices/native-licenses.md" licenses/native-licenses.hbs

hdiutil create -srcfolder "$distribution" -fs HFS+ -format UDZO -volname Alizarin "$stage/$image"
hdiutil verify "$stage/$image"
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mountpoint" "$stage/$image"
verify_app "$mountpoint/Alizarin.app"
if [[ ! -L "$mountpoint/Applications" || "$(readlink "$mountpoint/Applications")" != /Applications ]]; then
  echo "Expected the disk image to contain the Applications shortcut." >&2
  exit 1
fi
cmp LICENSE "$mountpoint/LICENSE"
diff -qr "$notices" "$mountpoint/Third-Party-Notices"
hdiutil detach "$mountpoint"

mv "$stage/$image" "$output/"
