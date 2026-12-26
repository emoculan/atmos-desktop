# Atmos Files standalone 2.0.26 update evidence

Date: 2026-12-26 (Europe/Istanbul)

## Scope

- Updated `linux/atmos-files-standalone/` so the standalone launcher verifies
  the signed `desktop-latest` release index (`verify-release.cjs` +
  `trusted-keys.json`), checks the AppImage size/SHA-256, extracts and patches
  a staging candidate, runs syntax checks plus behavior tests
  (`verify-candidate.cjs`), and only then atomically switches `current`.
- Added a `flock` lock (`update.lock`) so concurrent update runs skip instead
  of racing, and failure notifications through `notify-send` when `--notify`
  is used. Failed runs keep the active version and clean their staging dir.
- Follow-up hardening: same-version `--force` installs into a unique version
  directory and never moves/deletes the existing directory; `current` is
  switched through a unique temporary symlink plus atomic rename; `VERSION`
  is written through a unique temporary file plus atomic rename; activation
  errors or post-activation inconsistency restore the previous `current` and
  `VERSION` and clean the new directory/temp files; pruning keeps the current
  and previous directories plus any directory referenced by a running Atmos
  Files process; `rollback` takes the same `update.lock` and uses the same
  atomic switch/restore logic.
- Kept the local AppImage (`patch-files-open.py`) and BitLocker
  (`patches/atmos-bitlocker.patch`, regenerated against 2.0.26) patches.
  2.0.26 already ships the terminal menu and default image viewer behavior,
  so `patch-files-app.py` and `patch-files-terminal.py` were removed and
  `install.sh` removes leftover copies on the device.
- Hardened the existing `atmos-files-update.service` with systemd sandboxing
  while keeping the same unit name, `ExecStart` and timer behavior.
- Applied the update on the device and verified 2.0.26, rollback retention
  (2.0.25), AppImage/BitLocker patches, timer/service, isolated launch, and
  that the real user profile and KDE default file manager were not changed.
- Applied the follow-up launcher to `$HOME/.local/bin/atmos-files` without
  changing the installed device version (`2.0.26`, `versions/2.0.26`).
- No git stage/commit/push was performed.

## Files

Source changes:

- `linux/atmos-files-standalone/atmos-files`
- `linux/atmos-files-standalone/install.sh`
- `linux/atmos-files-standalone/verify-release.cjs` (new)
- `linux/atmos-files-standalone/verify-candidate.cjs` (new)
- `linux/atmos-files-standalone/trusted-keys.json` (new; official Atmos key `e1203f33c49abf80`)
- `linux/atmos-files-standalone/patches/atmos-bitlocker.patch` (regenerated for 2.0.26)
- `linux/atmos-files-standalone/patch-files-app.py` (removed)
- `linux/atmos-files-standalone/patch-files-terminal.py` (removed)
- `linux/atmos-files-standalone/templates/atmos-files-update.service.in`
- `linux/tests/atmos-files-standalone.test.cjs`
- `docs/ATMOS_FILES_STANDALONE.md`

Evidence files in this directory:

| File | Contents |
|---|---|
| `tests.txt` | `node --test linux/tests/atmos-files-standalone.test.cjs` (12/12 pass) |
| `real-bitlocker-patch.txt` | Focused run of the test that applies the real `patches/atmos-bitlocker.patch` to the upstream 2.0.26 tree and checks BitLocker behavior |
| `release-and-candidate.txt` | Signed index verification output, real AppImage SHA-256/size, candidate gate on installed 2.0.26 |
| `isolated-e2e-update.txt` | Full 2.0.25 → 2.0.26 update in an isolated temporary HOME against the local copy of the signed release |
| `device-update.txt` | Real device `atmos-files update --notify` output, hardened service run, timer/service state |
| `device-state.txt` | Device status, versions, package metadata, patches, KDE default MIME, profile diff, launcher match, running-process summary |
| `backup.txt` | Pre-update backup path and file list |
| `isolated-launch.txt` | Isolated headless launch of 2.0.26 through the launcher; no window on the real display and no real profile writes |

## Results

- Release index verified with official Ed25519 key `e1203f33c49abf80`:
  version `2.0.26`, `Atmos-2.0.26.AppImage`,
  `sha256 d327196e4f491e71833e452fd7e13d79b585c7493a7606f6b00adba00bde9d16`,
  size `129468554`.
- Device update succeeded:
  `Güncellendi: Atmos Files 2.0.26 (imza, SHA-256 ve aday testleri doğrulandı)`.
  `VERSION` is `2.0.26`, `current -> versions/2.0.26`, `versions/2.0.25`
  remains for rollback. The follow-up launcher was installed afterwards and
  the device version stayed `2.0.26`.
- Hardened `atmos-files-update.service` ran successfully while up to date
  (`Result=success`, `ExecMainStatus=0`); timer is `active`/`enabled`.
- KDE default file manager remains `atmos-files.desktop`; real
  `files-prefs.json` and `window-state.json` are identical to the pre-update
  backup.
- Tests cover signature/SHA-256/behavior failures, update locking, rollback
  locking, same-version `--force` unique directories and running-version
  retention, activation-failure restoration, isolated real-package update,
  and the real BitLocker patch against the upstream 2.0.26 source tree.
- Isolated launch stayed alive for the 6-second timeout (exit 124), created
  only its isolated profile and left the real profile untouched.

## Backup and rollback

Pre-update backup:
`$HOME/.local/share/atmos-files/backups/pre-2.0.26-20261226-213026/`
(launcher, standalone helpers/patches, prefs/window-state, old systemd units,
`VERSION`, `state.txt`).

Rollback command (if needed):

```sh
atmos-files rollback
```

This switches `current` and `VERSION` back to `versions/2.0.25`; the 2.0.25
version tree was kept intact during the update.
