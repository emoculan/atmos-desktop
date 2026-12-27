# Reorder Places bookmarks by dragging

2026-12-27 · Tester · 09-files-places-drag · Verified on the localized standalone fork at `bec7738`.

In `core/system/files`, `places-drag.js` handles a bookmark press independently of file drops. The renderer in `files-app.js` sends one relative move through `core/preload.js` and `host/files-main.cjs`. The host serializes changes. `host/files-places.cjs` reorders the original GTK bookmark lines without rewriting unrelated slots. The regression tests cover the pointer threshold, cancellation, duplicate and missing targets, unusual path bytes, simultaneous edits and symlinked bookmark files.

The fork uses its localized renderer. The existing recursive label fallback for previews is addressed separately by the folder size change. Drag errors use the model fallback directly.

## Checks

| Command | Exit | Result |
| --- | --- | --- |
| `node --test --test-timeout=35000 "core/**/*.test.cjs"` | 0 | [Core tests](../core.txt), 1358 passed and 3 skipped |
| `python3 docs/evidence/09-files-places-drag/replay.py` | 0 | [Electron](../electron.txt), Both drag directions, Escape, click and the context menu passed |

Node 26.15.0 ran with local dependencies supplied via `NODE_PATH` including node-pty, the ad blocker and the cached Electron 45.8.1 package for the web preload path check. The three optional skips concern Atmos Browser, the real program thumbnail sandbox and xterm.js.

The optional [runner](../replay.py) uses an isolated copy of the standalone 2.0.26 runtime, a private D-Bus session, temporary HOME and XDG directories, and this checkout’s Files code and preload. Set `ATMOS_FILES_RUNTIME` to the unpacked standalone root if needed. Run from the checkout root. The [driver](../driver.cjs) sends real Electron input events. Screenshots exclude drive details. This tests the Files window independently of a full compositor login.

[During the drag](../drag.png) the insertion line falls below Empty. [After release](../reordered.png) the order is Green, Empty, Blue. The test then moves Blue up, cancels another drag with Escape, moves Green both ways through the context menu and navigates with a normal click. GTK and the sidebar must agree at each step.

Revert the feature commit as a unit to restore the previous behavior. All sample files and bookmarks belong to the temporary profile.
