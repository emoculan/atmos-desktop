# Standalone Atmos Files

The `linux/atmos-files-standalone/` directory runs **Atmos Files** on its own,
without the Atmos session or compositor: the Files window on KDE Plasma
(or another desktop), plus an optional file chooser on KDE. It is a fork helper, separate
from the upstream Atmos desktop package.

Use the [signed fork channel](ATMOS_FILES_RELEASE.md) for builds from `atmos-files`. The upstream channel described below remains available for installations without the fork marker.

## What it installs

| Installed path | Source | What it does |
|---|---|---|
| `~/.local/bin/atmos-files` | `atmos-files` | Launcher, updater, rollback, status and uninstall commands |
| `~/.local/share/atmos-files/files-standalone.js` | `files-standalone.js` | Electron main entry: one window, own profile, window state, CLI targets |
| `~/.local/share/atmos-files/filemanager1-dbus.py` | `filemanager1-dbus.py` | `org.freedesktop.FileManager1` service for `ShowFolders`, `ShowItems` and `ShowItemProperties` |
| `~/.local/share/atmos-files/atmos-files-icon.png` | `atmos-files-icon.png` | AppImage and window icon |
| `~/.local/share/atmos-files/patch-files-open.py`, `patches/` | same names | Local patches applied to each extracted release |
| `~/.local/share/atmos-files/verify-release.cjs`, `verify-candidate.cjs`, `trusted-keys.json` | same names | Signed-index verification and candidate behavior test gate |
| `~/.local/share/applications/atmos-files.desktop` | `templates/atmos-files.desktop.in` | Application entry registering `inode/directory` |
| `~/.local/share/dbus-1/services/org.freedesktop.FileManager1.service` | `templates/org.freedesktop.FileManager1.service.in` | D-Bus activation for the file manager service |
| `~/.local/share/icons/hicolor/scalable/apps/atmos-files.svg` | `atmos-files.svg` | Launcher icon |
| `~/.config/systemd/user/atmos-files-update.{service,timer}` | `templates/atmos-files-update.service.in`, `templates/atmos-files-update.timer` | Checks GitHub Releases twice a day and updates the extracted version |

## Install

```sh
linux/atmos-files-standalone/install.sh
systemctl --user daemon-reload
systemctl --user enable --now atmos-files-update.timer
update-desktop-database ~/.local/share/applications
kbuildsycoca6 --noincremental
xdg-mime default atmos-files.desktop inode/directory
atmos-files update --force
```

The installer only copies files. Selecting Atmos Files as the default file
manager, reloading the desktop database and fetching the first release are
left as explicit steps so an existing file manager keeps working until then.
The update service runs with systemd sandboxing and can write only to
`~/.local/share/atmos-files` (plus its private temporary directory); the timer
definition is unchanged.

## Optional system file chooser (KDE)

This is separate from opening folders with `inode/directory`. Requires the fork
runner with picker support, `python-gobject`, `xdg-desktop-portal-kde`, and an
XDG desktop portal that searches the user's data directory (tested on 1.22.2).
For an existing installation, run the **matching fork checkout's**
`linux/atmos-files-standalone/install.sh --fork` once to install the helper,
D-Bus activation file and two user units, then reload user units as above.
The signed application updater does not replace those installer files. Installing
alone does not opt in. An older installed runner cannot enable this preference.

In the main Files window click the system drive (`/`), then **Use as system
file chooser** in the preview panel (Turkish: **Sistem dosya seçicisi olarak
kullan**). Or use the launcher:

```sh
atmos-files chooser status
atmos-files chooser on
atmos-files chooser off
```

Sign out and back in after switching. No running portal is restarted. The
preference selects `atmosfiles` only for `org.freedesktop.impl.portal.FileChooser`
in the user's `xdg-desktop-portal/kde-portals.conf`. It preserves other preferred
backends, including secrets, notifications and screen sharing. `off` (also run
before uninstall) restores the original bytes or removes the override if none
existed. Manual edits to the managed file block replacement: compare it with
`$XDG_CONFIG_HOME/atmos-files/chooser.json` (default `~/.config/atmos-files/`)
before reconciling; the `routed` value is the expected managed content.

Only portal clients are affected. File open, multiple files, a folder and save
requests go to a separate Files picker window. The user bus activates the helper;
it starts Files if necessary on a private `$XDG_RUNTIME_DIR/atmos-files/picker.sock`.
If Files cannot start, is rolled back to an incompatible release, or cannot
handle the request (for example, extra choice widgets), the helper forwards it
to KDE. Cancelling is final. Native dialogs that bypass the portal do not change.

For an isolated end-to-end test with a trusted **unpacked** fork runtime, use
`python3 -I linux/tests/atmos-files-chooser-smoke.py ~/.local/share/atmos-files/current`.
It copies the runtime, substitutes this checkout's code, and runs with a
temporary profile, virtual KWin, private session bus and real XDG desktop portal.
It exercises direct D-Bus activation, not the logged-in user's systemd manager.

## Commands

```sh
atmos-files [path|file://URI ...] [--select <file>]   # open a folder/file, or add to the running window
atmos-files update [--notify] [--force]
atmos-files rollback
atmos-files status
atmos-files uninstall
```

