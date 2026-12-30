# Standalone integration — 2026-12-30 · Implementer · 16-files-kde-chooser

Implemented locally on `work/files-kde-chooser`; no release or live installation. [Targeted tests](../targeted.txt) exited 0 (`node --test linux/tests/atmos-files-chooser.test.cjs core/js/core/ipc-gate.test.cjs`).

- `linux/atmos-files-standalone/files-standalone.js:104,358,430` separates picker and manager lifetime, sender-specific controls and window state. `--portal-picker` acquires the standalone socket without opening the manager.
- `linux/portal/atmos-portal` accepts a connector, bus name and fallback while retaining desktop defaults. `linux/atmos-files-standalone/chooser.py:93,132` owns routing and startup. `install.sh`, the three service templates and the `atmos-files` launcher provide activation and rollback.
- `core/system/files/files-app.js:2418`, `i18n.js`, `core/preload.js:495` and `core/system/files/host/files-main.cjs:108` expose the optional switch without KDE dependencies in the shared Files code.

The [installation and rollback guide](../../../ATMOS_FILES_STANDALONE.md#optional-system-file-chooser-kde) distinguishes installer assets from the signed application payload.
