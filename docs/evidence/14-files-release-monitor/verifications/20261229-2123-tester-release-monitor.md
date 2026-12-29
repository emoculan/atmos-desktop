# Scheduled release monitoring

2026-12-29 · Tester · 14-files-release-monitor · Local verification on `160ab2e` plus the task changes

The [workflow](../../../../.github/workflows/atmos-files.yml) keeps its schedule.
The [release reader](../../../../linux/atmos-files-standalone/release/upstream.cjs)
uses the signed version and commit. The [watcher](../../../../linux/atmos-files-standalone/upstream-watch/atmos-upstream-watch)
checks the schedule independently. Production signing, publishing, closing stop
issues and dispatching GitHub jobs were outside the local tests.

## Checks

- [Before](../before.txt): `node --test` on the release and watcher tests
  reproduced missing format support, duplicate triggers, untrusted versions and
  silent failures (exit 1). Independent review identified four cases: missing
  upstream signature verification, a second trigger after a timer install,
  changed Arch digests on a repeat and stalled scheduled runs hidden by a
  manual completion. All four have regression tests.
- [Focused](../focused.txt): `node --test linux/tests/atmos-{files-release,files-standalone,upstream-watch,files-compat}.test.cjs`
  passed 38/38 (exit 0). `ATMOS_FILES_REAL_APP` pointed to the five BitLocker
  fixture files from `9bfb75d`. `bash -n`, `node --check` and `git diff --check`
  passed. The watcher and helper files installed locally matched the source.
  Both user timers remained active. Restore the previous watcher from the
  `pre-release-monitor-*` backup in the Atmos Files data directory to undo it.
- [Read-only plan](../plan.txt): in a temporary clone, `node linux/atmos-files-standalone/release/pipeline.cjs plan`
  with the fork base `d83969a` and real upstream `0e52b2d` selected `2.0.27`
  for sync and packaging (exit 0). During testing, the old scheduled
  [run](https://github.com/emoculan/atmos-desktop/actions/runs/52584379854)
  failed on the absent AppImage. A second plan respected the new stop issue
  (exit 0, no outputs). The installed watcher's release and workflow checks
  verified the current index and returned the same stop link in isolation.
- [Candidate](../candidate.txt): tested the `git merge-tree --write-tree 160ab2e 0e52b2d`
  snapshot with updated task sources overlaid. The workflow's `node --test
  --test-timeout=35000` Files set passed 134/134 locally (exit 0).
- [Arch 2.0.27](../arch.txt) and [AppImage 2.0.26](../legacy.txt): ran
  `bash linux/atmos-files-standalone/release/build.sh <out>` and
  `node docs/evidence/10-files-release/verify-install.cjs <image> <version>`
  for each (exit 0). `FILES_LOCAL_INPUT` held the respective upstream `vX.Y.Z`
  index and package, plus the Arch checksums, signature and pinned runtime
  for 2.0.27. Used the signed version, digest and commit with the merged tree
  for 2.0.27 and `160ab2e` for 2.0.26. Temporary keys and profiles covered
  installation, damaged downloads, repeat checks and rollback.
- [Full suite](../all.txt): `npm run test:all` used `LC_ALL=C.UTF-8`,
  `LANG=C.UTF-8`, `TERM=xterm-256color`, `NO_COLOR` unset and the same fixtures.
  Adding temporary SquashFS tools to the host PATH alone exposed a failure
  in `files-programs.test.cjs:93` (exit 1): its sandbox uses `/usr/bin`.
  [Sandbox rerun](../sandbox.txt): bound both tools under `/usr/bin` in a
  temporary Bubblewrap environment including the loader cache. All three
  `node --test core/system/files/host/files-programs.test.cjs` cases passed
  (exit 0). The operating system's `/usr/bin` was unchanged. With the normal
  system PATH, all six project suites passed (exit 0), including 175 Linux
  tests. Core skipped the sandbox case and the absent Atmos Browser checkout.
