#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "$*" >&2
  exit 1
}

cd "${1:?Pass the verified artifact directory}"
releases="repos/$GITHUB_REPOSITORY/releases"
archive="Alizarin-$RELEASE_TAG-macos-arm64-adhoc.zip"
marker="<!-- alizarin-release run=$GITHUB_RUN_ID commit=$RELEASE_COMMIT tag-object=$RELEASE_TAG_OBJECT -->"

archive_hash="$(sha256sum "$archive")"
archive_hash="${archive_hash%% *}"
[[ "$(cat SHA256SUMS)" == "$archive_hash  $archive" ]] ||
  fail "SHA256SUMS does not match the release ZIP."
sums_hash="$(sha256sum SHA256SUMS)"
sums_hash="${sums_hash%% *}"
expected="$(jq -n --arg zip "$archive" --arg zipHash "$archive_hash" --arg sumsHash "$sums_hash" '
  [{name: $zip, digest: ("sha256:" + $zipHash), state: "uploaded"},
   {name: "SHA256SUMS", digest: ("sha256:" + $sumsHash), state: "uploaded"}] | sort_by(.name)
')"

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

This build is for Apple Silicon. Download the macOS arm64 ZIP and SHA256SUMS
into the same folder, then run shasum -a 256 -c SHA256SUMS. Extract the ZIP
to get Alizarin.app and its license notices.

The app targets macOS 14 or later. Desktop testing has been on macOS 26.6.
The app is ad hoc signed without Apple notarization, so Gatekeeper may block
it. [Apple's downloaded-app guidance](https://support.apple.com/en-us/102445)
and the repository README cover the macOS prompt and source build option.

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

for asset in "$archive" SHA256SUMS; do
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
