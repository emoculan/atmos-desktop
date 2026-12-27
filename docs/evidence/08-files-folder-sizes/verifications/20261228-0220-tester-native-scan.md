# Native local folder measurements

2026-12-28 · Tester · 08-files-folder-sizes · Linux standalone 2.0.26 · Compared with `2ba6e56`.

## What changed

The Linux x64 package hook can build `linux/native/files-folder-scan.c` with the system C compiler. The resulting binary lives next to the Files worker. It takes a byte path over standard input. No runtime compiler, service, persistent search index or desktop integration is required. The existing local JavaScript walker handles missing helpers, unsupported kernels, malformed replies and trees with known nested mounts. Network, FUSE and unknown filesystems retain their shared gate.

The host checks the requested real path and compares its directory signature before accepting a result. The scanner walks directory descriptors, uses `openat2` with `NO_XDEV` and `NO_SYMLINKS` for descendants before fetching attributes, and reads only metadata for regular files. It counts logical sizes per regular directory entry, including hard links, skips symlink targets and checks directory signatures again on exit. It returns aggregate counts, up to 64 direct child records and bounded watch candidates. Incomplete trees cannot seed exact cache entries. As before, this is a live filesystem walk. A deep in-place edit outside the watch budget can go unseen until revalidation.

One controller schedules at most two active scans across Files windows. The budget drops to one on a busy host or during transfers. A selection can suspend lower-priority work. Paused and terminating helpers count toward the four-process ceiling. Cancellation retains the process slot until exit. If an uninterruptible request blocks shutdown, subsequent queued requests fail after a grace period. A 12 CPU-second budget yields a marked partial total, and a separate 30-second execution watchdog excludes queue and pause time. Independent review prompted tests for priority changes, timeouts, hung processes and shutdown, and a check that mount boundaries apply before child metadata access.

## Measurement

The [paired samples](../native/timings.csv) use five rounds. Each version had a new profile, a restart after that first run and a separate profile seeded with the same older size hints. The two main sessions entered three direct subfolders and returned after each. Order alternated between rounds. The overview had 21 visible folders. Destinations had 10, 7 and 8. A second [early navigation comparison](../native/early.csv) entered the first destination 400 ms after the first list appeared, then returned. That initial observation deliberately ends before completion.

The same headless Electron runtime and 1600 × 860 content area at scale 1.2 ran both packages. The [frame sampler](../visible/measure.cjs) starts elapsed time at launch or mouse input. The first complete set of numeric labels can include saved estimates and live lower bounds. Completion waits for pending measurements. The CSV separates exact results from caps, unreadable and unavailable folders. `frames` counts distinct label states including the initial state. These observations do not measure physical display or compositor latency.

The table gives medians for the old and new packages. Each route sums the seven phases per run before taking the median. CPU, reads and writes include the Electron process tree and profile activity through a 260 ms stability check per phase. Linux process counters include live descendants and waited child ticks, with retries for disappearing processes. Mean cores is CPU time divided by that same sampling interval. The route's ready time sums only user waits. It excludes the stability checks.

