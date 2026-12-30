# Atmos Files releases

The public fork uses `atmos-files` as its integration and default branch. Keep `desktop` as a clean mirror. Feature PRs target `atmos-files`. Only upstream-channel watchers fast-forward the mirror. The fork watcher never fetches or pushes Git refs. The GitHub workflow reads the upstream `desktop` branch directly, so integration continues while a workstation is offline.

## Operation

[Atmos Files sync and release](../.github/workflows/atmos-files.yml) checks at minutes 07, 22, 37 and 52 UTC. GitHub may delay scheduled runs. A manual dispatch on `atmos-files` performs the same checks. One run at a time can progress.

1. Look for an open stop issue, a previous unreported failure, or a moving target branch. Resolve the upstream commit and verify the official signed `desktop-latest/index.json`. A clean three-way merge keeps the fork changes. Conflicts and changes to the workflow or trust configuration need review.
2. Read the stable `core.version` and `core.commit` from the trusted upstream index. Check the commit against `desktop` and its `package.json`. Compare the three version components numerically with the last signed fork release. A new commit on `desktop` may require a sync alone. Only a newer release (or the first release) needs a build. Reject a rollback or a changed release commit under the same version.
3. For a build, check Electron and production dependency lock entries. Select one verified runtime as described below. Replace Core from the proposed tree, install the standalone entry and build the Linux x86_64 folder scanner. Test the tree and the resulting AppImage without write permissions.
4. Recreate the tested tree in a fresh job. A normal push may advance only `atmos-files`. Recheck the source commit and upstream release before signing. The signing job runs code from the triggering branch snapshot and treats the uploaded image as data. Only the signing step receives the key.
5. Create a draft tagged `files-vX.Y.Z`. Verify the uploaded index and installer before marking it latest. The signed version `X.Y.Z+files.1` distinguishes the fork from its upstream runtime. The index records the selected upstream format and digest. A second format or filename for the same release never creates a second build.

## Runtime inputs

The [release reader](../linux/atmos-files-standalone/release/upstream.cjs) can identify a release even if there is no `core.installers` list. The [builder](../linux/atmos-files-standalone/release/build.sh) downloads from the versioned `vX.Y.Z` release. It verifies the planned version, commit and digest before extracting anything.

- Prefer a Linux x64 AppImage listed in the signed index. Check its size and SHA-256 and reuse its runtime prefix.
- Otherwise verify `SHA256SUMS.sig` over the exact `SHA256SUMS` bytes with the index signing key. Require one `atmos-desktop-X.Y.Z-<pkgrel>-x86_64.pkg.tar.zst` entry matching the release. The unversioned alias, if present, must agree. Verify SHA-256 and use `bsdtar` to extract only `usr/lib/atmos/app`. No package installation or install hooks run. The AppImage wrapper uses the [20251108 x86_64 runtime](https://github.com/AppImage/type2-runtime/releases/tag/20251108) pinned by SHA-256 in the builder.

For a repeated Arch release, recheck the signed checksums against the saved digest even if an AppImage has since appeared. An unsupported new runtime, ambiguous checksums or failed verification stops the run for review. The existing client still downloads and verifies a single signed fork AppImage.

## Recovery

The [local watcher](ATMOS_UPSTREAM_WATCH.md) checks for paused automation, failed runs and missing scheduled runs independently of the release job. A paused plan also links the stop issue in the Actions summary. Fork diagnostics stay in `atmos-upstream-watch status` and the log, not desktop notifications. For a delay, check [the workflow history](https://github.com/emoculan/atmos-desktop/actions/workflows/atmos-files.yml) before dispatching a manual run. A manual run does not reset the schedule check.

A failure opens one bot issue with the workflow link. While the issue is open both release and sync wait. Fix the underlying problem in a reviewed branch. In particular, inspect protected workflow changes manually. If an upload was interrupted, verify the target and any draft or tag before repairing it. Keep published tags intact. Close the issue after the repair, then dispatch the workflow or wait for its next run. A failure after successful integration leaves the tested branch in place. The updater uses the previous published version until a new release is ready.

## Install and verify

Use a trusted checkout of this fork. For a fresh installation follow the [standalone integration](ATMOS_FILES_STANDALONE.md) with `bash linux/atmos-files-standalone/install.sh --fork`. Back up local launcher customisations before installing over an existing setup. The fork marker selects the independent [public key](../linux/atmos-files-standalone/fork-keys.json) and the [latest signed index](https://github.com/emoculan/atmos-desktop/releases/latest/download/index.json). The updated upstream watcher observes the same channel. Existing upstream-only installations continue using their own trust store and patch steps.

```bash
atmos-files update
atmos-files status
systemctl --user list-timers 'atmos*'
```

The updater verifies the signature, signed version and pinned tag, size and SHA-256 before extraction. The fork package includes its own runner. Candidate checks run before the atomic switch. An already running process can finish using the old version. Quit and reopen Files to use the new version. To undo a bad update use `atmos-files rollback` and pause automatic checks while investigating.

## Maintainer settings

Keep Issues enabled and restrict the GitHub environment `atmos-files-release` to the branch `atmos-files`. Store a dedicated Ed25519 PKCS#8 DER key encoded in base64 as the environment secret `FILES_SIGNING_KEY`. Only the public SPKI key is included in the fork. Distribute a reviewed new trust file to clients before key rotation. Never replace the official upstream keys with the fork key. See the [local verification](evidence/10-files-release/README.md) for test commands and limits.
