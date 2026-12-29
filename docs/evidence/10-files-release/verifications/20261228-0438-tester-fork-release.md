# Fork release verification

2026-12-28 · Tester · 10-files-release · Base `7de1692` · Local checks passed

## Integration and review

[Workflow](../../../../.github/workflows/atmos-files.yml) and [pipeline](../../../../linux/atmos-files-standalone/release/pipeline.cjs) separate planning, packaging, testing, integration and signing. The [updater](../../../../linux/atmos-files-standalone/atmos-files) and watcher can select the same signed fork channel. Upstream trust remains independent.

Review led to separate immutable build and test jobs, explicit history checks, a guard for existing tags, recovery of matching drafts, and separate queries for unreported failures and timeouts. Local fixtures exercised a conflicting merge and changes to protected paths. No public test issue or production signing key was used for these checks.

## Results

All final commands exited 0. The [manifest](../SHA256SUMS) covers the filtered logs and original screenshots of generated files.

| Check | Evidence |
| --- | --- |
| `npm run test:all` in a disposable source copy | [Six suites](../all.txt). Two optional external checks lacked the browser and the thumbnail sandbox tools. The Git history check ran separately in the checkout. |
| `actionlint .github/workflows/atmos-files.yml`, the workflow's focused Node command and `node --test core/system/files/host/files-history.test.cjs` | [129 focused and 7 history checks](../focus.txt) |
| `node --test linux/tests/atmos-{files-standalone,upstream-watch}.test.cjs` | [21 installer and watcher tests](../updater.txt) |
| [Build the Linux AppImage](../../../../linux/atmos-files-standalone/release/build.sh) | [Verified 2.0.26+files.1](../build.txt) including the packaged scanner under simulated pressure and transfer activity |
| [Test the built package](../verify-install.cjs) | [Private test profile](../migration.txt) with an ephemeral test key. A wrong key and a damaged download left the installed version intact. Reinstallation checks and rollback passed. |
| [Headless Electron](../electron.txt) | Turkish [conversion controls](../conversion.png), [mixed totals](../mixed.png), [large folder](../large.png), [100 items](../batch.png), nested refresh and indexing off |

## Reproduction

Use Linux x64, Node, Bash, Git, a C compiler and SquashFS tools. Use a fresh temporary directory for `T` and the verified upstream installer SHA-256 for `UPSTREAM_DIGEST`. The full suite used the locked offline dependencies with the matching node-pty 1.1.0 binary and `NO_COLOR` unset.

```bash
export UPSTREAM_VERSION=2.0.26 UPSTREAM_DIGEST
mkdir "$T/out"
bash linux/atmos-files-standalone/release/build.sh "$T/out"
node docs/evidence/10-files-release/verify-install.cjs "$T"/out/*.AppImage "$UPSTREAM_VERSION"
```

The local build reused a verified upstream index and installer via `FILES_LOCAL_INPUT`. Run [smoke](../../desktop-sync/smoke.py) against the extracted runtime in a temporary home, then [replay](../../08-files-folder-sizes/replay.py) with modes `sizes`, `large`, `batch` and `refresh`. The headless smoke driver intercepts external desktop launches. No real disk unlock was attempted. For channel recovery see [release operations](../../../ATMOS_FILES_RELEASE.md).
