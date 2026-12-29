# Folder sizes and selection totals

2026-12-27 · Tester · 08-files-folder-sizes · Verified on the localized standalone fork at `bec7738`.

In `core/system/files`, `view.js`, `preview.js` and `files-app.js` share `model.js` size labels. The queue in `folder-sizes.js` limits concurrent reads through `host/files-host.cjs`. The host skips symlink traversal and marks unreadable or capped results. A partial measurement gives a lower bound. An index-only estimate is marked approximate. Empty folders count as zero.

The measurement budget is 20,000 entries or 2 seconds per traversal, checked between disk operations. An outstanding filesystem call can take longer. One active walk leaves capacity for listing. Re-selecting after 15 seconds renews a cached result. A size re-sort keeps the visible range covered. The tests include unreadable entries, oversized directories, a slow walk, selection changes and a scrolled list. This fork also localizes measurement states via `i18n.js` and uses the model for type and error fallbacks in the renderer to avoid recursive preview calls.

## Checks

| Command | Exit | Result |
| --- | --- | --- |
| `node --test --test-timeout=35000 "core/**/*.test.cjs"` | 0 | [Core tests](../core.txt), 1362 passed and 3 skipped |
| `python3 docs/evidence/08-files-folder-sizes/replay.py` | 0 | [Electron](../electron.txt), Folder rows, single selections, 0 B and mixed selections agree |

Node 26.15.0 ran with local dependencies supplied via `NODE_PATH` including node-pty, the ad blocker and the cached Electron 45.8.1 package for the web preload path check. The three optional skips concern Atmos Browser, the real program thumbnail sandbox and xterm.js.

The optional [runner](../replay.py) uses an isolated copy of the standalone 2.0.26 runtime, a private D-Bus session, temporary HOME and XDG directories, and this checkout’s Files code and preload. Set `ATMOS_FILES_RUNTIME` to the unpacked standalone root if needed. Run from the checkout root. The [driver](../driver.cjs) sends real Electron input events. Screenshots exclude drive details. This tests the Files window independently of a full compositor login.

The [baseline](../before.txt) and [original view](../before.png) show only 99 B. The [updated view](../mixed.png) shows 456 B for folders of 123 B, 234 B and 0 B plus one 99 B file. The test checks each row and verifies the preview and status line after selection changes. Run the same command with the additional argument `large` to select [10 folders and 5 files including a sparse 13 GB file](../large.png), `batch` for the [size-sorted 100-item case](../batch.png), or `refresh` for a nested file edit followed by re-selection after 15 seconds. The 100-item case covers scrolling to mid-list and a selection larger than one measurement batch. The three additional checks are included in the Electron log.

Revert the feature commit as a unit to restore the previous behavior. All sample files and bookmarks belong to the temporary profile.