| Phase | Ready (ms) | CPU (ms) | Mean cores | Reads (KiB) | Writes (KiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fresh launch | 4650.7 → 1028.9 | 7,410 → 2,030 | 1.53 → 1.54 | 0 → 0 | 53,736 → 38,788 |
| Existing hints | 4853.0 → 1055.6 | 8,420 → 2,100 | 1.58 → 1.59 | 12 → 12 | 55,452 → 39,404 |
| Restart | 4560.9 → 1040.3 | 7,020 → 1,930 | 1.44 → 1.47 | 0 → 0 | 31,824 → 31,544 |
| Enter a measured folder | 32.5 → 32.5 | 40 → 60 | 0.13 → 0.20 | 0 → 0 | 64 → 1,196 |
| Return after completion | 33.2 → 33.1 | 30 → 70 | 0.10 → 0.23 | 0 → 0 | 196 → 1,418 |
| Fresh launch plus six transitions | 5172.4 → 1226.0 | 8,330 → 2,370 | 1.14 → 0.76 | 0 → 0 | 68,900 → 55,416 |
| Enter during scan | 198.0 → 64.9 | 300 → 200 | 0.64 → 0.57 | 0 → 0 | 3,176 → 4,032 |
| Return after interrupting | 2799.3 → 482.5 | 6,220 → 920 | 2.03 → 1.23 | 0 → 0 | 17,492 → 3,864 |

All completed phases in both versions ended with every visible folder measured. No sampled row moved, reordered or scrolled. The search index stayed off in all 168 observations. The maximum frame gap across the 150 main phases was 21.1 → 17.4 ms. Fresh launches took 4,512–4,975 → 1,014–1,150 ms to finish. The list appeared at 253 → 228 ms. The first numeric cell appeared at 309 → 301 ms, but the last numeric label including provisional values appeared later at 592 → 885 ms. The median number of visible label states decreased from 19 to 11. Startup still fills in progressively.

All 30 entries into measured folders showed exact totals on the first frame in each version. Returns with all exact totals on the first frame increased from 22 to 27 out of 30. The slowest return took 2,016 → 267 ms. For an interrupted return, all numeric labels took 233 → 266 ms, and all exact values took 2,799 → 483 ms.

Fresh launch CPU time includes a median 1,300 ms from waited children on the new build. Total CPU time fell by 73% while average startup load stayed close to 1.5 cores. Normal navigation used more CPU and recorded more writes per phase. Timing of deferred profile writes can change the phase where they are counted. Fresh launch writes fell from 52.48 to 37.88 MiB and the full fresh route from 67.29 to 54.12 MiB. The first fresh pair read 185.75 → 184.92 MiB. With a warm OS cache the median storage reads were zero in both versions. No OS cache was flushed. These results cannot establish a cold disk speedup or a reduction in physical reads.

### Concurrency choice

A development build allowed up to four scans on a lightly loaded machine. Its [five paired rounds](../native/four-scans.csv) and [early transitions](../native/four-scans-early.csv) established a 734 ms median fresh launch at 1.99 mean cores. A separate [three-round comparison](../native/concurrency.csv) varied the maximum in temporary package copies, rotating order (2/3/4, 4/2/3, 3/4/2) on the same route. The respective fresh medians were 1,191 / 1,005 / 818 ms, 2,080 / 2,220 / 2,220 CPU ms, and 1.55 / 1.71 / 2.04 mean cores. The final package uses two to limit simultaneous work. The main table is a new paired measurement of that package.

## Reproduction and checks

Set `RUNTIME` to an unpacked standalone Linux runtime, `TARGET` to a local directory and `A`, `B`, `C` to three direct subfolder names. Choose folders whose rows fit in the viewport. `HINTS` is a previously saved local size hint file. Omit the hints argument to skip that scenario. Keep temporary files outside the measured directory. The [comparison entry point](../native/compare.py) uses the [visible-row driver](../visible/measure.py), [temporary package setup](../rapid/measure.py) and [CSV exporter](../native/summary.py). Local profiles, input paths, raw readings and compiled binaries are excluded from this evidence.

```sh
P=docs/evidence/08-files-folder-sizes
T=$(mktemp -d)
mkdir "$T/before" "$T/after"
git archive 2ba6e56 core package.json | tar -x -C "$T/before"
git archive HEAD core package.json | tar -x -C "$T/after"
node scripts/build/files-folder-scan.cjs "$T/after"
python3 "$P/native/compare.py" "$RUNTIME" "$T/before" "$T/after" "$TARGET" "$A" "$B" "$C" --rounds 5 --hints "$HINTS" --out "$T/paired.jsonl"
python3 "$P/native/summary.py" "$T/paired.jsonl" "$T/timings.csv"
python3 "$P/native/compare.py" "$RUNTIME" "$T/before" "$T/after" "$TARGET" "$A" "$B" "$C" --rounds 3 --interrupt-ms 400 --out "$T/early.jsonl"
python3 "$P/native/summary.py" "$T/early.jsonl" "$T/early.csv"
```

- [Scanner](../native/scanner.txt) and [packaged worker](../native/packaged.txt) used `node --test --test-reporter=spec` with `core/system/files/host/files-folder-native.test.cjs` and `files-folder-workers.test.cjs` respectively. All ten scanner and seventeen worker tests passed. The latter ran from an isolated copy of the prepared package with the helper installed.
- [Build checks](../native/build.txt) exercised `scripts/build/after-pack.cjs` with a temporary unpacked app, Linux x64, a cross-build and an unavailable compiler. The helper matched the standalone binary. The check also used `cc -std=gnu17 -Wall -Wextra -Werror -O2 -fsyntax-only linux/native/files-folder-scan.c`.
- [Core tests](../native/core.txt) ran `node --test --test-reporter=spec --test-timeout=35000 "core/**/*.test.cjs"` in the checkout, with 1,402 passing, zero failures and three skips for the separate browser, thumbnail tools and the installed xterm comparison. All six [project suites](../native/all.txt) passed with `npm run test:all` in a temporary copy with `npm ci --ignore-scripts` and an installed matching node-pty 1.1.0 binding.
- [Electron checks](../native/electron.txt) used the [temporary profile launcher](../replay.py) with `ATMOS_FILES_RUNTIME` pointing to the native package. Scenarios covered [mixed selection](../native/mixed.png), [13 GiB sparse file](../native/large.png), [100-item selection](../native/batch.png) and nested edit refresh.
- [Package verification](../native/standalone.txt) ran `node linux/atmos-files-standalone/verify-candidate.cjs "$RUNTIME" 2.0.26`, compared production sources and the binary with the measured build and independently counted five local trees larger than 20,000 entries with GNU find. [Checksums](../native/SHA256SUMS) cover scripts, logs, screenshots and tables.

The stable package and desktop mirror are outside this change. To roll back the test installation, restore the previous standalone test runtime and its matching manifest and launcher metadata from the local backup.
