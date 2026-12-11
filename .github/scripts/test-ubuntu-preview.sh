#!/usr/bin/env bash
set -euo pipefail

output="$(realpath "${1:?Pass the preview artifact directory}")"
if [[ -z "${2:-}" ]]; then
  script="$(realpath "${BASH_SOURCE[0]}")"
  cd "$output"
  sha256sum -c SHA256SUMS
  deb="$(find "$output" -maxdepth 1 -name 'Alizarin-*-ubuntu-24.04-amd64.deb' -print)"
  sudo apt-get install -y "$deb"
  trap 'sudo apt-get purge -y alizarin' EXIT
  dpkg-query -W alizarin
  test -z "$(dpkg -V alizarin)"
  test -x /usr/bin/alizarin
  test -r /usr/share/doc/alizarin/Third-Party-Notices/native-licenses.md
  failures=0
  for group in ingress workspace editor drag print file-manager; do
    dbus-run-session -- xvfb-run -a -s '-screen 0 1600x1000x24' bash "$script" "$output" "$group" ||
      failures=$((failures + 1))
  done
  sudo apt-get purge -y alizarin
  trap - EXIT
  test ! -e /usr/bin/alizarin
  test ! -e /usr/share/applications/Alizarin.desktop
  test ! -e /usr/share/doc/alizarin
  echo "Installed and uninstalled the verified deb."
  exit "$failures"
fi

group="$2"
fixture="$(mktemp -d)"
export HOME="$fixture/home"
export XDG_DATA_HOME="$fixture/data"
export XDG_CONFIG_HOME="$fixture/config"
export XDG_CACHE_HOME="$fixture/cache"
export XDG_RUNTIME_DIR="$fixture/runtime"
export XDG_SESSION_TYPE=x11
export XDG_CURRENT_DESKTOP=XFCE
export GTK_PRINT_BACKENDS=file,cups
export LANG=C.UTF-8
unset LANGUAGE LC_ALL LC_MESSAGES
mkdir -p "$HOME" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
mkdir -m 700 "$XDG_RUNTIME_DIR"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$HOME"
dbus-update-activation-environment DISPLAY XAUTHORITY HOME XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_RUNTIME_DIR XDG_CURRENT_DESKTOP
gsettings set org.gnome.desktop.interface toolkit-accessibility true
app_log="$output/app-$group.log"
touch "$app_log"
openbox > "$output/window-manager-$group.log" 2>&1 &
cleanup() {
  local status=$?
  if (( status )); then
    scrot -o "$output/desktop-failure-$group.png" || true
    /usr/bin/timeout 5s /usr/bin/python3 "$script_dir/find-desktop-control.py" '.*' '.*' --list \
      > "$output/desktop-controls-$group.txt" || true
    cat "$app_log"
  fi
  jobs -pr | xargs -r kill 2>/dev/null || true
  if mountpoint -q "$XDG_RUNTIME_DIR/doc"; then
    fusermount3 -uz "$XDG_RUNTIME_DIR/doc" || true
  fi
  rm -rf "$fixture"
}
trap cleanup EXIT
echo "Testing $group with the installed production binary on $(. /etc/os-release && printf '%s' "$PRETTY_NAME"), $(uname -m), Xvfb X11 with Openbox and a dedicated D-Bus session."

wait_for() {
  local description="$1" deadline=$((SECONDS + 30))
  shift
  while (( SECONDS < deadline )); do
    if "$@"; then
      echo "$description"
      return
    fi
    sleep 0.25
  done
  echo "Timed out: $description" >&2
  return 1
}

control() {
  timeout 3s /usr/bin/python3 "$script_dir/find-desktop-control.py" "$@"
}

openbox_ready() {
  xprop -root _NET_SUPPORTED | grep -F '_NET_ACTIVE_WINDOW' >/dev/null
}

markdown_has_line() {
  test -f "$2" && grep -Fx "$1" "$2"
}

click_control() {
  local location x y button="$4"
  location="$(control "$1" "$2" "$3")" || return 1
  read -r x y <<< "$location"
  xdotool mousemove --sync "$x" "$y" click "$button"
}

