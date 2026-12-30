# KDE file chooser — 2026-12-30 · Planner · 16-files-kde-chooser

Scope: standalone `atmos-files` at `eade2f3`. No live preferences, installation, publication or session restart. Preserve the main desktop's chooser and GTK fallback.

- Reuse `core/system/files/host/files-main.cjs` and `linux/portal/atmos-portal` for selection validation, filtering, request lifetime and URI results. Separate the standalone socket and D-Bus name.
- Wire `linux/atmos-files-standalone/files-standalone.js` for cold and running processes, one separate picker window, and main-window-only settings.
- Keep KDE policy in `linux/atmos-files-standalone/`. Opt in for FileChooser only and restore prior user configuration on opt-out. Never convert cancellation to a second dialog.
- Exercise `node --test linux/tests/atmos-files-chooser.test.cjs` (initial exit 1, [red](../red.txt)), isolated Electron/KWin (initial exit 1, [missing picker](../runner-red.txt), [missing switch](../switch-red.txt)), IPC gate and full repository suites.

Rollback: disable the chooser before removing the helper; installation is not part of this task.
