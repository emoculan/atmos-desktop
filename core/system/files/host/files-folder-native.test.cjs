'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { spawnSync } = require('node:child_process');
const { createNativeScans } = require('./files-folder-native.cjs');
const { signature } = require('./files-folder-info.cjs');
const P = require('./files-paths.cjs');

function temp(t) {
  const where = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'files-native-')));
  t.after(() => fs.rmSync(where, { recursive: true, force: true }));
  return where;
}

test('packaged Linux scanner matches logical sizes, raw paths and a verified root', async t => {
  if (process.platform !== 'linux' || spawnSync('cc', ['--version']).status !== 0) return t.skip('Linux C compiler required');
  const dir = temp(t), root = dir + '/view', host = dir + '/core/system/files/host';
  fs.mkdirSync(host, { recursive: true });
  fs.writeFileSync(host + '/files-folder-workers.cjs', '');
  require('../../../../scripts/build/files-folder-scan.cjs').buildFolderScan(dir);
  const command = host + '/atmos-folder-scan';
  fs.mkdirSync(root);
  const where = P.fromBuffer(Buffer.from(root));
  const raw = where + '/.raw\n\xff';
  fs.mkdirSync(P.fsPath(raw + '/nested'), { recursive: true });
  fs.writeFileSync(P.fsPath(raw + '/nested/data'), 'abc');
  fs.writeFileSync(root + '/zero', '');
  fs.linkSync(P.fsPath(raw + '/nested/data'), root + '/hard');
  fs.truncateSync(root + '/zero', 1048576);
  fs.symlinkSync(dir, root + '/cycle');
  fs.symlinkSync(root, dir + '/alias');
  const scans = createNativeScans({ command });
  const stamp = name => signature(fs.lstatSync(P.fsPath(name)), '/');
  if (spawnSync(command, [], { input: root }).status === 3) return t.skip('openat2 unavailable');
  const answer = await scans.run(1, where, '/', stamp(where), 0, assert.fail);
  assert.deepEqual(answer.records.get(where).info, {
    bytes: 1048582, items: 4, folders: 2, files: 4, capped: false, unreadable: 0,
  });
  assert.equal(answer.records.get(raw).info.bytes, 3);
  assert.equal(answer.records.get(raw).stamp, stamp(raw));
  assert.ok(answer.watches.includes(raw + '/nested'));
  assert.equal(await scans.run(2, P.fromBuffer(Buffer.from(dir + '/alias')), '/', null, 0, assert.fail), null);
  await assert.rejects(scans.run(3, where, '/', 'stale', 0, assert.fail), { code: 'ECHANGED' });
  for (let i = 0; i < 70; i++) fs.mkdirSync(root + '/dir' + i);
  const wide = await scans.run(4, where, '/', stamp(where), 0, assert.fail);
  assert.equal(wide.info.folders, 72);
  assert.equal(wide.records.size, 65);
  if (process.getuid() !== 0) {
    fs.chmodSync(root + '/dir0', 0);
    try {
      const denied = await scans.run(5, where, '/', stamp(where), 0, assert.fail);
      assert.equal(denied.info.unreadable, 1);
      assert.equal(denied.records, undefined);
    } finally { fs.chmodSync(root + '/dir0', 0o700); }
  }
});

test('a broken packaged helper falls back to the worker and respects nested mounts', async t => {
  if (process.platform !== 'linux') return t.skip('Linux only');
  const dir = temp(t);
  for (const file of ['workers', 'info', 'native', 'load'].map(s => 'folder-' + s).concat('paths', 'gate')) {
    const name = 'files-' + file + '.cjs';
    fs.copyFileSync(path.join(__dirname, name), path.join(dir, name));
  }
  fs.writeFileSync(dir + '/atmos-folder-scan', '#!/bin/sh\nprintf "bad record\\n"\n', { mode: 0o755 });
  const root = dir + '/root';
  fs.mkdirSync(root + '/mount', { recursive: true });
  fs.writeFileSync(root + '/mount/file', 'abc');
  fs.writeFileSync(root + '/a', 'ab');
  const points = [{ mountPoint: '/' }];
  const pool = require(path.join(dir, 'files-folder-workers.cjs')).createFolderWorkers({
    heavy: () => false, mounts: () => points.slice(), mountFor: () => ({ fsType: 'ext4' }),
  });
  t.after(() => pool.close());
  assert.equal((await pool.run(root, 0).promise).info.bytes, 5);
  pool.invalidate(root);
  points.push({ mountPoint: root + '/mount' });
  const { info } = await pool.run(root, 0).promise;
  assert.equal(info.bytes, 2);
  assert.equal(info.unreadable, 1);
});

