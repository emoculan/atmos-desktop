# Folder measurement performance

2026-12-27 · Tester · 08-files-folder-sizes · Verified on the localized standalone fork from `aa62358`.

In `core/system/files`, `files-app.js` prioritizes the focused selection, the rest of the selection and visible rows. `folder-sizes.js` cancels obsolete requests and `model.js` marks a previous complete measurement with ≈ during refresh. `host/files-main.cjs` and `core/preload.js` scope request control to the calling window. `host/files-host.cjs` and `host/files-folder-info.cjs` share one background lane across windows. No new service, persistent index or desktop-specific dependency is needed.

The goal was to show small folders sooner and avoid re-reading the same tree while keeping selection totals correct and leaving capacity for foreground work. Reverting this performance commit restores the previous 08 measurement behavior.

## Results

All times are medians in milliseconds. The [Electron runner](../performance/measure-ui.py) and [driver](../performance/measure-ui.cjs) used seven alternating pairs of isolated standalone windows with a temporary home. Each visit opens a bookmark with a large first folder containing 4,609 files, a 234 B folder, an empty folder and a plain file. Timing starts when the plain file's size is present and ends when the size cells update. Startup and initial listing are excluded.

| Headless Electron, 7 pairs | Before | After |
| --- | ---: | ---: |
| Small folder visible | 149.2 | 32.0 |
| All three folders visible | 149.2 | 115.9 |
| Return to the same view, all visible | 149.3 | 32.6 |

The [frame samples](../performance/timing.txt) contain 0 gaps of 50 ms or longer. The longest interval was 17.0 ms. The test used temporary storage, headless Chromium and no GPU. Actual compositor and device latency can differ.

The [Node benchmark](../performance/compare.cjs) used the renderer queue and Files host from the two standalone snapshots in one process per sample. It timed a fresh application cache, a new window revisiting the list, then opening 16 previously measured subtrees. Each version ran 11 times with alternating order. A large first project contains 48 folders of 96 files. Twelve siblings each contain four files. Every visit checks complete results and expected byte totals. A small row is promoted after the first queue turn. No rendering or IPC is included here.

| Queue and host, 11 pairs | Before | After |
| --- | ---: | ---: |
| Selected small folder, first visit | 54.04 | 2.20 |
| First visit, all results | 55.65 | 58.67 |
| First visit, process CPU | 72.98 | 77.11 |
| First visit, metadata calls | 9678 | 9800 |
| Return, all results | 53.15 | 0.91 |
| Return, process CPU | 72.65 | 1.14 |
| Return, metadata calls | 9678 | 52 |
| 16 subtrees, all results | 16.30 | 0.93 |
| 16 subtrees, process CPU | 22.58 | 1.10 |
| 16 subtrees, metadata calls | 3168 | 64 |
| Three visits, elapsed | 123.13 | 60.54 |
| Three visits, process CPU | 166.05 | 79.49 |
| Three visits, metadata calls | 22524 | 9916 |
| Three visits, storage bytes read | 0 | 0 |
| Three visits, storage bytes written | 0 | 0 |

The [raw samples](../performance/bench.txt) use process CPU time, user plus system, and count calls to `lstat`, `realpath`, `opendir` and `Dir.read`, including buffered reads. Three-visit totals are summed per round before taking the median. The first pass rechecks directory signatures and pays for scheduling. Repeated visits avoid directory walks. Linux cached the generated fixture on NVMe/Btrfs. `/proc/self/io` reported zero storage bytes for the three scans. Metadata calls measure logical work. These runs cannot establish savings on a cold physical disk. The system cache was left intact.

| During a 96-file, 768 KiB copy, 11 pairs | Before | After |
| --- | ---: | ---: |
| Copy completion | 6.39 | 6.34 |
| First small folder | 54.94 | 38.84 |
| Both tasks complete | 56.45 | 93.26 |
| Process CPU, both tasks | 76.36 | 79.92 |
| Storage bytes read, both tasks | 0 | 0 |
| Storage bytes written, both tasks | 32768 | 32768 |

In the [copy samples](../performance/copy.txt) the scanner takes shorter turns and waits between them while a transfer is active. Both tasks can take longer together. The fixture is a short local copy, unsuitable for predicting sustained transfer speeds.

## Behavior, review and reproduction

- Only complete, checked subtrees can enter the 512-entry, 15-second memory cache. A hit inherits its original expiry. The index is used when already available. External in-place edits in unwatched descendants can remain unseen until expiry and a new request.
- The 20,000-entry and two-second active-work limits still apply per walk. Time waiting between slices is excluded. A single in-flight kernel call can exceed the budget. Unreadable and capped walks remain partial. A detected conflicting edit discards the measurement.
- Review found that a second focus change could wait behind background work. A reserved slot, new request identity on requeue and late-reply tests cover the fix. The independent audit also covered stuck calls, the separate read-only mount snapshot and foreground policy isolation. Tests include a delayed disk reply, cancellation by owner, policy preservation and directory replacement.
- The [selection](../performance/mixed.png), [large selection](../performance/large.png) and [sorted viewport](../performance/batch.png) captures use generated data. The [window checks](../performance/electron.txt) also verify a nested file changing from 123 B to 134 B after expiry.

Run these commands from the checkout. `BEFORE` and `AFTER` refer to absolute paths to two unpacked app roots, each containing `core`. The measurements used the same standalone 2.0.26 build, with the 08 changes applied to the second snapshot. Other standalone customizations were retained. The Node runner also accepts two full checkout roots. Set `ATMOS_FILES_RUNTIME` to the unpacked standalone runtime root for the optional Electron checks. `P` below is `docs/evidence/08-files-folder-sizes`.

| Command | Exit | Evidence |
| --- | ---: | --- |
| `node --test --test-timeout=35000 "core/**/*.test.cjs"` | 0 | [Core tests](../performance/core.txt), 1373 passed, 3 optional skips |
| `python3 "$P/replay.py"` and again with `large`, `batch` and `refresh` | 0 | [Window checks](../performance/electron.txt) |
| `node "$P/performance/compare.cjs" "$BEFORE" "$AFTER" 11` | 0 | [Host samples](../performance/bench.txt) |
| `node "$P/performance/compare.cjs" "$BEFORE" "$AFTER" 11 --with-copy` | 0 | [Transfer samples](../performance/copy.txt) |
| `python3 "$P/performance/measure-ui.py" "$BEFORE" "$AFTER" 7` | 0 | [Electron samples](../performance/timing.txt) |

Node 26.15.0 used local dependencies via `NODE_PATH` including node-pty, the ad blocker and a cached Electron wrapper for the preload path check. The localized labels were verified in Turkish. The three optional skips concern the Atmos Browser table, the program thumbnail sandbox and xterm.js. Full desktop sessions and network drives were outside this test. The [checksums](../performance/SHA256SUMS) cover the scripts, logs and original screenshots.

The [standalone check](../performance/standalone.txt) covers a rollback rehearsal, a byte comparison with the measured 2.0.26 snapshots and a second Electron run after installation. The isolated profile also exercised the existing bookmark controls. The deployment and its backup are local to the test device.
