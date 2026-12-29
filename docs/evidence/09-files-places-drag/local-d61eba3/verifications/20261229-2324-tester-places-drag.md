# Places drag on atmos-files

2026-12-29 · Tester · 09-files-places-drag · Passed locally. No push, package publication or branch merge.

`git merge-tree --write-tree d61eba374023abfb6620e58c8691068182cf2265 eb236c82b9dcf996c1f11d305a0fda3f76b23701` (exit 0) yielded `5c25b16f0ce73063694a7ec25ba2e93a23d78d36`. Temporary object directory, index and source snapshot. `git diff --check` against the base and tracked content comparison after testing exited 0. Tested `core/system/files/places-drag.js`, `files-app.js`, `host/files-{places,host,main}.cjs`, `core/preload.js` and the sidebar CSS.

- Node 26.15.0: `npm ci --offline --ignore-scripts --no-fund --no-audit` ([install](../deps.txt), 0); `npm_config_nodedir=/usr npm rebuild node-pty --offline --foreground-scripts` ([native build](../rebuild.txt), 0).
- `node --test --test-timeout=35000 core/system/files/files-places-drag.test.cjs core/system/files/host/files-{places,host}.test.cjs` ([focused](../focused.txt), 0): 58 passed. These tests overlap the full suite.
- `npm run test:all` ([full run](../all.txt), 0): six suites passed. Three skips: absent Atmos Browser, no repository inside the isolated export, unavailable sandbox thumbnail tools. Temporary HOME, C.UTF-8, xterm-256color, offline npm; ATMOS_FILES_REAL_APP pointed at the five upstream 2.0.26 files from `9bfb75d` used in `linux/tests/atmos-files-standalone.test.cjs`.
- First `python3 -I docs/evidence/09-files-places-drag/replay.py` attempt ([startup excerpt](../startup-error.txt), Python timeout, 32 s) failed before loading the UI. The installed 2.0.26+files.1 shell lacks `core/system/clean-start.cjs`; the archived replay overlays only Files and preload.
- For the repeat, copy the runtime excluding `resources/app/core`, populate that directory from the complete merged `core` excluding `*.test.*`, copy the standalone runner and icon, and run `node scripts/build/files-folder-scan.cjs <runtime>/resources/app` as in `linux/atmos-files-standalone/release/build.sh:58-83`. Set `ATMOS_FILES_RUNTIME` to this temporary copy. No application code or driver changes. Same [runner](../../replay.py), [driver](../../driver.cjs), isolated Turkish headless Electron, private D-Bus and GTK profile. [QA output](../electron.txt), exit 0. Both directions, Escape, both context menu actions and navigation passed. GTK order agreed with UI throughout. [Drag](../drag.png) and [drop](../reordered.png), original 1520 × 820 captures.

This checks the local merged sources, not a newly built signed package or a live desktop session. No rollback required for the installed application.