owner() {
  gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
    --method org.freedesktop.DBus.GetNameOwner com.alizarin.editor.SingleInstance 2>/dev/null
}

app_window() {
  xdotool search --onlyvisible --name '^Alizarin$' 2>/dev/null | tail -n 1
}

app_window_count() {
  local count
  count="$(xdotool search --onlyvisible --name '^Alizarin$' 2>/dev/null | wc -l)"
  [[ "$count" -eq "$1" ]]
}

window_closed() {
  ! xdotool search --onlyvisible --name '^Alizarin$' 2>/dev/null | grep -Fx "$1" >/dev/null
}

app_stopped() {
  ! owner
}

opened() {
  local recent="$XDG_DATA_HOME/com.alizarin.editor/recent.json"
  test -f "$recent" && grep -Fq "$1" "$recent"
}

thunar_window() {
  xdotool search --onlyvisible --class '^Thunar$' 2>/dev/null | tail -n 1
}

launch() {
  /usr/bin/alizarin "$@" >> "$app_log" 2>&1 &
}

close_active() {
  xdotool key alt+F4
}

wait_for "Openbox is ready to activate windows." openbox_ready

case "$group" in
editor)
  launch
  wait_for "Fresh account: window opened with no XDG Documents." app_window
  test -d "$HOME/Alizarin"
  test ! -e "$HOME/Documents"
  xdotool windowactivate --sync "$(app_window)"
  xdotool type 'First writing on Ubuntu'
  doc="$HOME/Alizarin/Untitled.md"
  wait_for "English is the effective language for the C.UTF-8 session." control alizarin '^Toggle sidebar$' 'push button|toggle button'
  wait_for "First keystrokes materialized a Markdown file in ~/Alizarin." \
    markdown_has_line 'First writing on Ubuntu' "$doc"
  printf 'Clipboard text on Ubuntu' | xclip -selection clipboard -i
  xdotool key End Return ctrl+v
  wait_for "The native clipboard pasted plain text into the saved file." \
    markdown_has_line 'Clipboard text on Ubuntu' "$doc"
  png="$script_dir/../../build/icon.png"
  xclip -selection clipboard -i -t image/png < "$png"
  webkit="$(dpkg-query -W -f='${Version}' libwebkit2gtk-4.1-0)"
  if [[ "$webkit" == 2.52.6-0ubuntu0.24.04.2 ]]; then
    # WebKit bug 325114 supplies a transient HTML image instead of a File.
    cp "$doc" "$output/image-clipboard-before.md"
    xdotool key Home shift+End ctrl+v
    wait_for "The unavailable clipboard image showed the existing image notice." \
      control alizarin '^Could not paste the image\. Drag the image file into the editor\.$' --present
    xdotool key ctrl+c
    copied_selection() {
      [[ "$(xclip -selection clipboard -o)" == 'Clipboard text on Ubuntu' ]]
    }
    wait_for "The clipboard image left the editor selection intact." copied_selection
    cmp "$output/image-clipboard-before.md" "$doc"
    test ! -e "$(dirname "$doc")/assets"
    scrot -o "$output/image-clipboard-result.png"
  else
    xdotool key End Return ctrl+v
    pasted_png_matches() {
      local reference
      reference="$(sed -n 's/.*!\[.*\](\(assets\/[^)]*\.png\)).*/\1/p' "$doc")"
      [[ -n "$reference" ]] && cmp "$png" "$(dirname "$doc")/$reference"
    }
    wait_for "The PNG paste saved a relative assets reference and the original bytes." \
      pasted_png_matches
  fi

  xdotool key End Return
  xdotool type 'Selection before failed image paste'
  wait_for "The selection fixture was saved before the image-only HTML paste." \
    markdown_has_line 'Selection before failed image paste' "$doc"
  printf '%s' '<p><br><img src="blob:tauri://localhost/clipboard-only" alt="Transient"></p>' |
    xclip -selection clipboard -i -t text/html
  xdotool key Home shift+End ctrl+v ctrl+c
  copied_html_selection() {
    [[ "$(xclip -selection clipboard -o)" == 'Selection before failed image paste' ]]
  }
  wait_for "Image-only HTML with a line break left the editor selection intact." copied_html_selection

  printf '%s' '<p>Mixed clipboard text on Ubuntu<img src="blob:tauri://localhost/clipboard-test" alt="Transient"></p>' |
    xclip -selection clipboard -i -t text/html
  xdotool key End Return ctrl+v
  wait_for "Mixed HTML paste kept its text." markdown_has_line 'Mixed clipboard text on Ubuntu' "$doc"
  xdotool key End Return
  xdotool type 'Saved with Ctrl+S on Ubuntu'
  xdotool key ctrl+s
  wait_for "Ctrl+S saved into the same Workspace document." \
    markdown_has_line 'Saved with Ctrl+S on Ubuntu' "$doc"
  xdotool key ctrl+shift+l
  wait_for "Files showed the new document after materialization." \
    control alizarin '^Untitled\.md$' 'push button'
  close_active
  wait_for "The edited document closed normally." app_stopped
  cp "$doc" "$output/image-clipboard-result.md"
  grep -Fx 'First writing on Ubuntu' "$doc"
  grep -Fx 'Clipboard text on Ubuntu' "$doc"
  grep -Fx 'Selection before failed image paste' "$doc"
  if grep -Fq 'blob:' "$doc"; then
    echo "A transient clipboard image was saved to Markdown." >&2
    exit 1
  fi
  if [[ "$webkit" == 2.52.6-0ubuntu0.24.04.2 ]]; then
    test ! -e "$(dirname "$doc")/assets"
  fi
  echo "The saved Markdown preserves both text pastes and contains no transient references."

  launch
  wait_for "The editor relaunched normally." app_window
  xdotool windowactivate --sync "$(app_window)"
  wait_for "After relaunch, the restored Files sidebar listed the saved file." \
    control alizarin '^Untitled\.md$' 'push button'
  click_control alizarin '^Untitled\.md$' 'push button' 1
  wait_for "Opening the file restored the saved editor text." \
    control alizarin 'Saved with Ctrl\+S on Ubuntu' --present
  cmp "$output/image-clipboard-result.md" "$doc"
  scrot -o "$output/workspace-relaunch.png"
  close_active
  wait_for "The relaunched session closed normally." app_stopped
  ;;
