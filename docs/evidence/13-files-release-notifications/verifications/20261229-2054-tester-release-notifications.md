# Atmos Files release notifications

2026-12-29 · Tester · 13-files-release-notifications · Verified on `d83969a` with the task changes

The [watcher](../../../../linux/atmos-files-standalone/upstream-watch/atmos-upstream-watch)
records commits, syncs and service starts silently. The
[updater](../../../../linux/atmos-files-standalone/atmos-files) reports a verified
version change after activation. The two scripts installed under `~/.local/bin`
matched the tested sources (`cmp`, exit 0). Both timers remained active.
Rollback: restore both executable scripts from the matching
`~/.local/share/atmos-files/backups/pre-release-notifications-*` backup.

- [Before](../red.txt): `node --test linux/tests/atmos-{upstream-watch,files-standalone}.test.cjs`
  failed seven assertions on the repository baseline (exit 1). In a temporary
  copy with the previous installed scripts, `--test-name-pattern 'a Files commit|each verified fork'`
  reproduced the commit alert and missing second package alert. Both passed
  with copies of the updated installation (exit 0).
- [Focused](../green.txt): `node --test linux/tests/atmos-{upstream-watch,files-standalone,files-release}.test.cjs`
  passed 31/31 (exit 0). Local Git remotes, disposable signed packages and
  substitute systemd and notification commands isolated the checks.
- [Suite](../all.txt): the initial `npm run test:all` (exit 1) lacked dependencies
  and used Turkish messages and `NO_COLOR`. After offline dependency installation
  and rebuilding `node-pty`, `env -u NO_COLOR TERM=xterm-256color LC_ALL=C.UTF-8 LANG=C.UTF-8 npm run test:all`
  passed all six suites (exit 0). Core skipped the optional Browser and sandbox
  cases. `ATMOS_FILES_REAL_APP` pointed at the five upstream BitLocker fixture
  files extracted from `9bfb75d` for both successful runs.
- `bash -n` on the updater, `node --check` on the watcher and `git diff --check`
  passed (exit 0). No live release, service start or desktop alert was requested.
