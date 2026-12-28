# Visible totals and large local folders

2026-12-28 · Tester · 08-files-folder-sizes · Verified against `b7c914f` on Linux.

The [worker and UI checks](../visible/focused.txt), [core tests](../visible/core.txt), [six project suites](../visible/all.txt), [four Electron scenarios](../visible/electron.txt), [candidate checks](../visible/standalone.txt) and both navigation runs exited with code 0. The [baseline log](../visible/before.txt) records two expected failures on the old implementation, exit 1. This run covers the standalone Linux package with indexing off. It does not cover a full Atmos session or physical network storage. Restore the prior standalone test directory or revert this change to roll back.

## Implementation and review

Under `core/system/files/`, `host/files-folder-info.cjs` reserves 128 slots for requested rows separately from 512 intermediate entries. Promotion keeps the original 15-second expiry. Writes invalidate both caches. A walk retains up to 64 immediate child totals for navigation. `host/files-folder-workers.cjs` returns those children and the root, keeping deep results local to the worker. A directory signature and bounded watches cannot detect every deep edit. An unwatched change can remain unseen until the next check.

Workers on recognized local filesystems can continue past 20,000 entries. The scheduler yields in short slices and permits 12 seconds of active work per walk, with a 65,536-entry limit on queued directory work. Remote, unknown and busy fallback operations retain the previous 20,000-entry and two-second limits. On cancellation a partial walk cannot seed an exact result. A detected change permits one retry for a valid request. Edits during a continuously changing walk can still leave the result unavailable.

`host/files-main.cjs`, `core/preload.js` and `files-app.js` forward a single lower bound to the requester after at least 4,096 entries. `folder-sizes.js` ignores stale request IDs and preserves existing estimates. `view.js` updates the Size cell. `model.js` keeps that provisional value out of sorting and selection sums. The regression tests cover expiry, sibling churn, invalidation, limits, navigation, cancellation and stale progress.

## Five paired rounds

The [150 samples](../visible/timings.csv) compare two source trees in separate copies of standalone 2.0.26. Each round alternated execution order. Each version had a fresh profile, a restart with that profile and a second profile seeded with the same pre-existing hint file. Both main sessions visited three direct subfolders and returned after each. The overview held 21 visible folders, including five over 20,000 entries. The three destinations held 10, 7 and 8 visible folders. Standalone checks separately compared all five large trees to GNU find using logical regular-file bytes on one filesystem.

The table shows medians in milliseconds. The first numeric value can be an estimate (≈) or a lower bound (≥). A settled cell has no outstanding measurement. A cap or read failure counts as settled. On the candidate, all 75 main phases ended with every folder measured. The baseline stopped at 20,000 entries for five overview folders in the typical run. One fresh start and one restart had an unavailable baseline row. Medians for all numeric labels omit those two missing observations.

| Phase | All numbers before | All numbers after | Settled before | Settled after | Exact rows before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fresh launch | 999.5 | 534.8 | 1,001.8 | 4,453.9 | 16 → 21 |
| Existing hints | 995.1 | 532.8 | 995.1 | 4,498.5 | 16 → 21 |
| Restart | 980.0 | 229.0 | 980.7 | 4,428.8 | 16 → 21 |
| Enter 1 | 66.3 | 32.5 | 215.9 | 32.5 | 10 → 10 |
| Enter 2 | 66.0 | 32.3 | 66.0 | 32.3 | 7 → 7 |
| Enter 3 | 190.7 | 32.3 | 190.7 | 32.3 | 6 → 8 |
| All 30 returns | 865.6 | 33.0 | 865.6 | 33.0 | 16 → 21 |

Fresh listing time was 228.4 → 221.1 ms. The first numeric label appeared at 278.5 → 270.6 ms. The median number of distinct label states including the initial frame rose from 12 to 19 as provisional labels became complete. Initial values still arrive in stages. Every entry into a measured subfolder and 25 of 30 returns showed all exact totals on the first frame. The other five returns refreshed one row each, the slowest in 849.4 ms. The slowest candidate launch with pre-existing hints took 7,407.5 ms to settle. Across the main runs no row moved, changed order or scrolled. The largest sampled frame gap during measurement was 99.8 → 25.8 ms.

