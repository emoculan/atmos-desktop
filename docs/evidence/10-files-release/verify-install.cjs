'use strict';
// Exercise a real build without access to the release environment or device profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { generateKeyPairSync } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const src = path.resolve('linux/atmos-files-standalone');
const { sign, imageName } = require(path.join(src, 'release/pipeline.cjs'));
const { keyIdFor } = require(path.join(src, 'verify-release.cjs'));
const input = path.resolve(process.argv[2]), version = process.argv[3];
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'files-migration-'));
const env = { PATH: process.env.PATH, HOME: home, ATMOS_FILES_RELEASE_BASE: 'file://' + home };
const data = path.join(home, '.local/share/atmos-files');
const launcher = path.join(home, '.local/bin/atmos-files');
function cmd(program, args, expect = 0) {
  const r = spawnSync(program, args, { cwd: home, env, encoding: 'utf8' });
  assert.equal(r.status, expect, (r.stdout || '') + (r.stderr || ''));
  return r.stdout + r.stderr;
}
try {
  cmd('bash', [path.join(src, 'install.sh'), '--fork']);
  assert.ok(fs.existsSync(path.join(data, 'fork-channel')));
  const image = path.join(home, imageName(version));
  fs.copyFileSync(input, image);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const index = sign(image, version, 'a'.repeat(64), 'b'.repeat(40), 'c'.repeat(40), 'd'.repeat(40), privateKey);
  const write = doc => fs.writeFileSync(path.join(home, 'index.json'), JSON.stringify(doc));
  write(index);
  const old = 'versions/' + version;
  fs.mkdirSync(path.join(data, old), { recursive: true });
  fs.writeFileSync(path.join(data, old, 'atmos'), 'fixture', { mode: 0o755 });
  fs.writeFileSync(path.join(data, 'VERSION'), version + '\n');
  const current = path.join(data, 'current');
  fs.symlinkSync(old, current);
  assert.match(cmd(launcher, ['update'], 1), /release index/);
  assert.equal(fs.readlinkSync(current), old);
  console.log('PASS independent production trust rejects a test signature');
  fs.writeFileSync(path.join(data, 'fork-keys.json'), JSON.stringify({ keys: [{
    id: keyIdFor(publicKey), release: true, algorithm: 'ed25519',
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  }] }));
  fs.writeFileSync(path.join(data, 'files-standalone.js'), 'throw Error("stale runner");');
  cmd(launcher, ['update']);
  assert.equal(fs.readFileSync(path.join(data, 'VERSION'), 'utf8').trim(), version + '+files.1');
  assert.ok(fs.readFileSync(path.join(current, 'resources/app/core/files-standalone.js')).equals(fs.readFileSync(path.join(src, 'files-standalone.js'))));
  const probe = cmd(process.execPath, [path.resolve('docs/evidence/08-files-folder-sizes/adaptive/probe.cjs'), path.join(current, 'resources/app')]);
  assert.match(probe, /original helpers completed with exact totals/);
  console.log(probe.trim());
  console.log('PASS signed same-base migration preserves the packaged launcher');
  const active = fs.readlinkSync(current);
  assert.match(cmd(launcher, ['update']), /Güncel/);
  fs.appendFileSync(image, 'damage');
  cmd(launcher, ['update', '--force'], 1);
  assert.equal(fs.readlinkSync(current), active);
  console.log('PASS repeat check and damaged download leave the active package intact');
  cmd(launcher, ['rollback']);
  assert.equal(fs.readlinkSync(current), old);
  console.log('PASS rollback restores the original runtime');
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
