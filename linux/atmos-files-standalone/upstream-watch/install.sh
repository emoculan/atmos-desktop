#!/usr/bin/env bash
# Install the Atmos upstream watcher under $HOME without changing any checkout.
# Usage:
#   install.sh              install the script and systemd user units
#   install.sh --uninstall  stop/disable the timer and remove installed files (keeps state/log/cache)
#   install.sh --purge      same as --uninstall, and remove state/log/cache
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
BIN_DIR="$HOME/.local/bin"
BIN="$BIN_DIR/atmos-upstream-watch"
LIB_DIR="$HOME/.local/lib/atmos-upstream-watch"
DATA_DIR="$DATA_HOME/atmos-upstream-watch"
SYSTEMD_DIR="$CONFIG_HOME/systemd/user"
SERVICE="$SYSTEMD_DIR/atmos-upstream-watch.service"
TIMER="$SYSTEMD_DIR/atmos-upstream-watch.timer"

render() {
  sed -e "s|@BIN@|$BIN|g" -e "s|@DATA_DIR@|$DATA_DIR|g" "$1"
}

usage() {
  cat <<'EOF'
Kullanım:
  install.sh              Atmos upstream izleyiciyi ~/.local ve ~/.config/systemd/user altına kurar
  install.sh --uninstall  Timer'ı durdurur, kurulu dosyaları kaldırır; veri/log/önbelleği korur
  install.sh --purge      --uninstall ile birlikte veri/log/önbelleği de kaldırır
  install.sh --help       Bu yardımı yazdırır

Kurulumdan sonra:
  systemctl --user daemon-reload
  systemctl --user enable --now atmos-upstream-watch.timer
  atmos-upstream-watch run
EOF
}

case "${1:-install}" in
  --help|-h)
    usage
    ;;
  install)
    install -d "$BIN_DIR" "$SYSTEMD_DIR"
    install -d -m 0700 "$DATA_DIR"
    install -d "$LIB_DIR"
    install -m 0644 "$ROOT/../verify-release.cjs" "$ROOT/../trusted-keys.json" "$LIB_DIR/"
    install -m 0755 "$ROOT/atmos-upstream-watch" "$BIN"
    render "$ROOT/templates/atmos-upstream-watch.service.in" > "$SERVICE"
    chmod 0644 "$SERVICE"
    install -m 0644 "$ROOT/templates/atmos-upstream-watch.timer" "$TIMER"
    printf 'Atmos upstream izleyici kuruldu:\n'
    printf '  %s\n' "$BIN"
    printf '  %s\n' "$SERVICE"
    printf '  %s\n' "$TIMER"
    printf 'Veri dizini: %s\n' "$DATA_DIR"
    printf 'Etkinleştirmek için:\n'
    printf '  systemctl --user daemon-reload\n'
    printf '  systemctl --user enable --now atmos-upstream-watch.timer\n'
    printf '  atmos-upstream-watch run   # ilk baseline; güncelleme servisini tetiklemez\n'
    ;;
  --uninstall|--purge)
    systemctl --user disable --now atmos-upstream-watch.timer >/dev/null 2>&1 || true
    systemctl --user stop atmos-upstream-watch.service >/dev/null 2>&1 || true
    rm -f "$TIMER" "$SERVICE" "$BIN"
    rm -f "$LIB_DIR/verify-release.cjs" "$LIB_DIR/trusted-keys.json"
    rmdir "$LIB_DIR" 2>/dev/null || true
    systemctl --user daemon-reload >/dev/null 2>&1 || true
    if [[ "$1" == "--purge" ]]; then
      rm -rf "$DATA_DIR"
      printf 'Atmos upstream izleyici ve verisi kaldırıldı.\n'
    else
      printf 'Atmos upstream izleyici kaldırıldı; veri/log/önbellek korundu: %s\n' "$DATA_DIR"
    fi
    ;;
  *)
    printf 'Bilinmeyen seçenek: %s\n' "$1" >&2
    usage >&2
    exit 2
    ;;
esac
