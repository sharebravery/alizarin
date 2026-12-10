#!/usr/bin/env bash
set -euo pipefail

output="${1:?Pass an output directory}"
mkdir -p "$output"
output="$(realpath "$output")"
cd "$(dirname "$0")/../.."
. /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" == 24.04 && "$(uname -m)" == x86_64 ]]
node .github/scripts/check-release.mjs
node --version
pnpm --version
pnpm tauri --version
rustc --version

target=x86_64-unknown-linux-gnu
version="$(node -p 'require("./package.json").version')"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/src-tauri/target}"
bundle="$CARGO_TARGET_DIR/$target/release/bundle/deb/Alizarin_${version}_amd64.deb"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

# Inspect the output of the locked bundler before substituting the upstream
# desktop template with the file-argument field code added.
pnpm tauri build --ci --target "$target" --bundles deb -- --locked
dpkg-deb --extract "$bundle" "$stage/stock"
stock_desktop="$stage/stock/usr/share/applications/Alizarin.desktop"
grep -E '^(Exec|MimeType)=' "$stock_desktop"
template=""
if ! grep -Eq '^Exec=.*[[:space:]]%F([[:space:]]|$)' "$stock_desktop"; then
  template="$PWD/.github/scripts/ubuntu.desktop"
fi

docs="$stage/doc"
notices="$docs/Third-Party-Notices"
mkdir -p "$notices/Ubuntu"
cp LICENSE "$docs/copyright"
cp licenses/SHADCN.txt licenses/FORMAT.txt licenses/NATIVE-UPSTREAM.md dist/renderer-licenses.md "$notices/"
cp node_modules/tailwindcss/LICENSE "$notices/TAILWIND-CSS.txt"
cp node_modules/tw-animate-css/LICENSE "$notices/TW-ANIMATE-CSS.txt"
cp "$(rustc --print sysroot)/share/doc/rust/COPYRIGHT-library.html" "$notices/RUST-STANDARD-LIBRARY.html"
cargo about generate --manifest-path src-tauri/Cargo.toml --config licenses/about-linux.toml \
  --locked --fail --features tauri/custom-protocol \
  --output-file "$notices/native-licenses.md" licenses/native-licenses.hbs

binary="$stage/stock/usr/bin/alizarin"
objdump -p "$binary" | awk '$1 == "NEEDED" { print $2 }' > "$stage/needed"
ldd "$binary" > "$stage/ldd"
cat "$stage/ldd"
if grep -Fq 'not found' "$stage/ldd"; then
  echo "The production binary has unresolved shared libraries." >&2
  exit 1
fi
# The deb uses Ubuntu's shared libraries. Include the copyright notices of the
# directly linked packages and record their build-runner versions.
while IFS= read -r library; do
  resolved="$(awk -v library="$library" '$1 == library && $2 == "=>" {print $3}' "$stage/ldd")"
  if [[ -z "$resolved" && "$library" == ld-linux-x86-64.so.2 ]]; then
    resolved="$(awk -v library="/lib64/$library" '$1 == library {print $1}' "$stage/ldd")"
  fi
  [[ -n "$resolved" ]]
  resolved="$(realpath "$resolved")"
  owner="$(dpkg-query -S "$resolved" 2>/dev/null || dpkg-query -S "${resolved#/usr}")"
  owner="${owner%%: /*}"
  package="${owner%%:*}"
  dpkg-query -W -f='${binary:Package} ${Version}\n' "$owner"
  cp "/usr/share/doc/$package/copyright" "$notices/Ubuntu/$package.txt"
done < "$stage/needed" | sort -u > "$notices/Ubuntu/packages.txt"

node --input-type=module - "$docs" "$template" > "$stage/config.json" <<'JS'
const [docs, desktopTemplate] = process.argv.slice(2)
const deb = { files: { '/usr/share/doc/alizarin': docs } }
if (desktopTemplate) deb.desktopTemplate = desktopTemplate
console.log(JSON.stringify({ bundle: { category: 'Productivity', linux: { deb } } }))
JS
pnpm tauri bundle --ci --target "$target" --bundles deb --config "$stage/config.json"

dpkg-deb --info "$bundle"
test "$(dpkg-deb -f "$bundle" Package)" = alizarin
test "$(dpkg-deb -f "$bundle" Architecture)" = amd64
test "$(dpkg-deb -f "$bundle" Version)" = "$version"
depends="$(dpkg-deb -f "$bundle" Depends)"
[[ "$depends" == *libwebkit2gtk-4.1-0* && "$depends" == *libgtk-3* ]]
dpkg-deb --extract "$bundle" "$stage/final"
root="$stage/final"
file "$root/usr/bin/alizarin" | grep -E 'ELF 64-bit.*x86-64'
cmp "$binary" "$root/usr/bin/alizarin"
desktop="$root/usr/share/applications/Alizarin.desktop"
desktop-file-validate "$desktop"
grep -Fx 'Exec=alizarin %F' "$desktop"
grep -Ex 'MimeType=text/markdown;?' "$desktop"
icon="$(sed -n 's/^Icon=//p' "$desktop")"
find "$root/usr/share/icons/hicolor" -name "$icon.png" -exec file {} + | grep 'PNG image data'
diff -qr "$docs" "$root/usr/share/doc/alizarin"
cmp LICENSE "$root/usr/share/doc/alizarin/copyright"

archive="Alizarin-v$version-ubuntu-24.04-amd64.deb"
cp "$bundle" "$output/$archive"
(
  cd "$output"
  sha256sum "$archive" > SHA256SUMS
  sha256sum -c SHA256SUMS
)
