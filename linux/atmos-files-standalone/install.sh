#!/usr/bin/env bash
# Install the standalone Atmos Files launcher, runner and desktop integration
# under $HOME. It only copies files; see README.md for the commands that
# select Atmos Files as the file manager and enable the update timer.
set -euo pipefail

if [[ $# -gt 1 || ( $# -eq 1 && $1 != --fork ) ]]; then
  echo 'Usage: install.sh [--fork]' >&2
  exit 2
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
BIN_DIR="$HOME/.local/bin"
BIN="$BIN_DIR/atmos-files"
DATA_DIR="$DATA_HOME/atmos-files"
APP_DIR="$DATA_HOME/applications"
DBUS_DIR="$DATA_HOME/dbus-1/services"
ICON_DIR="$DATA_HOME/icons/hicolor/scalable/apps"
ICON="$ICON_DIR/atmos-files.svg"
SYSTEMD_DIR="$CONFIG_HOME/systemd/user"

render() {
  sed -e "s|@BIN@|$BIN|g" -e "s|@DATA_DIR@|$DATA_DIR|g" -e "s|@ICON@|$ICON|g" "$1"
}

install -d "$BIN_DIR" "$DATA_DIR/patches" "$APP_DIR" "$DBUS_DIR" "$ICON_DIR" "$SYSTEMD_DIR"
install -m 0755 "$ROOT/atmos-files" "$BIN"
install -m 0644 "$ROOT/files-standalone.js" "$DATA_DIR/files-standalone.js"
install -m 0755 "$ROOT/filemanager1-dbus.py" "$DATA_DIR/filemanager1-dbus.py"
install -m 0644 "$ROOT/chooser.py" "$ROOT/../portal/atmos-portal" "$DATA_DIR/"
render "$ROOT/templates/org.freedesktop.impl.portal.desktop.atmosfiles.service.in" > "$DBUS_DIR/org.freedesktop.impl.portal.desktop.atmosfiles.service"
for unit in atmos-files-portal.service atmos-files-picker.service; do
  render "$ROOT/templates/$unit.in" > "$SYSTEMD_DIR/$unit"
done
install -m 0644 "$ROOT/atmos-files-icon.png" "$DATA_DIR/atmos-files-icon.png"
install -m 0755 "$ROOT/patch-files-open.py" "$DATA_DIR/"
install -m 0644 "$ROOT/verify-release.cjs" "$ROOT/verify-candidate.cjs" "$ROOT/trusted-keys.json" "$DATA_DIR/"
if [[ ${1:-} == --fork || -f "$DATA_DIR/fork-channel" ]]; then
  install -m 0644 "$ROOT/fork-keys.json" "$DATA_DIR/"
  touch "$DATA_DIR/fork-channel"
fi
install -m 0644 "$ROOT/patches/atmos-bitlocker.patch" "$DATA_DIR/patches/atmos-bitlocker.patch"
# 2.0.26 ships the terminal menu and respects the desktop default image viewer;
# remove the old local patch scripts if an earlier install left them behind.
rm -f "$DATA_DIR/patch-files-app.py" "$DATA_DIR/patch-files-terminal.py"
install -m 0644 "$ROOT/atmos-files.svg" "$ICON"

render "$ROOT/templates/atmos-files.desktop.in" > "$APP_DIR/atmos-files.desktop"
render "$ROOT/templates/org.freedesktop.FileManager1.service.in" > "$DBUS_DIR/org.freedesktop.FileManager1.service"
render "$ROOT/templates/atmos-files-update.service.in" > "$SYSTEMD_DIR/atmos-files-update.service"
install -m 0644 "$ROOT/templates/atmos-files-update.timer" "$SYSTEMD_DIR/atmos-files-update.timer"

printf 'Atmos Files files installed under %s and %s.\n' "$HOME" "$DATA_DIR"
printf 'Next:\n'
printf '  systemctl --user daemon-reload\n'
printf '  systemctl --user enable --now atmos-files-update.timer\n'
printf '  update-desktop-database %s 2>/dev/null || true\n' "$APP_DIR"
printf '  kbuildsycoca6 --noincremental 2>/dev/null || true\n'
printf '  xdg-mime default atmos-files.desktop inode/directory\n'
printf '  %s update --force\n' "$BIN"
