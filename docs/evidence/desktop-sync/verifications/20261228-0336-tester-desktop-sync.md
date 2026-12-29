# Desktop integration for Atmos Files

2026-12-28 · Tester · desktop-sync · `bec7738` plus `bc5c971` · Verified locally

## Scope and review

Bring 67 incoming commits into the fork while keeping the mirror unchanged. Retain the standalone installer, drive unlocking, Turkish UI and default image application. The folder-size PR is tested separately.

- In `core/system/files/files-app.js`, keep the combined path and search bar, terminal request, drive switches and the conversion callback with format and size. External image defaults open each selected image. Videos and images without an external default share a single viewer.
- In `cleanup.js`, `preview.js`, `viewer.js` and `files-panel.js` under the same folder, retain translations alongside drive settings, conversion controls, media updates and direct panel mounting. Localized errors and type labels use the model fallback. The standalone launcher preserves the user locale for child apps.
- In `core/system/files/host/files-open.test.cjs` retain both installer and MIME tests. `linux/README.md` lists the new portal, notification bridge and standalone integration. Review identified an AppImage compatibility patch that rejected the existing fork. It now recognises the existing MIME checks and still rejects an unknown opener.

## Verification

All final commands exited 0. The logs omit machine-specific diagnostics. This review covers a local candidate, with no release or change to the installed profile.

| Command | Result |
| --- | --- |
| `npm run test:all` | [Six suites passed](../all.txt). Core 1,247 passed, 3 skipped. Linux 159 passed. |
| `node --test core/system/files/host/files-history.test.cjs` | [7 passed](../history.txt), including the Git history test skipped in the isolated copy. Browser and sandbox thumbnail dependencies were unavailable. |
| `node --test linux/tests/atmos-files-compat.test.cjs core/system/files/files-{i18n,convert,model}.test.cjs core/system/files/host/files-{open,terminal,removable}.test.cjs` | [69 passed](../focus.txt). The patch test [failed before the fix](../before.txt), exit 1. |
| Apply both standalone patches to an archive of `bc5c971`, prepare the standalone entry point and run `verify-candidate.cjs` | [Passed](../upstream-patches.txt) for 2.0.26. BitLocker and AppImage checks use simulated handlers and devices. |
| `python3 docs/evidence/desktop-sync/smoke.py "$TEMP/new-candidate"` | [Passed](../electron.txt) in headless Electron. [Turkish conversion preview](../conversion.png). Terminal and external app requests were intercepted. Indexing stayed off. |

The first checkout run lacked node-pty and app-builder-lib, and NO_COLOR disabled the installer test's alternate screen. The full run used a disposable source copy with `npm ci --offline --ignore-scripts`, the installed matching node-pty 1.1.0 binary, NO_COLOR unset, and ATMOS_FILES_REAL_APP pointing to the upstream source archive. The [package builder](../smoke.py) requires an unpacked 2.0.26 standalone runtime (ATMOS_FILES_RUNTIME or the local current installation) and an unused output directory. It replaces Core from this checkout. The [driver](../smoke.cjs) uses synthetic files in a temporary home. Desktop portals were unavailable in this headless session.
