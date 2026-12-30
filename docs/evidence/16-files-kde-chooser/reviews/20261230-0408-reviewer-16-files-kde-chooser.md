# Integration review — 2026-12-30 · Reviewer · 16-files-kde-chooser

Local self-review; no external review or live activation. The first [full run](../all.txt) exited 1. `core/js/core/ipc-gate.test.cjs:141` exposed that the new channel was registered outside the shared Files gate. Moved registration into `core/system/files/host/files-main.cjs:108`, with an additional manager webContents check. The picker cannot use the settings channel. [Regression checks](../targeted.txt) exited 0.

`linux/atmos-files-standalone/chooser.py:69` now retains comments and unrelated lines rather than reserializing the preferences ([initial failure](../comments-red.txt), exit 1). Only the managed override is restored; subsequent manual changes block replacement. Closing or cancelling is distinct from not being able to start Files.

`systemd-analyze --user verify` and offline `security` exited 0 ([unit checks](../units.txt)). The exposure scores are not a sandbox certification: the GUI needs normal user file access and Chromium JIT. The Python backend runs separately with read-only system protection; the picker is not a privileged service. The real user manager and live KDE fallback dialog were not exercised.