drag)
  launch
  wait_for "The editor opened for external drag." app_window
  xdotool windowactivate --sync "$(app_window)" type 'Drag destination'
  doc="$HOME/Alizarin/Untitled.md"
  wait_for "The drag destination was saved." markdown_has_line 'Drag destination' "$doc"

  # Drag a real file from Thunar's first icon into the saved document.
  mkdir "$fixture/drop source"
  cp "$script_dir/../../build/icon.png" "$fixture/drop source/drag sample.png"
  window="$(app_window)"
  xdotool windowsize "$window" 970 730 windowmove "$window" 600 80
  thunar "$fixture/drop source" >> "$output/file-manager.log" 2>&1 &
  wait_for "Thunar opened the external image folder." thunar_window
  manager="$(thunar_window)"
  xdotool windowsize "$manager" 500 630 windowmove "$manager" 20 80 windowactivate --sync "$manager"
  # Thunar defaults to icon view in this fresh profile. The folder contains
  # one item and the fixed window size places its icon at this client position.
  xdotool mousemove --sync --window "$manager" 230 110 mousedown 1 \
    mousemove --sync --window "$manager" 274 110 sleep 0.6 \
    mousemove --sync 800 250 sleep 0.6 mouseup 1
  wait_for "A real external file-manager drop saved an image reference." \
    grep -Eq '!\[.*\]\(.*\.png\)' "$doc"
  xdotool windowactivate --sync "$window" key alt+F4
  wait_for "The external-drop session exited normally." app_stopped
  ;;
