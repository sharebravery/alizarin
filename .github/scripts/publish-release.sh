#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "$*" >&2
  exit 1
}

cd "${1:?Pass the verified artifact directory}"
releases="repos/$GITHUB_REPOSITORY/releases"
mac_zip="Alizarin-$RELEASE_TAG-macos-arm64-adhoc.zip"
windows_zip="Alizarin-$RELEASE_TAG-windows-x64.zip"
ubuntu_deb="Alizarin-$RELEASE_TAG-ubuntu-24.04-amd64.deb"
packages=("$mac_zip" "$windows_zip" "$ubuntu_deb")
assets=("${packages[@]}" SHA256SUMS)
marker="<!-- alizarin-release run=$GITHUB_RUN_ID commit=$RELEASE_COMMIT tag-object=$RELEASE_TAG_OBJECT -->"

package_sums="$(sha256sum "${packages[@]}")"
printf '%s\n' "$package_sums" | cmp -s - SHA256SUMS ||
  fail "SHA256SUMS does not match all three release packages."
asset_sums="$(sha256sum "${assets[@]}")"
expected="$(jq -Rn '
  [inputs | capture("^(?<hash>[0-9a-f]{64})  (?<name>.+)$") |
    {name, digest: ("sha256:" + .hash), state: "uploaded"}] | sort_by(.name)
' <<< "$asset_sums")"

verify_tag() {
  local current
  current="$(gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$RELEASE_TAG" --jq '.object.sha')"
  [[ "$current" == "$RELEASE_TAG_OBJECT" ]] || fail "The tag changed after validation."
}

verify_tag
matches="$(gh api --paginate --slurp "$releases?per_page=100" |
  jq --arg tag "$RELEASE_TAG" '[.[][] | select(.tag_name == $tag)]')"
case "$(jq 'length' <<< "$matches")" in
  0)
    notes="## Alizarin desktop preview

Download the package for your platform and compare its SHA-256 with the matching
line in \`SHA256SUMS\`. Every package includes the MIT license and third-party notices.

- **macOS 14+ on Apple Silicon**. Download \`$mac_zip\` and extract
  \`Alizarin.app\`. To compute the ZIP's hash, run \`shasum -a 256 $mac_zip\`.
  The app is ad hoc signed without Apple notarization, so Gatekeeper may
  block it. [Apple's downloaded-app guidance](https://support.apple.com/en-us/102445)
- **Windows 11 x64**. Download \`$windows_zip\`, extract it and open
  \`Alizarin-$RELEASE_TAG-windows-x64-setup.exe\` to install for your account.
  In PowerShell, run \`Get-FileHash ./$windows_zip -Algorithm SHA256\` to
  compute the ZIP's hash. Setup downloads Microsoft's WebView2 Evergreen
  bootstrapper if the runtime is missing. Windows SmartScreen may warn
  about the unsigned installer. Build, silent installation and executable
  checks run on a Windows Server 2025 GitHub-hosted runner. Windows 11
  physical-device acceptance is pending.
- **Ubuntu 24.04 Desktop x64 (preview)**. Download \`$ubuntu_deb\`, run
  \`sha256sum $ubuntu_deb\` to compute its hash, then install with
  \`sudo apt install ./$ubuntu_deb\`. The installed app is tested under X11.
  GNOME Wayland and system input methods remain unverified. If WebKitGTK
  cannot read a clipboard image, drag the image file into the editor.

$marker"
    release="$(gh api --method POST "$releases" \
      -f tag_name="$RELEASE_TAG" -f target_commitish="$RELEASE_COMMIT" \
      -f name="$RELEASE_TAG" -f body="$notes" \
      -F draft=true -F prerelease="$RELEASE_PRERELEASE" -F generate_release_notes=true)"
    ;;
  1)
    release="$(jq '.[0]' <<< "$matches")"
    if [[ "$(jq -r '.draft' <<< "$release")" == false ]]; then
      echo "$RELEASE_TAG already has a published Release."
      exit 0
    fi
    ;;
  *) fail "Multiple Releases use $RELEASE_TAG. Resolve them before publishing." ;;
esac

release_id="$(jq -er '.id' <<< "$release")"
read_draft() {
  release="$(gh api "$releases/$release_id")"
  jq -e --arg marker "$marker" --arg tag "$RELEASE_TAG" --argjson prerelease "$RELEASE_PRERELEASE" '
    .draft and .tag_name == $tag and .prerelease == $prerelease and ((.body // "") | contains($marker))
  ' <<< "$release" > /dev/null || fail "Release $release_id is no longer this run's draft."
}

read_draft
if ! jq -e --argjson expected "$expected" '
  [.assets[] | {name, digest, state}] | all(. as $asset | $expected | index($asset) != null)
' <<< "$release" > /dev/null; then
  fail "The draft has unexpected or incomplete assets. It was left untouched."
fi

for asset in "${assets[@]}"; do
  read_draft
  if ! jq -e --arg name "$asset" '.assets | any(.name == $name)' <<< "$release" > /dev/null; then
    upload_url="$(jq -er '.upload_url | split("{")[0]' <<< "$release")"
    gh api --method POST "$upload_url?name=$asset" \
      --header 'Content-Type: application/octet-stream' --input "$asset" > /dev/null
  fi
done

read_draft
jq -e --argjson expected "$expected" '
  [.assets[] | {name, digest, state}] | sort_by(.name) == $expected
' <<< "$release" > /dev/null || fail "The draft is missing verified release assets."

verify_tag
gh api --method PATCH "$releases/$release_id" -F draft=false --jq '.html_url'
