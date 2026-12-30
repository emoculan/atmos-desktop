# Standalone chooser delivery — 2026-12-30 · Tester · 16-files-kde-chooser

Feature branch `work/files-kde-chooser` was advanced to `origin/atmos-files` at `3ed513e` before applying the change. This includes the Places integration and the signed-release notification policy. The original development logs describe the earlier base and isolated testing only. This record supersedes them for delivery.

| Gate | Exit | Result |
| --- | --- | --- |
| `LC_ALL=C.UTF-8 npm run test:all` | 0 | [All six suites](../delivery-all.txt); 1,570 Node tests passed, none failed, three unrelated fixture skips |
| `python3 -I linux/tests/atmos-files-chooser-smoke.py ~/.local/share/atmos-files/current` | 0 | [Virtual Wayland and private D-Bus](../delivery-wayland.txt): open, filtered multiple selection, folder, save, cancellation, settings, cold activation via the real portal |
| `node linux/atmos-files-standalone/verify-candidate.cjs <local-copy> 2.0.28+files.1`, `atmos-files chooser status`, `systemctl --user show`, isolated portal config probe | 0 | [Installation checks](../delivery-install.txt); checkout files match, signed base retained, opt-in on, new services loaded, fresh portal resolves FileChooser to Atmos |

The local candidate is a separate copy of the installed runtime plus the six application files from this checkout, not a new signed release. The launcher and standalone entry were backed up before switching. No release, timer change or forced logout. User-bus activation exposed OpenFile, SaveFile and SaveFiles, and on-demand startup created the private picker socket. The existing desktop portal still used KDE for a test request, promptly cancelled without selecting a file. Its active sessions were not terminated; routing changes on the next login. A fresh portal reading the installed configuration selected Atmos. Disable the override with `atmos-files chooser off` before rolling back the local application copy.
