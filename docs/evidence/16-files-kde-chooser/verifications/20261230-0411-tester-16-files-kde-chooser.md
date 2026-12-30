# KDE chooser verification — 2026-12-30 · Tester · 16-files-kde-chooser

Local checkout `work/files-kde-chooser`, base `eade2f3`; KWin virtual Wayland output, temporary profile, private session bus, XDG desktop portal 1.22.2. No changes to installed Files, live portal preferences or user services. No signing or publishing.

| Check | Exit | Evidence |
| --- | --- | --- |
| `node --test linux/tests/atmos-files-chooser.test.cjs` before implementation | 1 | [Expected failures](../red.txt) |
| `python3 -I linux/tests/atmos-files-chooser-smoke.py ~/.local/share/atmos-files/current` during development | 1 | [No picker](../runner-red.txt), [missing switch](../switch-red.txt) |
| `npm run test:all` before IPC correction, dependencies and locale setup | 1 | [Initial suite](../all.txt) |
| `npm ci --offline --ignore-scripts --no-audit --no-fund`, `node-gyp rebuild --directory=node_modules/node-pty --nodedir=/usr` | 0 | [Local native build](../node-pty.txt) |
| `node --test linux/tests/atmos-files-chooser.test.cjs core/js/core/ipc-gate.test.cjs` | 0 | [9 passed](../targeted.txt) |
| `systemd-analyze --user verify` and `security --offline=yes` on temporary install | 0 | [Service ratings](../units.txt) |
| `LC_ALL=C.UTF-8 npm run test:all` and isolated picker, before save-label fix | 0 | [Suite](../all-final.txt), [smoke](../smoke.txt) |
| Visibility assertion in `linux/tests/atmos-files-chooser-smoke.py` | 1 | [Open showed Save's name field](../name-red.txt) |
| `python3 -I linux/tests/atmos-files-chooser-smoke.py ~/.local/share/atmos-files/current docs/evidence/16-files-kde-chooser/attach.png` | 0 | [Final Wayland run](../wayland.txt), [full-size fixture](../attach.png) |
| `LC_ALL=C.UTF-8 npm run test:all` after `core/system/files/files.css:260` fix | 0 | [All six suites](../verified.txt) |

The five Node suites passed 1,567 tests with no failures. Three independent fixtures were unavailable (Atmos Browser, sandbox thumbnail tools, original BitLocker 2.0.26 tree); the compositor suite passed separately. English text assertions require the C locale. Direct activation tested through the real desktop portal and isolated D-Bus; fallback uses a stand-in KDE backend. No claim of live systemd activation or of changing non-portal applications. The multi-select screenshot hides host drive details. The versioned test launcher uses a fresh temporary HOME and a trusted local unpacked runtime, replacing its source only in the temporary copy.
