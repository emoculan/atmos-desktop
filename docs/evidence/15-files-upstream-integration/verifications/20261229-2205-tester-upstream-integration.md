# Files upstream integration and alert recovery

2026-12-29 · Tester · 15-files-upstream-integration · Local integration

The merge `b931d89` joins fork `593b2c0` and upstream `ca2b968`. The three
conflicts in `core/system/files/{files-app.js,preview.js,host/files-host.cjs}`
and the second measurement helper in `model.js` were resolved by preserving
the fork's shared queue, translations and native scan support. The upstream
selection tests exercise that queue. The host test injects an `opendir`
failure and checks the explicit unreadable count. The upstream sandbox
changes are intact. Removed an extra trailing blank line from the imported
`core/js/core/extension-manager.test.cjs` for `git diff --check`.

- [Initial failures](../before.txt): `node --test` on the imported unreadable
  subtree case and the new watcher regression exited 1 before adaptation.
- [Workflow test set](../workflow.txt): the `node --test --test-timeout=35000`
  command from [the workflow](../../../../.github/workflows/atmos-files.yml)
  passed 137/137, exit 0. Includes 456 B mixed selection, shared reads,
  cancellation, incomplete counts and adaptive workers.
- [Local package](../package.txt): `release/build.sh` with `SOURCE_TREE`
  from the merge index, the signed 2.0.27 metadata and verified Arch input
  built a standalone AppImage. `node docs/evidence/10-files-release/verify-install.cjs`
  passed with an isolated profile and temporary key (both exit 0).
- [Read-only live probe](../closed-issue.txt): the updated `checkWorkflow`
  recognized the matching closed bot issue for `52584379854` without a new
  alert (exit 0). The release job remained untouched during these checks.
- `node --check` on all three conflict resolutions and the watcher, and
  `git diff --check` against the integration base passed (exit 0).
- [Watcher](../watcher.txt): `node --test linux/tests/atmos-upstream-watch.test.cjs`
  passed 14/14 (exit 0). `cmp` verified the installed watcher; the previous
  executable is in the local `pre-integration-*` backup for rollback.
- [Initial full suite](../all.txt): `npm run test:all` passed all six suites.

## Second upstream snapshot

Upstream advanced another 18 commits during verification. Merge `fb2e3da`
joins `ade243d` and `eb1f557`. Both parents are preserved. The seven
conflicts were in `files-app.js`, `model.js`, `files-model.test.cjs`,
`host/files-host.cjs`, `host/files-host.test.cjs`, `host/files-open.cjs`
and `docs/ATMOS_FILES.md`. The fork keeps immediate totals, local scans
past 20,000 entries, explicit limits on shared remote walks and the earlier
selection evidence. The index changes remove the unused fast-name option.
AppImages require a registered handler. Files does not run them directly.

- [Before](../second-before.txt): two `files-open.test.cjs` cases failed
  before routing AppImages to an explicit handler. Adding SquashFS utilities
  to PATH alone also failed the real sandbox test: it uses `/usr/bin`.
- [Sandbox](../sandbox.txt): `node --test core/system/files/host/files-programs.test.cjs`
  passed 3/3 inside a temporary Bubblewrap environment with both SquashFS
  tools, `ionice` and the system loader cache, exit 0.
- [Focused tests](../workflow-final.txt): repeated the workflow tests with
  `core/system/files/host/files-open.test.cjs` added. All 161 passed, exit 0.
- [Full suite](../all-final.txt): `npm run test:all`, `LC_ALL=C.UTF-8`,
  `LANG=C.UTF-8`, `TERM=xterm-256color`, `NO_COLOR` unset, local runtime
  fixture via `ATMOS_FILES_REAL_APP`. All six suites passed, exit 0.
  The normal environment skipped the separate sandbox case and the absent
  Atmos Browser checkout.
- [Package](../package-final.txt): repeated the build and isolated installation
  checks with tree `a9128c5a7d277a8c213c44cd3c3e1a66195feeb5`, both exit 0.
  The signed runtime was 2.0.27 (`8689d49`); upstream source already declared
  2.0.28. No signing or publishing with production credentials.
- `git rev-list --left-right --count HEAD...upstream/desktop` at `fb2e3da`
  returned `42 0`. `git diff --check origin/atmos-files HEAD` passed.