function controlled(slots = 2, timeout, budget = { sample: busy => busy ? 1 : slots, idle() {} }) {
  const children = [];
  const scans = createNativeScans({ budget, timeout, launch() {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), signals: [],
      kill(signal) { this.signals.push(signal); },
      done(code = 0, data = '') { this.stdout.write(data); this.emit('close', code); },
    });
    children.push(child);
    return child;
  } });
  const run = (id, progress = assert.fail) => scans.run(id, '/dir/' + id, '/', null, 0, progress);
  return { scans, children, run };
}

test('ongoing walks shrink from four to two to one without new requests or restarts', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let slots = 4, samples = 0;
  const budget = { sample(busy) { samples++; return busy ? 1 : slots; }, idle() {} };
  const { scans, children, run } = controlled(4, undefined, budget);
  const jobs = [run(1), run(2), run(3), run(4), run(5)];
  assert.equal(children.length, 4);
  assert.equal(samples, 1);
  const active = () => children.filter(c => c.signals.at(-1) !== 'SIGSTOP').length;
  slots = 2;
  t.mock.timers.tick(125);
  assert.equal(active(), 2);
  scans.setBusy(true);
  assert.equal(active(), 1);
  scans.control(4, 2);
  assert.equal(children[3].signals.at(-1), 'SIGCONT');
  assert.equal(active(), 1);
  scans.setBusy(false);
  assert.equal(active(), 2);
  slots = 4;
  t.mock.timers.tick(125);
  assert.equal(active(), 4);
  assert.equal(children.length, 4);
  for (const c of children) assert.ok(!c.signals.includes('SIGKILL'));
  scans.invalidate('/dir');
  for (const c of children) c.done();
  await Promise.all(jobs);
  const before = samples;
  t.mock.timers.tick(1000);
  assert.equal(samples, before);
});

test('a selection preempts a full four-way walk and cancellation holds the process slot', async () => {
  const { scans, children, run } = controlled(4);
  const jobs = [run(1), run(2), run(3), run(4), run(5)];
  scans.control(5, 2);
  assert.equal(children[3].signals.at(-1), 'SIGKILL');
  assert.equal(children.length, 4);
  children[3].done();
  assert.equal(children[4].stdin.read().toString(), '/dir/5');
  children[4].done();
  assert.equal(children[5].stdin.read().toString(), '/dir/4');
  for (const i of [0, 1, 2, 5]) children[i].done();
  await Promise.all(jobs);
});

test('one worker bounds scans, pauses for transfers and keeps cancelled slots until close', async () => {
  const { scans, children, run } = controlled();
  const jobs = Array.from({ length: 7 }, (_, i) => run(i));
  assert.equal(children.length, 2);
  scans.setBusy(true);
  assert.deepEqual(children.map(c => c.signals), [[], ['SIGSTOP']]);
  scans.control(0, -1);
  assert.deepEqual(children[0].signals, ['SIGKILL']);
  scans.setBusy(false);
  assert.equal(children.length, 2);
  assert.equal(children[1].signals.at(-1), 'SIGCONT');
  scans.control(6, 2);
  children[0].done();
  assert.equal(children[2].stdin.read().toString(), '/dir/6');
  scans.invalidate('/dir');
  for (const child of children.slice(1)) {
    assert.equal(child.signals.at(-1), 'SIGKILL');
    child.done();
  }
  assert.ok((await Promise.all(jobs)).every(result => result.info === null));
});