print)
  launch
  wait_for "The editor opened for PDF printing." app_window
  window="$(app_window)"
  xdotool windowactivate --sync "$window" type 'Printed from Alizarin on Ubuntu'
  wait_for "The print fixture was saved." markdown_has_line 'Printed from Alizarin on Ubuntu' "$HOME/Alizarin/Untitled.md"
  xdotool key ctrl+p
  print_window() {
    xdotool search --onlyvisible --name '^Print$' 2>/dev/null | tail -n 1
  }
  wait_for "Ctrl+P opened the GTK print dialog." print_window
  dialog="$(print_window)"
  # The synchronous GTK print flow did not expose controls over AT-SPI.
  # On this runner the only printer is Print to File, on the first row.
  xdotool mousemove --sync --window "$dialog" 84 88 click 1
  dimensions="$(xdotool getwindowgeometry --shell "$dialog")"
  width="$(sed -n 's/^WIDTH=//p' <<< "$dimensions")"
  height="$(sed -n 's/^HEIGHT=//p' <<< "$dimensions")"
  xdotool mousemove --sync --window "$dialog" "$((width - 55))" "$((height - 32))" click 1
  pdf_contains_text() {
    local pdf
    while IFS= read -r -d '' pdf; do
      if pdftotext "$pdf" - 2>/dev/null | grep -F 'Printed from Alizarin on Ubuntu' >/dev/null; then
        cp "$pdf" "$output/printed-preview.pdf"
        return 0
      fi
    done < <(find "$fixture" -name '*.pdf' -print0)
    return 1
  }
  wait_for "The GTK PDF contained the editor's rendered text." pdf_contains_text
  xdotool windowactivate --sync "$window" key alt+F4
  wait_for "The normal close released the single-instance bus name." app_stopped
  ;;
ingress)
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

  gio launch "$desktop" "$cold" "$warm" >> "$app_log" 2>&1
  wait_for "Cold GIO desktop launch opened the spaced Unicode .md file." opened "$cold"
  wait_for "The same %F launch opened the .markdown file." opened "$warm"
  instance="$(owner)"
  (cd "$(dirname "$relative")" && /usr/bin/alizarin "$(basename "$relative")" >> "$app_log" 2>&1)
  wait_for "The live instance opened a relative path using the sender cwd." opened "$relative"
  test "$(owner)" = "$instance"
  warm_next="$fixture/warm/另一个 note.md"
  printf '# Another Warm Markdown\n' > "$warm_next"
  gio launch "$desktop" "$warm_next" "$cold" >> "$app_log" 2>&1
  wait_for "Warm GIO desktop launch routed a new file into the existing process." opened "$warm_next"
  test "$(owner)" = "$instance"
  wait_for "The four Markdown windows were visible before closing." app_window_count 4
  for ((i = 0; i < 4; i++)); do
    window="$(app_window)"
    xdotool windowactivate --sync "$window"
    close_active
    wait_for "The requested Markdown window closed." window_closed "$window"
  done
  wait_for "Closing file windows released the live single-instance bus name." app_stopped
  ;;
