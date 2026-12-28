# Verify release recovery

2026-12-28 · Tester · 11-files-release-draft · Local tests passed · Base `148ce09`

The [first release run](https://github.com/emoculan/atmos-desktop/actions/runs/52204183201) built and tested the package. The immediate listing after draft creation returned no matching release. The stop issue [#10](https://github.com/emoculan/atmos-desktop/issues/10) opened and the empty draft remained unpublished.

In [pipeline.cjs](../../../../linux/atmos-files-standalone/release/pipeline.cjs), `transferDraft` takes the ID from the create response or a matching existing draft. Upload, asset checks and publication use that ID. Bounded retries apply only to reads. Independent review confirmed that draft owner, target, signed index, tag and installer digest checks remain required.

## Verification

- `node --test linux/tests/atmos-files-release.test.cjs` exited 1 [before implementation](../red.txt) and 0 [after the fix](../green.txt). The new cases cover delayed reads, a partial upload, an unexpected ID, an ambiguous upload and a timeout.
- The workflow command passed 131 checks and `actionlint .github/workflows/atmos-files.yml` passed. Both exited 0 in the [focused log](../green.txt).
- `npm run test:all` exited 0 in the isolated [suite environment](../../10-files-release/verifications/20261228-0438-tester-fork-release.md). [All six groups passed](../all.txt). The checkout history case and two optional external checks skipped in this copy.

These tests simulate GitHub delays. Actual draft recovery requires the reviewed change on the default branch.