- `--select` asks the running window to show the file's folder and select it
  (used by `ShowItems` and `ShowItemProperties`).
- `update` holds `flock` on `~/.local/share/atmos-files/update.lock` for the
  whole run; a second concurrent run logs that another update is in progress
  and exits without touching the installation. It reads
  `<release-base>/index.json`, verifies its Ed25519 signature against
  `trusted-keys.json` (`verify-release.cjs`), downloads the listed Linux x64
  AppImage, checks its size and SHA-256, extracts it with
  `--appimage-extract`, applies the local patches, rewrites `package.json` to
  start `core/files-standalone.js`, and runs syntax checks plus
  `verify-candidate.cjs` (AppImage and BitLocker behavior) on the staged
  candidate. The candidate is installed into a uniquely named directory
  (`versions/<version>.<unique>` when that version directory already exists);
  `current` is replaced with a uniquely named temporary symlink plus atomic
  rename, and `VERSION` is replaced with a unique temporary file plus atomic
  rename. If any activation step or post-activation consistency check fails,
  the previous `current`/`VERSION` are restored and the new directory and
  temporary files are cleaned up. The previous version stays available for
  `rollback`; a forced reinstall of the same version keeps the previous
  same-version directory and never moves or deletes a directory in use by a
  running Atmos Files process.
- `update --notify` announces a version change after successful activation.
  On the [fork channel](ATMOS_FILES_RELEASE.md), the updater checks the latest
  published package against `fork-keys.json`. Each new signed version qualifies
  even when the Files code is unchanged. Checking or reinstalling the current
  version with `--force` produces no success notification. The fork watcher
  skips Git and PR tracking. Only the updater sends the desktop notification,
  at normal urgency with a five-second timeout.
- `rollback` takes the same `update.lock` `flock` as `update` (failing without
  changing anything while an update holds it) and switches `current`/`VERSION`
  with the same atomic rename and restore-on-failure logic.
- Any failure leaves the active version unchanged, cleans the staging
  directory and writes the reason to `update.log`. Only upstream-channel
  failures send a desktop notification when `--notify` was given.
- `uninstall` removes the installed files and stops the update timer;
  preferences in `~/.config/atmos-files` are kept.

`RELEASE_BASE` in `atmos-files` points to the upstream `desktop-latest`
release. The launcher clears `APPDIR`, `APPIMAGE`, `ARGV0` and `OWD` before
starting the extracted Electron binary so an AppImage environment cannot leak
into the standalone process. It is also passed `--ozone-platform-hint=auto`.

## Local patches

`atmos-files update` applies these patches to every downloaded release:

| Patch | Change |
|---|---|
| `patch-files-open.py` | AppImage files open with their registered installer instead of being refused as programs |
| `patches/atmos-bitlocker.patch` | Locked BitLocker volumes are offered in the sidebar and unlocked before mounting |

Atmos Files 2.0.26 already ships the terminal menu and honors the desktop
default image viewer for image files, so the old `patch-files-app.py` and
`patch-files-terminal.py` scripts are no longer needed; `install.sh` removes
leftover copies from earlier installs.

A local patch that no longer applies makes the update fail before switching
`current`, so a half-patched release is never activated. These patches mirror
the `pr/*` branches in this fork; remove the corresponding script when its
change is part of the released AppImage.

## Profile and state

- Chromium/Electron profile: `~/.config/atmos-files` (preferences, window
  state, caches). On first start `files-prefs.json` turns on the right-hand
  preview panel.
- Extracted releases: `~/.local/share/atmos-files/versions/<version>` (or a
  unique `versions/<version>.<suffix>` directory after a forced reinstall of
  the same version) with `current` symlinked to the active one. Pruning keeps
  the active and previous directories plus any directory referenced by a
  running Atmos Files process.
- Logs: `~/.local/share/atmos-files/update.log` and `app.log`.

## Tests

`linux/tests/atmos-files-standalone.test.cjs` (run by `npm run test:linux`)
checks the launcher, verifier and D-Bus script syntax, renders the installer
into a temporary home, verifies every installed file and the substituted
paths, and confirms that `atmos-files --fg` clears AppImage variables before
starting a version. It also signs test release indexes, covers index
signature/SHA-256/behavior-gate failures and notifications, verifies the
concurrency lock skips a second update, and checks atomic switching, rollback,
same-version `--force` unique directories and running-version retention,
activation-failure restoration (current/VERSION/temp cleanup), rollback
locking and restore-on-failure. It also applies the real
`patches/atmos-bitlocker.patch` to the upstream 2.0.26 source tree and runs
BitLocker behavior checks when that tree is available (set
`ATMOS_FILES_REAL_APP` to its `resources/app` path, defaulting to the
downloaded candidate under `/tmp/opencode`; otherwise that test is skipped).

`atmos-files update` verifies the upstream `desktop-latest` index with the
Atmos release key in `trusted-keys.json` (`id e1203f33c49abf80`, mirrored
from `core/trusted-keys.json`). Update tests and real-device evidence are kept
under `docs/evidence/atmos-files-update/`.