workspace)
  printf 'XDG_DOCUMENTS_DIR="$HOME/Localized Documents"\n' > "$XDG_CONFIG_HOME/user-dirs.dirs"
  launch
  wait_for "Relaunch with an XDG Documents path displayed the Workspace." app_window
  test -d "$HOME/Localized Documents/Alizarin"
  close_active
  wait_for "The app exited after relaunch." app_stopped

  mkdir "$HOME/Blocked" "$HOME/Chosen"
  chmod 500 "$HOME/Blocked"
  printf 'XDG_DOCUMENTS_DIR="$HOME/Blocked"\n' > "$XDG_CONFIG_HOME/user-dirs.dirs"
  launch
  wait_for "A non-writable XDG Documents directory allowed normal startup." app_window
  test ! -e "$HOME/Blocked/Alizarin"
  xdotool windowactivate --sync "$(app_window)" type 'Fallback after access denied'
  wait_for "Writing used ~/Alizarin when Documents was not writable." \
    markdown_has_line 'Fallback after access denied' "$HOME/Alizarin/Untitled.md"
  close_active
  wait_for "The fallback session exited normally." app_stopped

  store="$XDG_DATA_HOME/com.alizarin.editor/preferences.json"
  printf '{"preferences":{"schemaVersion":1,"preferences":{"workspaceFolder":"%s"}}}\n' "$HOME/Chosen" > "$store"
  printf '# Trash fixture\n' > "$HOME/Chosen/trash fixture.md"
  LANG=zh_CN.UTF-8 launch
  wait_for "The workspace started with an explicit writable path." app_window
  xdotool windowactivate --sync "$(app_window)"
  wait_for "The Chinese system locale localized the accessible sidebar button." \
    control alizarin '^显示或隐藏侧栏$' 'push button|toggle button'
  xdotool type 'User selected Workspace'
  wait_for "The first edit was saved in the explicitly configured directory." \
    markdown_has_line 'User selected Workspace' "$HOME/Chosen/Untitled.md"
  xdotool key ctrl+shift+l
  wait_for "The Files sidebar exposed the fixture row." control alizarin 'trash fixture\.md' 'push button'
  click_control alizarin 'trash fixture\.md' 'push button' 3
  wait_for "The localized File Manager menu item was accessible." control alizarin '^在文件管理器中显示$' 'menu item'
  scrot -o "$output/linux-reveal-menu.png"
  click_control alizarin '^在文件管理器中显示$' 'menu item' 1
  wait_for "Reveal opened the configured directory in Thunar." \
    xdotool search --onlyvisible --name '^Chosen - Thunar$'
  xdotool windowactivate --sync "$(app_window)"
  click_control alizarin 'trash fixture\.md' 'push button' 3
  wait_for "The file was sent to the XDG Trash using the Files menu." \
    click_control alizarin '^移到废纸篓$' 'menu item' 1
  wait_for "The XDG Trash held the original file." test -f "$XDG_DATA_HOME/Trash/files/trash fixture.md"
  test ! -e "$HOME/Chosen/trash fixture.md"
  close_active
  wait_for "The configured Workspace session exited normally." app_stopped
  ;;
file-manager)
  mkdir "$HOME/Markdown files"
  cold="$HOME/Markdown files/Cold File.md"
  warm="$HOME/Markdown files/Warm File.markdown"
  printf '# Cold GUI\n' > "$cold"
  printf '# Warm GUI\n' > "$warm"
  association="$(gio mime text/markdown | sed -n '/Default application/p')"
  thunar "$(dirname "$cold")" >> "$output/thunar-open-with.log" 2>&1 &
  wait_for "The Thunar file manager opened the fixture folder." thunar_window

  open_with_alizarin() {
    local uri
    uri="$(/usr/bin/python3 -c 'from pathlib import Path; import sys; print(Path(sys.argv[1]).as_uri())' "$1")"
    gdbus call --session --dest org.freedesktop.FileManager1 --object-path /org/freedesktop/FileManager1 \
      --method org.freedesktop.FileManager1.ShowItems "['$uri']" ''
    xdotool windowactivate --sync "$(thunar_window)"
    xdotool key Menu
    if ! click_control thunar 'Alizarin' 'menu item' 1; then
      wait_for "Thunar exposed the Open With submenu." click_control thunar '^Open With$' 'menu item' 1
      wait_for "Alizarin was offered as a Markdown handler." click_control thunar 'Alizarin' 'menu item' 1
    fi
  }
  open_with_alizarin "$cold"
  wait_for "Thunar Open With opened the cold file in Alizarin." opened "$cold"
  instance="$(owner)"
  open_with_alizarin "$warm"
  wait_for "Thunar Open With forwarded the warm file into the same process." opened "$warm"
  test "$(owner)" = "$instance"
  test "$association" = "$(gio mime text/markdown | sed -n '/Default application/p')"
  ;;
*)
  echo "Unknown preview check $group" >&2
  exit 2
  ;;
esac