[Three more pairs](../visible/early.csv) entered the first subfolder 400 ms after the list appeared, before the initial scan finished. The first phase intentionally has no settling time. On return, all labels had numbers at 965.4 → 232.9 ms. Completion took 965.4 → 2,766.0 ms, with 16 → 21 exact totals. One candidate entry showed a 138.4 ms frame gap. These results do not guarantee smooth physical presentation.

### Resource cost

| Phase | CPU before → after (ms) | Writes before → after |
| --- | ---: | ---: |
| Fresh launch | 2,430 → 7,070 | 38.22 → 52.29 MiB |
| Enter a measured folder | 230 → 30 | 148 → 64 KiB |
| Return | 1,530 → 30 | 364 → 144 KiB |
| Fresh launch plus all six transitions | 7,530 → 7,240 | 54.76 → 54.25 MiB |

Completing the large trees costs more CPU on startup. For the complete fresh route the sum of waits increased from 4,088.0 to 4,698.4 ms. For the route seeded with old hints, total CPU was 7,560 → 8,060 ms. Counters include the Electron process tree and profile activity through a 260 ms stability check per phase. Sampling at phase boundaries can miss short-lived processes. CPU includes parallel work. Per-phase storage accounting varies with delayed writes. Median physical reads on the fresh route were zero for both packages with warm OS caches. The first fresh pair read about 185 MiB each. This run cannot establish a reduction in disk reads.

## Reproduction

Use a local Linux overview and three direct subfolders whose rows fit in the viewport. The [collector](../visible/measure.py) uses the [existing package and process helpers](../rapid/measure.py), a [frame sampler](../visible/measure.cjs) and a [CSV exporter](../visible/summary.py). It reads the supplied tree and uses temporary XDG profiles. Set `RUNTIME` to an unpacked standalone runtime, `TARGET` to the overview, `A`, `B` and `C` to child names and `HINTS` to a pre-existing local hint file. Omit `--hints` to skip the seeded profile.

```sh
P=docs/evidence/08-files-folder-sizes
T=$(mktemp -d)
mkdir "$T/before"
git archive b7c914f core package.json | tar -x -C "$T/before"
python3 "$P/visible/measure.py" "$RUNTIME" "$T/before" . "$TARGET" "$A" "$B" "$C" --hints "$HINTS" --out "$T/run.jsonl"
python3 "$P/visible/summary.py" "$T/run.jsonl" "$T/timings.csv"
python3 "$P/visible/measure.py" "$RUNTIME" "$T/before" . "$TARGET" "$A" "$B" "$C" --rounds 3 --interrupt-ms 400 --out "$T/early.jsonl"
python3 "$P/visible/summary.py" "$T/early.jsonl" "$T/early.csv"
```

The headless renderer used a 1600 × 860 content area, scale 1.2 and GPU disabled. Timing starts before the process launch or mouse input. The sampler tracks DOM state at animation frames. The CSV field `frames` counts changes in label state including the initial observation. Personal filenames, paths and saved hints stay local.

- `node --test --test-isolation=none --test-reporter=spec` on the Files worker, queue, model and view tests passed 54 cases. The two baseline failures checked eviction and the entry cap.
- `node --test --test-reporter=spec --test-timeout=35000 "core/**/*.test.cjs"` with local dependencies passed 1,392 checks and skipped three optional checks. `npm run test:all` in an isolated copy used locked dependencies from `npm ci --ignore-scripts` and the installed matching node-pty 1.1.0 binary. The separate browser, Git history in the temporary copy, thumbnail tools and an upstream fixture account for skips. The checkout exercised Git history.
- `python3 replay.py` in this evidence directory with the modes `sizes`, `large`, `batch` and `refresh` checked the [mixed selection](../visible/mixed.png), [large selection](../visible/large.png), [100-item selection](../visible/batch.png) and nested edit. `node linux/atmos-files-standalone/verify-candidate.cjs "$RUNTIME" 2.0.26` checked package compatibility.
- [Checksums](../visible/SHA256SUMS) cover the scripts, logs, tables and synthetic screenshots.