test('a selection overtakes long walks even during a transfer', async () => {
  const { scans, children, run } = controlled(2);
  const background = [run(1), run(2)];
  scans.setBusy(true);
  const selection = run(3);
  scans.control(3, 2);
  assert.equal(children.length, 3);
  assert.deepEqual(children.map(c => c.signals), [['SIGSTOP'], ['SIGSTOP'], []]);
  children[2].done(0, 'R 1 2 3 4 5 6 7 1 1 0 47 0\n');
  assert.equal((await selection).info.bytes, 47);
  assert.equal(children[0].signals.at(-1), 'SIGCONT');
  assert.equal(children[1].signals.at(-1), 'SIGSTOP');
  scans.setBusy(false);
  children[0].done();
  children[1].done();
  await Promise.all(background);
});

test('a full pool requeues a displaced walk only after its process exits', async () => {
  const { scans, children, run } = controlled();
  const jobs = [run(1), run(2), run(3), run(4), run(5)];
  scans.control(3, 1);
  scans.control(4, 1);
  assert.equal(children.length, 4);
  scans.control(5, 2);
  assert.equal(children.length, 4);
  assert.equal(children[1].signals.at(-1), 'SIGKILL');
  children[1].done();
  assert.equal(children[4].stdin.read().toString(), '/dir/5');
  children[4].done();
  for (const i of [2, 3, 0]) children[i].done();
  assert.equal(children[5].stdin.read().toString(), '/dir/2');
  children[5].done();
  await Promise.all(jobs);
});

test('queue and pause time do not expire unrelated scans', async () => {
  const { scans, children, run } = controlled(2, 25);
  const expired = run(1), paused = run(2), queued = run(3);
  scans.setBusy(true);
  await assert.rejects(expired, { code: 'ETIMEDOUT' });
  assert.deepEqual(children.map(c => c.signals), [['SIGKILL'], ['SIGSTOP']]);
  children[0].done();
  assert.equal(children[1].signals.at(-1), 'SIGCONT');
  children[1].done();
  children[2].done();
  assert.deepEqual(await Promise.all([paused, queued]), [null, null]);
});

test('a stuck child keeps its slot without stranding queued or future requests', async () => {
  const { children, run } = controlled(1, 20);
  const expired = run(1), queued = run(2);
  await Promise.all([expired, queued].map(task => assert.rejects(task, { code: 'ETIMEDOUT' })));
  await assert.rejects(run(3), { code: 'ETIMEDOUT' });
  assert.equal(children.length, 1);
  children[0].done();
  const resumed = run(4);
  children[1].done();
  assert.equal(await resumed, null);
});

test('busy hosts use one scan and unsupported kernels stop further launches', async () => {
  const { children, run } = controlled(1);
  const jobs = Array.from({ length: 5 }, (_, i) => run(i));
  assert.equal(children.length, 1);
  children[0].done(3);
  assert.equal(run(6), null);
  assert.deepEqual(await Promise.all(jobs), Array(5).fill(null));
});

test('shutdown kills paused children, discards the queue and waits for close', async () => {
  const { scans, children, run } = controlled(2);
  const jobs = [run(1), run(2), run(3)];
  scans.setBusy(true);
  let drained = false;
  const closed = scans.close().then(() => { drained = true; });
  assert.deepEqual(children.map(c => c.signals), [['SIGKILL'], ['SIGSTOP', 'SIGKILL']]);
  children[0].done();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drained, false);
  children[1].done();
  await closed;
  assert.equal(children.length, 2);
  assert.ok((await Promise.all(jobs)).every(result => result.info === null));
});

test('partial counts never populate exact caches, incomplete or unsafe records fall back', async () => {
  const { run, children } = controlled(1);
  const progress = [];
  const pending = run(1, n => progress.push(n));
  children[0].stdout.write('P 12');
  children[0].done(0, '3\nL 2 4 1 345\n');
  assert.deepEqual(progress, [123]);
  assert.deepEqual(await pending, { info: { items: 2, files: 4, folders: 1, bytes: 345, capped: true, unreadable: 0 } });
  for (const text of ['W2e2e\n', 'R 1 2\n', 'C61 1 2 3 4 5 6 7 8 9 10 11 0\n', 'R 1 2 3 4 5 6 7 8 9 10 9007199254740992 0\n']) {
    const task = run(2);
    children.at(-1).done(0, text);
    assert.equal(await task, null);
  }
});
