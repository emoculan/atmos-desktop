# Adaptive Linux folder scanning

2026-12-28 · Tester · 08-files-folder-sizes · Standalone Linux 2.0.26 · Baseline `fabd830`

## Policy and verification

`core/system/files/host/files-folder-load.cjs` uses aggregate CPU counters and Linux CPU and I/O pressure statistics (PSI). It takes the larger of recent pressure and the fraction of the last interval spent waiting. The first sample uses the one-minute load average divided by available CPUs until there is a CPU time delta. Limits are scheduling choices for local walks. They can be adjusted independently of the C scanner.

| Concurrent scans | Conditions, highest pressure first |
| ---: | --- |
| 1 | Files transfer or active tool, single CPU, CPU use ≥90%, I/O wait ≥20%, CPU pressure ≥50% or I/O pressure ≥20% |
| 2 | Fewer than eight available CPUs, unavailable CPU or pressure data, CPU use ≥55%, I/O wait ≥5%, CPU pressure ≥12% or I/O pressure ≥4% |
| 4 | Spare capacity on a host with at least eight available CPUs |

The native worker samples every 125 ms only while work is pending. The host synchronizes the transfer flag before dispatch and polls it every 60 ms while active. A smaller limit applies immediately on detection. An increase needs the same higher target for 500 ms. Reductions pause lower-priority helpers, preserving progress and excluding pauses from the watchdog. At most four children can exist, including paused or terminating children. With a full pool, a new selection can still displace a lower-priority task for rescheduling after exit. Unsupported mounts keep their existing path. No new data is persisted and no search index is needed.

## Results

The [main comparison](../adaptive/timings.csv) ran five alternating pairs with a fresh profile, a restart and a separate profile seeded with identical older hints. Each main session entered three direct subfolders and returned after each. Both packages used the same helper binary and standalone runtime. The [interrupted comparison](../adaptive/early.csv) entered the first subfolder 400 ms after listing and returned, in three additional pairs. That first partial phase deliberately lacks a completion time.

Times below are medians with the previous package first. The fresh route sums seven phases per run before taking medians. Ready time counts only user waits. CPU and storage counters span each phase including a 260 ms stability check, the Electron process tree, and children waited for by the parent. Mean cores divides CPU time by this same interval. Delayed writes may land in subsequent phases. The headless renderer at scale 1.2 used a 1600 × 860 content area. Timing starts before process launch or input, and sampled DOM frames do not measure physical display latency.

