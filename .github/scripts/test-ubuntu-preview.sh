#!/usr/bin/env bash
set -euo pipefail

output="$(realpath "${1:?Pass the preview artifact directory}")"
if [[ "${2:-}" != session ]]; then
  script="$(realpath "${BASH_SOURCE[0]}")"
  cd "$output"
  sha256sum -c SHA256SUMS
  deb="$(find "$output" -maxdepth 1 -name 'Alizarin-*-ubuntu-24.04-amd64.deb' -print)"
  sudo apt-get install -y "$deb"
  trap 'sudo apt-get purge -y alizarin' EXIT
  dpkg-query -W alizarin
  dpkg -V alizarin
  test -x /usr/bin/alizarin
  test -r /usr/share/doc/alizarin/Third-Party-Notices/native-licenses.md
  dbus-run-session -- xvfb-run -a -s '-screen 0 1600x1000x24' bash "$script" "$output" session
  sudo apt-get purge -y alizarin
  trap - EXIT
  test ! -e /usr/bin/alizarin
  test ! -e /usr/share/applications/Alizarin.desktop
  test ! -e /usr/share/doc/alizarin
  echo "Installed and uninstalled the verified deb."
  exit
fi

fixture="$(mktemp -d)"
export HOME="$fixture/home"
export XDG_DATA_HOME="$fixture/data"
export XDG_CONFIG_HOME="$fixture/config"
export XDG_CACHE_HOME="$fixture/cache"
export XDG_RUNTIME_DIR="$fixture/runtime"
export XDG_SESSION_TYPE=x11
export LANG=C.UTF-8
unset LANGUAGE LC_ALL LC_MESSAGES
mkdir -p "$HOME" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
mkdir -m 700 "$XDG_RUNTIME_DIR"
touch "$output/app.log"
openbox > "$output/window-manager.log" 2>&1 &
trap 'status=$?; if (( status )); then scrot -o "$output/desktop-failure.png" || true; wmctrl_output="$(xdotool search --onlyvisible --name . 2>/dev/null || true)"; printf "Visible X11 windows: %s\n" "$wmctrl_output"; cat "$output/app.log"; fi; jobs -pr | xargs -r kill; rm -rf "$fixture"' EXIT
echo "Installed production binary on $(. /etc/os-release && printf '%s' "$PRETTY_NAME"), $(uname -m), Xvfb X11 with Openbox and a dedicated D-Bus session."

wait_for() {
  local description="$1"
  shift
  for ((i = 0; i < 120; i++)); do
    if "$@"; then
      echo "$description"
      return
    fi
    sleep 0.25
  done
  echo "Timed out: $description" >&2
  return 1
}

owner() {
  gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
    --method org.freedesktop.DBus.GetNameOwner com.alizarin.editor.SingleInstance 2>/dev/null
}

app_window() {
  xdotool search --onlyvisible --name '^Alizarin$' 2>/dev/null | tail -n 1
}

app_stopped() {
  ! owner
}

launch() {
  /usr/bin/alizarin "$@" >> "$output/app.log" 2>&1 &
}

close_active() {
  xdotool key alt+F4
}

launch
wait_for "Fresh account: window opened with no XDG Documents." app_window
test -d "$HOME/Alizarin"
test ! -e "$HOME/Documents"
xdotool windowactivate --sync "$(app_window)"
xdotool type 'First writing on Ubuntu'
wait_for "First keystrokes materialized a Markdown file in ~/Alizarin." \
  grep -rlFx 'First writing on Ubuntu' "$HOME/Alizarin"
printf 'Clipboard text on Ubuntu' | xclip -selection clipboard -i
xdotool key End Return ctrl+v
wait_for "The native clipboard pasted plain text into the saved file." \
  grep -rlFx 'Clipboard text on Ubuntu' "$HOME/Alizarin"
close_active
wait_for "The normal close released the single-instance bus name." app_stopped

desktop=/usr/share/applications/Alizarin.desktop
mkdir -p "$fixture/cold" "$fixture/warm"
cold="$fixture/cold/笔记 one.md"
warm="$fixture/warm/笔记 two.markdown"
relative="$fixture/warm/relative note.md"
printf '# Cold Markdown\n' > "$cold"
printf '# Warm Markdown\n' > "$warm"
printf '# Relative Markdown\n' > "$relative"
test "$(gio info -a standard::content-type "$cold" | sed -n 's/.*standard::content-type: //p')" = text/markdown
test "$(gio info -a standard::content-type "$warm" | sed -n 's/.*standard::content-type: //p')" = text/markdown

recent="$XDG_DATA_HOME/com.alizarin.editor/recent.json"
opened() {
  test -f "$recent" && grep -Fq "$1" "$recent"
}

gio launch "$desktop" "$cold" "$warm" >> "$output/app.log" 2>&1
wait_for "Cold GIO desktop launch opened the spaced Unicode .md file." opened "$cold"
wait_for "The same %F launch opened the .markdown file." opened "$warm"
instance="$(owner)"
(cd "$(dirname "$relative")" && /usr/bin/alizarin "$(basename "$relative")" >> "$output/app.log" 2>&1)
wait_for "The live instance opened a relative path using the sender cwd." opened "$relative"
test "$(owner)" = "$instance"
warm_next="$fixture/warm/另一个 note.md"
printf '# Another Warm Markdown\n' > "$warm_next"
gio launch "$desktop" "$warm_next" "$cold" >> "$output/app.log" 2>&1
wait_for "Warm GIO desktop launch routed a new file into the existing process." opened "$warm_next"
test "$(owner)" = "$instance"
for ((i = 0; i < 4; i++)); do
  xdotool windowactivate --sync "$(app_window)"
  close_active
  sleep 0.4
done
wait_for "Closing file windows released the live single-instance bus name." app_stopped

printf 'XDG_DOCUMENTS_DIR="$HOME/Localized Documents"\n' > "$XDG_CONFIG_HOME/user-dirs.dirs"
launch
wait_for "Relaunch with an XDG Documents path displayed the Workspace." app_window
test -d "$HOME/Localized Documents/Alizarin"
close_active
wait_for "The app exited after relaunch." app_stopped
