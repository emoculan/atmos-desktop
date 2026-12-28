'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

test('the standalone AppImage patch leaves the fork intact and rejects an unrecognised opener', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'files-opener-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const source = fs.readFileSync(path.join(__dirname, '../../core/system/files/host/files-open.cjs'), 'utf8');
  const file = path.join(tmp, 'files-open.cjs');
  const patch = () => spawnSync('python3', [path.join(__dirname, '../atmos-files-standalone/patch-files-open.py'), file], { encoding: 'utf8' });
  fs.writeFileSync(file, source);
  const result = patch();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(file, 'utf8'), source);
  const unknown = source.replace('function openable(', 'function changedOpener(');
  assert.notEqual(unknown, source);
  fs.writeFileSync(file, unknown);
  assert.notEqual(patch().status, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), unknown);
});
