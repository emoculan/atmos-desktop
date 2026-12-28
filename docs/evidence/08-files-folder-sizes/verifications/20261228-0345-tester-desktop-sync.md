# Folder sizes on the updated Atmos Files base

2026-12-28 · Tester · 08-files-folder-sizes · Verified locally · `bc00fd0` with `atmos-files` at `6ef08ca`

## Integration and review

The [base integration](../../desktop-sync/verifications/20261228-0336-tester-desktop-sync.md) includes desktop through `bc5c971`. Review this feature against `6ef08ca`. The set of 26 paths outside the evidence directory matches the original feature diff. The Linux scanner, scheduler and workers are unchanged from `bc00fd0`.

- `core/system/files/files-app.js:451` retains the shared selection size and passes conversion options for the selected items. Size updates still trigger an immediate preview at line 1172.
- `core/system/files/preview.js:171` displays that same total with conversion controls. A folder uses the existing row measurement.
- `core/system/files/host/files-host.cjs:100` retains the new host interface and the optional fast folder scanner.
- The [first focused run](../sync/before.txt) failed the cache lifetime check (exit 1). The updated test fixture had stopped forwarding its clock. `core/system/files/host/files-host.test.cjs:16` passes it through again. The original assertions still require 10 seconds remaining after a simulated 5 seconds.

## Local results

All final commands exited 0. The [manifest](../sync/SHA256SUMS) covers the logs and original screenshots. Fixtures and machine-specific diagnostics stay local.

| Check | Result |
| --- | --- |
| `npm run test:all` | [All six suites passed](../sync/all.txt). Core passed 1,303 checks and skipped three. The focused run covered the Git history check that needs a checkout. The separate browser and thumbnail sandbox dependencies were unavailable. |
| Focused command below in the Git checkout | [129 passed](../sync/focus.txt), including the controlled clock and cross-owner cache reuse. |
| `node --test core/system/files/host/files-folder-workers.test.cjs` in a disposable copy of the packaged Core with the test added | [17 passed](../sync/worker.txt), including a walk past 20,000 entries. |
| [Standalone build and smoke test](../../desktop-sync/smoke.py) | [Candidate 2.0.26 passed](../sync/electron.txt) with the native helper and indexing off. After the test, all 344 packaged Core files including the standalone launcher matched source bytes, plus the executable helper. |
| [Process probe](../adaptive/probe.cjs) | [Real processes with simulated load](../sync/probe.txt) moved from four active helpers to two, then one. Transfers limited activity to one. All four resumed and returned exact totals. |
| [Headless Electron scenarios](../replay.py) | [Four passed](../sync/sizes.txt). The preview and footer agree for 0 B, [456 B mixed](../sync/mixed.png), [13 GB across 15 items](../sync/large.png) and [552 B across 100 items](../sync/batch.png). A nested edit refreshed 123 B to 134 B. |

The [Turkish image selection](../sync/conversion.png) shows conversion controls and a combined size. Terminal and external image requests were intercepted. The build used disposable profiles and left the installed package alone. The [prior navigation measurements](20261228-0235-tester-adaptive-scans.md) refer to `bc00fd0`. This run checks integration and correctness.

## Reproduction

Use the [same suite environment as the base](../../desktop-sync/verifications/20261228-0336-tester-desktop-sync.md) and an unused temporary directory under `TEMP`. Run from the feature checkout in Bash with an unpacked Atmos Files runtime available to the smoke test.

```bash
node --test --test-timeout=12000 core/system/files/{files-folder-sizes,files-model,files-i18n,files-view}.test.cjs core/system/files/host/{files-history,files-folder-load,files-folder-native,files-folder-workers,files-host}.test.cjs
P=docs/evidence/08-files-folder-sizes
python3 docs/evidence/desktop-sync/smoke.py "$TEMP/candidate"
export ATMOS_FILES_RUNTIME="$TEMP/candidate/runtime"
node "$P/adaptive/probe.cjs" "$ATMOS_FILES_RUNTIME/resources/app"
for mode in sizes large batch refresh; do
  python3 "$P/replay.py" "$mode"
done
```
