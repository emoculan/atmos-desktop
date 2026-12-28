# Folder size latency on startup and navigation

2026-12-28 · Tester · 08-files-folder-sizes · Verified against `771e7da` on Linux.

The goal was to finish visible folder sizes sooner with search indexing off, while preserving the totals used by the preview and status bar. The [six automated suites](../rapid/all.txt), [four Electron scenarios](../rapid/electron.txt), [paired measurements](../rapid/timing.jsonl) and [copy checks](../rapid/transfer.txt) exited with code 0. A full desktop session, network storage and controlled cold disk caches were outside this run.

## Changes and review

Under `core/system/files/`, `files-app.js` and `folder-sizes.js` request up to 23 background rows and reserve a slot for the selection. The first visible range starts immediately. Scroll events still coalesce. In `host/files-main.cjs` and `host/files-host.cjs`, Linux can use up to two local worker threads. `host/files-folder-workers.cjs` uses the same checks and bounded walk as `host/files-folder-info.cjs`. Unknown, network and FUSE filesystems use the existing asynchronous path. Transfers throttle active workers. Unreadable entries and limits of 20,000 entries or two seconds of active work per walk still produce partial totals.

A listing can reuse a matching complete result for up to 15 seconds. Short-lived watches on measured local directories invalidate affected totals. Watches are limited to 128 per worker and end when workers retire after 30 seconds of inactivity. A change below an unwatched directory can remain unseen until the next measurement. `host/files-size-hints.cjs` caches up to 512 totals keyed by a hash of the path and directory signature. The private file contains byte counts and times. A saved total is usable for a day as an estimate. `model.js` marks it with ≈ until rechecked. No search service is started.

Review identified a need to bound cancelled requests awaiting replies and to prefer a live index result over an old estimate. Independent review covered serializing cache writes through the shared I/O gate, invalidation, shutdown and yielding to transfers. The fixes were rechecked. All 13 cases in `host/files-folder-workers.test.cjs` passed. Reverting this performance change restores the scheduler from `771e7da`.

## What changed on the test device

Two isolated local copies of the standalone 2.0.26 runtime used the Files tree and preload from the baseline and candidate respectively. Seven pairs ran in alternating order, with a fresh home for each variant in each round. Each home had two directories with 10,001 generated files apiece. Each directory had five large folders with two subfolders each and one small sibling. The restart used the profile from the same round. All 70 phases checked the visible rows, and all 14 profiles passed exact byte checks on 14 folders after timing. The driver checked that indexing stayed off.

The table reports separate medians. Startup begins before launching the process. Navigation begins before sending the input. Both finish when the expected visible size labels in the correct directory match without an estimate marker. These are headless Electron DOM timings with the GPU disabled. Physical screen presentation can take longer.

| Scenario | Time before → after (ms) | Wait reduction | CPU before → after (ms) | Writes before → after |
| --- | ---: | ---: | ---: | ---: |
| First launch | 389.76 → 278.01 | 29% | 610 → 510 | 24.77 → 24.26 MiB |
| Open a measured subfolder | 50.15 → 16.77 | 67% | 30 → 10 | 160 → 0 KiB |
| Back | 34.05 → 18.54 | 46% | 20 → 20 | 172 → 0 KiB |
| Visit an unopened directory | 167.18 → 49.77 | 70% | 220 → 80 | 1,088 → 8 KiB |
| Restart in the last directory | 379.34 → 278.20 | 27% | 570 → 480 | 21.72 → 21.71 MiB |

The candidate finished sooner in all seven pairs for each scenario. On restart, the first complete set of labels including estimates appeared at 219 ms versus 378 ms. On first launch the small sibling finished at 257 ms versus 389 ms.

The first session through 650 ms of idle time includes deferred writes. CPU fell from 880 to 670 ms and writes went from 26.17 to 25.88 MiB. The saved totals occupied 2,860 bytes. The collector samples the Electron process tree via Linux `/proc` and sums user and system time at 10 ms resolution. Parallel CPU time can exceed elapsed time. Very short-lived children may escape sampling.

The storage counters include browser and profile activity. Median `read_bytes` was zero for both versions in each phase. In the first pair the initial launch read 197.60 and 185.33 MiB respectively. The system cache on NVMe/Btrfs was left intact and the generated files were recently written. These samples cannot establish a reduction in physical disk reads. Short phase boundaries can shift write accounting between phases.

In a separate seven-pair host test, copying 384 files totalling 12 MiB alongside two 4,096-file walks and a small request took **12.51 → 13.76 ms**. The copy took 1.25 ms longer. All work finished in **111.52 → 45.18 ms**. Node CPU was 105.63 → 98.29 ms, reads 0 → 0 B and writes 128 → 144 KiB. These counters exclude the external copy process. The test checked all destination lengths and walk totals. It does not predict sustained transfer speed.

## Reproduction and evidence

Run from the development checkout on Linux with Node, Python 3, D-Bus and the standalone runtime unpacked locally. Set `ATMOS_FILES_RUNTIME` to the runtime root if necessary. Choose a temporary directory on the filesystem being measured.

```sh
P=docs/evidence/08-files-folder-sizes
T=$(mktemp -d)
mkdir "$T/before"
git archive 771e7da core package.json | tar -x -C "$T/before"
TMPDIR="$T" python3 "$P/rapid/measure.py" "$T/before" . --rounds 7 --out "$T/timing.jsonl"
TMPDIR="$T" node "$P/rapid/transfer.cjs" "$T/before" . 7
python3 "$P/replay.py" sizes
python3 "$P/replay.py" large
python3 "$P/replay.py" batch
python3 "$P/replay.py" refresh
```

- The [collector](../rapid/measure.py) installs and removes both temporary packages and calls the [Electron driver](../rapid/measure.cjs). The [copy runner](../rapid/transfer.cjs) checks the foreground transfer. The [installed package check](../rapid/standalone.txt) verified the original 2.0.26 installation against 69 backed-up files by SHA-256.
- [Mixed selection](../rapid/mixed.png), [15 items including a sparse 13 GiB file](../rapid/large.png) and [100 items after sorting and scrolling](../rapid/batch.png) show the generated fixtures. The refresh scenario also verified a nested edit from 123 B to 134 B.
- [Core log](../rapid/core.txt) from `node --test --test-reporter=spec --test-timeout=35000 "core/**/*.test.cjs"` in the checkout with local dependencies via `NODE_PATH` had 1,386 passes, three optional skips and exit code 0.
- [All suites](../rapid/all.txt) from `npm run test:all` on Node 26.15.0 in a temporary source copy passed after supplying the locked build dependencies and native terminal module. The copy used `npm ci --ignore-scripts` and the installed runtime's matching node-pty 1.1.0 binary. Skips covered the separate browser, Git history in the copy, the thumbnail sandbox and an optional upstream fixture. The checkout run exercised Git history.
- [Checksums](../rapid/SHA256SUMS) cover the runners, output and original screenshots. Only generated test data is included.