| Phase | Ready (ms) | CPU (ms) | Mean cores | Reads (KiB) | Writes (KiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fresh launch | 1107.3 → 742.5 | 2,120 → 2,070 | 1.60 → 2.04 | 0 → 0 | 38,472 → 37,072 |
| Existing hints | 1037.3 → 752.2 | 2,060 → 2,090 | 1.58 → 2.04 | 12 → 12 | 39,480 → 37,848 |
| Restart | 1092.8 → 754.1 | 1,990 → 1,970 | 1.45 → 1.91 | 0 → 0 | 31,560 → 31,480 |
| Enter a measured folder | 32.6 → 32.5 | 60 → 60 | 0.20 → 0.20 | 0 → 0 | 1,716 → 1,960 |
| Return after completion | 33.0 → 32.6 | 65 → 70 | 0.20 → 0.23 | 0 → 0 | 1,266 → 1,810 |
| Fresh launch plus six transitions | 1304.9 → 998.6 | 2,470 → 2,430 | 0.79 → 0.87 | 0 → 0 | 54,080 → 70,920 |
| Enter during scan | 82.4 → 33.0 | 230 → 80 | 0.66 → 0.28 | 0 → 0 | 3,400 → 3,088 |
| Return after interrupting | 716.5 → 433.1 | 1,190 → 500 | 1.21 → 0.72 | 0 → 0 | 6,164 → 4,620 |

All completed phases returned exact sizes with indexing off. No sampled row changed position or order. The first list appeared at 243 → 228 ms, the first numeric label at 324 → 309 ms and all numeric labels, including provisional values, at 957 → 559 ms. Distinct sets of labels including the initial frame fell from 12 to 9. The 21 rows still populate progressively. Fresh completion ranged from 1,040–1,148 ms before to 726–890 ms after. The observed launch peak rose from two to four in every new, seeded and restarted profile. A separate observer checked Linux helper states every 25 ms, excluding stopped and exited processes. Short peaks may be missed.

All 30 entries into measured subfolders showed complete totals on the first frame with both versions. On returns 26 → 24 of 30 showed complete totals immediately. The worst return took 283 → 283 ms. The longest frame gap across the main comparison was 17.2 → 16.9 ms. Early navigation used three pairs, so its medians should be interpreted cautiously.

The adaptive package reduced the fresh median wait by 33%. Startup CPU time was similar, with a higher average load during the shorter interval. Reaped children contributed 1,350 → 1,400 CPU ms. The first pair read 184.93 → 185.78 MiB. Median reads with the warm operating system cache were zero on the fresh route. This does not establish cold storage performance. Startup writes fell slightly from 37.57 to 36.20 MiB. Write counters through all six transitions varied widely (42.96–64.28 → 52.71–70.62 MiB). Their median increased from 52.81 to 69.26 MiB.

To check the effect of different session lengths, the [follow-up driver](../adaptive/matched.py) repeated the fresh route with a target of five seconds from launch to the final resource sample. That delay follows the final UI measurement. The [five additional pairs](../adaptive/matched.csv) had median windows of 5,005 → 5,004 ms. One baseline route took 5,273 ms. Median writes were 54.18 → 54.62 MiB and CPU time was 2,430 → 2,780 ms. Median physical reads remained zero. The two comparisons have different sampling windows and show variable costs. A reduction in writes or CPU time across sessions cannot be inferred from the shorter launch.

## Reproduction

Use an unpacked standalone `RUNTIME`, a local overview `TARGET`, three direct subfolder names `A`, `B`, `C` with rows that fit the viewport, and an older `HINTS` file. Keep temporary profiles outside the tree being measured. The [collector](../adaptive/compare.py) reuses the [native CPU counters](../native/compare.py), [visible driver](../visible/measure.py), [frame sampling](../visible/measure.cjs) and [package setup](../rapid/measure.py). The [exporter](../adaptive/summary.py) omits personal paths. Raw data, inputs and package binaries stay local.

```sh
P=docs/evidence/08-files-folder-sizes
T=$(mktemp -d)
mkdir "$T/before" "$T/after"
git archive fabd830 core package.json | tar -x -C "$T/before"
git archive HEAD core package.json | tar -x -C "$T/after"
node scripts/build/files-folder-scan.cjs "$T/before"
cp "$T/before/core/system/files/host/atmos-folder-scan" "$T/after/core/system/files/host/"
set -- "$RUNTIME" "$T/before" "$T/after" "$TARGET" "$A" "$B" "$C"
python3 "$P/adaptive/compare.py" "$@" --rounds 5 --hints "$HINTS" --out "$T/main.jsonl"
python3 "$P/adaptive/compare.py" "$@" --rounds 3 --interrupt-ms 400 --out "$T/early.jsonl"
python3 "$P/adaptive/summary.py" "$T/main.jsonl" "$T/timings.csv"
python3 "$P/adaptive/summary.py" "$T/early.jsonl" "$T/early.csv"
python3 "$P/adaptive/matched.py" "$@" "$T/matched.csv"
node "$P/adaptive/probe.cjs" "$T/after"
node "$P/rapid/transfer.cjs" "$T/before" "$T/after" 5
```

## Acceptance

- The [initial test](../adaptive/before.txt) failed because the load module had not yet been added. All 33 [focused checks](../adaptive/scanner.txt) then passed using `node --test --test-reporter=spec --test-timeout=6000 core/system/files/host/files-folder-{load,native,workers}.test.cjs`. [Packaged worker checks](../adaptive/packaged.txt) passed 17 cases, running the worker test from inside the staged app with the executable present.
- The [Linux process probe](../adaptive/probe.cjs) held standard input while injecting known pressure and transfer signals. It [observed the same four real processes](../adaptive/probe.txt) executing or paused, verified the delay before recovery and released the inputs to check exact results. The [copy test](../rapid/transfer.cjs) separately copied 384 files totalling 12 MiB. All ten [copy checks](../adaptive/transfer.txt) passed. Median copy time was 24.83 → 23.82 ms. These short copies do not guarantee an entire pressure sampling interval. The copy script's CPU figure is for Node only.
- [Core checks](../adaptive/core.txt) used `node --test --test-reporter=spec --test-timeout=35000 "core/**/*.test.cjs"` in the checkout. The checkout passed 1,408 checks with zero failures. Three optional checks skipped the separate browser, unavailable thumbnail tools and the installed xterm comparison. The [six project suites](../adaptive/all.txt) used `npm run test:all` in a temporary copy with locked dependencies via `npm ci --ignore-scripts` and the installed matching node-pty 1.1.0 binary.
- [Electron scenarios](../adaptive/electron.txt) used [replay.py](../replay.py) with `ATMOS_FILES_RUNTIME` set to the candidate, covering [mixed selection](../adaptive/mixed.png), [large sparse file](../adaptive/large.png), [100-item selection](../adaptive/batch.png) and nested refresh.
- [Standalone verification](../adaptive/standalone.txt) checked `node linux/atmos-files-standalone/verify-candidate.cjs "$RUNTIME" 2.0.26`, all 67 production sources and the executable against the measured package. GNU find independently confirmed the exact counts and logical sizes of five local trees with more than 20,000 entries. [SHA-256 manifest](../adaptive/SHA256SUMS) covers the evidence files.

To undo this test update, restore the previous standalone test directory contents and launcher metadata saved with the `fabd830` backup. The stable installation is separate.
