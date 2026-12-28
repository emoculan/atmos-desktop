# Atmos Files releases

The public fork uses `atmos-files` as its integration and default branch. Keep `desktop` as a clean mirror. Feature PRs target `atmos-files`. A local watcher can still fast-forward the mirror. The GitHub workflow reads the upstream `desktop` branch directly, so integration continues while a workstation is offline.

## Operation

[Atmos Files sync and release](../.github/workflows/atmos-files.yml) checks at minutes 07, 22, 37 and 52 UTC. GitHub may delay scheduled runs. A manual dispatch on `atmos-files` performs the same checks. One run at a time can progress.

1. Look for an open stop issue, a previous unreported failure, or a moving target branch. Resolve the upstream commit and verify the official signed `desktop-latest/index.json`. A clean three-way merge keeps the fork changes. Conflicts and changes to the workflow or trust configuration need review.
2. Test the exact proposed tree without write permissions. If the upstream installer is unchanged, skip packaging and signing. For a new release, check the release commit, Electron and production dependency lock entries. Extract the verified AppImage, replace Core from the tested tree, install the standalone entry and build the Linux x86_64 folder scanner. Verify behavior and extract the final image again.
3. Recreate the tested tree in a fresh job. A normal push may advance only `atmos-files`. Recheck the source commit and upstream release before signing. The signing job runs code from the triggering branch snapshot and treats the uploaded image as data. Only the signing step receives the key.
4. Create a draft tagged `files-vX.Y.Z`. Verify the uploaded index and installer before marking it latest. The signed version `X.Y.Z+files.1` distinguishes the fork from its upstream runtime. Repeated runs for the same upstream version produce no extra release. A changed installer or commit under a published version requires review.

## Recovery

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
