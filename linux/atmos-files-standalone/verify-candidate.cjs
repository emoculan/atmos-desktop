#!/usr/bin/env node
'use strict';
/**
 * Test gate for a freshly extracted and patched Atmos Files candidate.
 *
 *   node verify-candidate.cjs <extracted-root> <expected-version>
 *
 * Checks the package metadata, then exercises the two local features that
 * still need patches (AppImage packages opening through their registered
 * installer, and BitLocker volumes offered/unlocked before mounting). A
 * failure leaves the update unactivated.
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');

function fail(message) {
  console.error(`verify-candidate: ${message}`);
  process.exit(1);
}

const bitlockerTree = ({ unlocked = false, mounted = false } = {}) => JSON.stringify({ blockdevices: [
  { kname: 'sdb', path: '/dev/sdb', pkname: null, type: 'disk', size: 2e12, fstype: null, label: null, uuid: null, hotplug: false, mountpoints: [null] },
  { kname: 'sdb1', path: '/dev/sdb1', pkname: 'sdb', type: 'part', size: 1e12, fstype: 'BitLocker', label: 'Windows', uuid: 'BITL-1', hotplug: false, mountpoints: [null], parttype: 'ebd0a0a2-b9e5-4433-87c0-68b6b72699c7' },
  ...(unlocked ? [{ kname: 'dm-3', path: '/dev/mapper/bitlk-Windows', pkname: 'sdb1', type: 'crypt', size: 1e12, fstype: 'ntfs', label: null, uuid: null, hotplug: false, mountpoints: mounted ? ['/run/media/me/BitLocker'] : [null] }] : []),
] });

function bitlockerHarness(R, { wrong = false } = {}) {
  const calls = [];
  const state = { unlocked: false, mounted: false };
  let keyAtCall = null;
  const execFile = (file, args, _options, done) => {
    calls.push([file.split('/').pop(), ...args]);
    if (file.endsWith('lsblk')) return setImmediate(() => done(null, bitlockerTree(state), ''));
    if (args[0] === 'unlock') {
      const keyFile = args[args.indexOf('--key-file') + 1];
      keyAtCall = {
        keyFile,
        mode: fs.statSync(keyFile).mode & 0o777,
        dirMode: fs.statSync(path.dirname(keyFile)).mode & 0o777,
        content: fs.readFileSync(keyFile, 'utf8'),
      };
      if (wrong) return setImmediate(() => done(new Error('1'), '', 'Error unlocking /dev/sdb1: Failed to activate device: Incorrect passphrase'));
      state.unlocked = true;
      return setImmediate(() => done(null, 'Unlocked /dev/sdb1 as /dev/dm-3\n', ''));
    }
    if (args[0] === 'mount') {
      state.mounted = true;
      return setImmediate(() => done(null, `Mounted ${args.at(-1)} at /run/media/me/BitLocker\n`, ''));
    }
    setImmediate(() => done(null, '', ''));
  };
  const fsShim = {
    existsSync: () => true,
    watch: () => ({ on() {}, close() {} }),
    mkdtempSync: fs.mkdtempSync,
    writeFileSync: fs.writeFileSync,
    unlinkSync: fs.unlinkSync,
    rmdirSync: fs.rmdirSync,
  };
  const removable = R.createRemovable({ execFile, fs: fsShim, onChange: () => {}, log: () => {} });
  return { removable, calls, state, key: () => keyAtCall };
}

async function main() {
  const root = process.argv[2];
  const expectedVersion = process.argv[3];
  if (!root || !expectedVersion) fail('usage: verify-candidate.cjs <extracted-root> <expected-version>');

  const app = path.join(root, 'resources', 'app');
  const pkgFile = path.join(app, 'package.json');
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  } catch (error) {
    fail(`package.json cannot be read: ${error.message}`);
  }
  assert.equal(pkg.version, expectedVersion, 'candidate package.json version matches the signed index');
  assert.equal(pkg.main, 'core/files-standalone.js', 'standalone entry is package main');
  assert.equal(pkg.desktopName, 'atmos-files.desktop', 'desktop name is the standalone desktop entry');

  for (const rel of [
    'core/files-standalone.js',
    'core/preload.js',
    'core/system/files/files-app.js',
    'core/system/files/host/files-host.cjs',
    'core/system/files/host/files-main.cjs',
    'core/system/files/host/files-open.cjs',
    'core/system/files/host/files-removable.cjs',
  ]) {
    assert.ok(fs.existsSync(path.join(app, rel)), `candidate has ${rel}`);
  }

  // AppImage packages must reach a registered installer, while other programs stay refused.
  const O = require(path.join(app, 'core/system/files/host/files-open.cjs'));
  assert.equal(typeof O.openable, 'function', 'files-open exports openable');
  const file = mode => ({ isFile: () => true, mode });
  const hierarchy = {
    parents: new Map([['application/vnd.appimage', new Set(['application/x-executable'])]]),
    aliases: new Map(),
  };
  for (const type of ['application/vnd.appimage', 'application/x-iso9660-appimage', 'application/x-appimage']) {
    assert.equal(O.openable(type, file(0o644)).open, true, `${type} is openable`);
    assert.equal(O.openable(type, file(0o644), hierarchy).open, true, `${type} bypasses program hierarchy`);
  }
  assert.notEqual(O.openable('application/x-executable', file(0o644)).open, true, 'ordinary executables stay refused');

  // BitLocker volumes are offered as encrypted and unlocked with a private key file before mounting.
  const R = require(path.join(app, 'core/system/files/host/files-removable.cjs'));
  assert.equal(typeof R.parseLsblk, 'function', 'files-removable exports parseLsblk');
  assert.equal(typeof R.offerable, 'function', 'files-removable exports offerable');
  assert.equal(typeof R.mountable, 'function', 'files-removable exports mountable');
  assert.equal(typeof R.createRemovable, 'function', 'files-removable exports createRemovable');
  const locked = R.parseLsblk(bitlockerTree());
  assert.deepEqual(R.mountable(locked), [], 'locked BitLocker is never auto-mounted');
  const lockedOffer = R.offerable(locked).find(offer => offer.device === '/dev/sdb1');
  assert.ok(lockedOffer, 'locked BitLocker volume is offered');
  assert.equal(lockedOffer.encrypted, 'bitlocker', 'locked BitLocker offer is marked encrypted');
  const unlockedOffer = R.offerable(R.parseLsblk(bitlockerTree({ unlocked: true })));
  assert.equal(unlockedOffer.length, 1, 'unlocked BitLocker offers only its cleartext device');
  assert.equal(unlockedOffer[0].device, '/dev/mapper/bitlk-Windows');
  assert.equal(unlockedOffer[0].cleartext, true);

  const h = bitlockerHarness(R);
  try {
    await h.removable.scan();
    h.calls.length = 0;
    assert.deepEqual(await h.removable.mount('/dev/sdb1', 'the-password'), { path: '/run/media/me/BitLocker' });
    const key = h.key();
    assert.ok(key, 'unlock was called');
    assert.equal(key.content, 'the-password');
    assert.equal(key.mode, 0o600, 'key file is private');
    assert.equal(key.dirMode, 0o700, 'key directory is private');
    const udisks = h.calls.filter(call => call[0] === 'udisksctl').map(call => call.map(arg => arg === key.keyFile ? '<key>' : arg));
    assert.deepEqual(udisks, [
      ['udisksctl', 'unlock', '--key-file', '<key>', '-b', '/dev/sdb1'],
      ['udisksctl', 'mount', '-b', '/dev/mapper/bitlk-Windows'],
    ], 'unlock then mount the cleartext device interactively');
    assert.ok(!h.calls.flat().join(' ').includes('the-password'), 'password never appears in command arguments');
    assert.equal(fs.existsSync(key.keyFile), false, 'key file removed');
    assert.equal(fs.existsSync(path.dirname(key.keyFile)), false, 'key directory removed');
  } finally {
    const key = h.key();
    if (key) fs.rmSync(path.dirname(key.keyFile), { recursive: true, force: true });
  }

  const wrong = bitlockerHarness(R, { wrong: true });
  try {
    await wrong.removable.scan();
    await assert.rejects(wrong.removable.mount('/dev/sdb1', 'nope'), { code: 'EAUTH' });
  } finally {
    const key = wrong.key();
    if (key) fs.rmSync(path.dirname(key.keyFile), { recursive: true, force: true });
  }

  console.log(`candidate ok: ${expectedVersion}`);
}

main().catch(error => fail(error?.message || String(error)));
