'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createFilesHost } = require('./files-host.cjs');
const { createFolderWorkers } = require('./files-folder-workers.cjs');
const { createSizeHints } = require('./files-size-hints.cjs');

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sizes-')));
  const cache = path.join(home, '.cache');
  const root = path.join(home, 'view');
  fs.mkdirSync(root);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const mount = '1 1 0:1 / / rw - tmpfs tmpfs rw\n';
  const start = (extra = {}) => createFilesHost({
    fs, home, user: 'test', uid: process.getuid(), spawn() { throw Error('No subprocess'); },
    userData: home + '/.config/atmos', configHome: home + '/.config', dataHome: home + '/.local/share',
    thumbnails: cache + '/thumbnails', fastFolders: true, readMountinfo: async () => mount, ...extra,
  });
  const list = async (host, dir = root) => {
    const all = [];
    await host.list(dir, chunk => all.push(...chunk));
    return all;
  };
  return { home, root, start, cache, list, mount };
}

test('worker sizes cover hidden files, non-UTF8, symlinks and subtrees without building the file index', async t => {
  const { start, home, root, list } = fixture(t);
  const dir = root + '/project', nested = dir + '/.git';
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(Buffer.concat([Buffer.from(nested + '/'), Buffer.from([255])]), '123');
  fs.writeFileSync(dir + '/plain', 'a');
  fs.symlinkSync(root, dir + '/link');
  const host = start();
  try {
    const result = await host.folderInfo(dir);
    assert.equal(result.items, 3);
    assert.equal(result.bytes, 4);
    assert.equal(result.unreadable, 0);
    assert.equal((await list(host))[0].folderInfo.bytes, 4);
    assert.equal((await list(host, dir)).find(e => e.name === '.git').folderInfo.bytes, 3);
    await assert.rejects(host.folderInfo(dir + '/link'), { code: 'ENOTDIR' });
    await assert.rejects(host.folderInfo('/proc'), { code: 'EACCES' });
    assert.equal(fs.existsSync(home + '/.local/share/atmos/files-index'), false);
    await host.writeText(dir + '/plain', 'longer text', { force: true });
    assert.equal((await list(host))[0].folderInfo, undefined);
    assert.equal((await host.folderInfo(dir)).bytes, 14);
  } finally { await host.stopFolderWorkers(); }
});

test('a large sibling cannot evict a requested total, and a deep write still invalidates it', async t => {
  const { root, start, list } = fixture(t);
  const small = root + '/first', wide = root + '/wide';
  fs.mkdirSync(small + '/nested', { recursive: true });
  fs.writeFileSync(small + '/nested/file', 'abc');
  fs.mkdirSync(wide);
  for (let i = 0; i < 540; i++) fs.mkdirSync(wide + '/' + i);
  const host = start();
  try {
    await host.folderInfo(small);
    assert.equal((await host.folderInfo(wide)).folders, 540);
    const first = async () => (await list(host)).find(item => item.name === 'first');
    assert.equal((await first()).folderInfo?.bytes, 3);
    await host.writeText(small + '/nested/file', 'new value', { force: true });
    assert.equal((await first()).folderInfo, undefined);
    assert.equal((await host.folderInfo(small)).bytes, 9);
  } finally { await host.stopFolderWorkers(); }
});

test('a local worker finishes past 20,000 entries and reuses the complete total on return', async t => {
  const { root, start, list } = fixture(t);
  const dir = root + '/large';
  fs.mkdirSync(dir + '/nested', { recursive: true });
  const count = 20007;
  for (let n = 0; n < count; n++) fs.writeFileSync(dir + '/nested/' + n, 'x');
  fs.writeFileSync(dir + '/root', 'abcd');
  const host = start();
  try {
    const samples = [];
    const result = await host.folderInfo(dir, { onProgress: bytes => samples.push(bytes) });
    assert.equal(result.capped, false);
    assert.equal(samples.length, 1);
    assert.ok(samples[0] > 0 && samples[0] < result.bytes);
    assert.equal(result.unreadable, 0);
    assert.equal(result.items, 2);
    assert.equal(result.files, count + 1);
    assert.equal(result.bytes, count + 4);
    assert.equal((await list(host))[0].folderInfo?.bytes, count + 4);
    await host.folderInfo(dir, { onProgress: bytes => samples.push(bytes) });
    assert.equal(samples.length, 1, 'a cached answer has no provisional value');
    assert.equal((await host.folderInfo(dir + '/nested')).bytes, count);
  } finally { await host.stopFolderWorkers(); }
});

test('opening a measured folder keeps both immediate totals across deep subtree churn', async t => {
  const { root, start, list } = fixture(t);
  const dir = root + '/wide';
  for (const child of ['a', 'b']) {
    fs.mkdirSync(dir + '/' + child, { recursive: true });
    for (let i = 0; i < 520; i++) fs.mkdirSync(dir + '/' + child + '/' + i);
    fs.writeFileSync(dir + '/' + child + '/file', child);
  }
  const host = start();
  try {
    assert.equal((await host.folderInfo(dir)).bytes, 2);
    const rows = await list(host, dir);
    assert.equal(rows.length, 2);
    for (const row of rows) assert.equal(row.folderInfo?.bytes, 1);
  } finally { await host.stopFolderWorkers(); }
});

test('requested rows expire without extending their lifetime on listing or promotion', async t => {
  const { root, start, list } = fixture(t);
  let time = Date.now();
  const host = start({ fastFolders: false, now: () => new Date(time) });
  const dir = root + '/first';
  fs.mkdirSync(dir);
  fs.writeFileSync(dir + '/item', 'one');
  try {
    await host.folderInfo(root);
    time += 10000;
    assert.equal((await host.folderInfo(dir)).freshForMs, 5000);
    assert.equal((await list(host))[0].folderInfo.bytes, 3);
    fs.writeFileSync(dir + '/item', 'four');
    time += 5001;
    const [expired] = await list(host);
    assert.equal(expired.folderInfo, undefined);
    assert.equal(expired.folderEstimate, 3);
    assert.equal((await host.folderInfo(dir)).bytes, 4);
  } finally { await host.stopFolderWorkers(); }
});

test('after restart a deep edit can only see an approximate old total before verification', async t => {
  const { start, root, cache, list } = fixture(t);
  const dir = root + '/private-name', file = dir + '/deeper/a';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'old');
  const first = start();
  try { assert.equal((await first.folderInfo(dir)).bytes, 3); } finally { await first.stopFolderWorkers(); }
  const hints = path.join(cache, 'atmos', 'folder-sizes-v1.json');
  assert.equal(fs.statSync(hints).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(hints, 'utf8').includes('private-name'));
  fs.writeFileSync(file, 'newer');
  const next = start();
  try {
    const [row] = await list(next);
    assert.equal(row.folderInfo, undefined);
    assert.equal(row.folderEstimate, 3);
    const { sizeLabel } = await import('../model.js');
    assert.equal(sizeLabel([row]), '≈ 3 B');
    assert.equal((await next.folderInfo(dir)).bytes, 5);
    assert.equal((await list(next))[0].folderInfo.bytes, 5);
  } finally { await next.stopFolderWorkers(); }
});

test('hints are bounded, expire and cannot follow a symlink or reuse a different identity', async t => {
  const { cache, home } = fixture(t);
  let time = Date.now();
  const hints = createSizeHints(cache, { now: () => time });
  await hints.ready;
  for (let i = 0; i < 600; i++) hints.put('/' + i, 'same', i);
  await hints.flush();
  assert.equal(hints.get('/0', 'same'), undefined);
  assert.equal(hints.get('/599', 'different'), undefined);
  assert.equal(hints.get('/599', 'same'), 599);
  const file = cache + '/folder-sizes-v1.json';
  assert.equal(JSON.parse(fs.readFileSync(file)).length, 512);
  time += 86400001;
  assert.equal(hints.get('/599', 'same'), undefined);
  fs.renameSync(file, home + '/other');
  fs.symlinkSync(home + '/other', file);
  const unsafe = createSizeHints(cache);
  await unsafe.ready;
  assert.equal(unsafe.get('/599', 'same'), undefined);
  fs.unlinkSync(file);
  fs.writeFileSync(file, '{broken', { mode: 0o600 });
  const bad = createSizeHints(cache);
  await bad.ready;
  assert.equal(bad.get('/599', 'same'), undefined);
});

test('a worker respects nested mounts, and incomplete measurements never become hints', async t => {
  const { start, root, mount, list } = fixture(t);
  const dir = root + '/outer';
  fs.mkdirSync(dir + '/remote', { recursive: true });
  fs.writeFileSync(dir + '/remote/off-limits', '1234');
  fs.writeFileSync(dir + '/visible', '1');
  const host = start({ readMountinfo: async () => mount + '2 1 0:2 / ' + dir + '/remote rw - nfs nfs rw\n' });
  try {
    const info = await host.folderInfo(dir);
    assert.equal(info.bytes, 1);
    assert.ok(info.unreadable);
    const [row] = await list(host);
    assert.equal(row.folderInfo, undefined);
    assert.equal(row.folderEstimate, undefined);
  } finally { await host.stopFolderWorkers(); }
});

test('remote and busy JS walks stay gated, a packaged local walk can start throttled', async t => {
  const { root } = fixture(t);
  let busy = false, fsType = 'nfs';
  const pool = createFolderWorkers({ mountFor: () => ({ fsType }), mounts: () => [{ mountPoint: '/' }], heavy: () => busy });
  try {
    assert.equal(pool.run(root, 0), null);
    fsType = 'btrfs';
    busy = true;
    const during = pool.run(root, 0);
    if (process.platform === 'linux' && fs.existsSync(path.join(__dirname, 'atmos-folder-scan'))) {
      assert.equal((await during.promise).info.bytes, 0);
    } else assert.equal(during, null);
    busy = false;
    const task = pool.run(root, 0);
    task.control(-1);
    assert.equal((await task.promise).info, null);
    assert.equal((await pool.run(root, 2).promise).info.bytes, 0);
  } finally { pool.close(); }
});

test('a short row beyond the first five requests can finish before any long sibling', async () => {
  const { createFolderSizes } = await import('../folder-sizes.js');
  const calls = [];
  const queue = createFolderSizes({
    read: path => new Promise(resolve => calls.push({ path, resolve })),
    control() {}, changed() {}, maxRequests: 24,
  });
  const rows = Array.from({ length: 32 }, (_, i) => ({ item: { kind: 'folder' }, path: '/' + i, valid: () => true }));
  queue.want(rows);
  assert.equal(calls.length, 23);
  calls[5].resolve({ bytes: 0 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rows[5].item.folderInfo.bytes, 0);
  assert.equal(rows[0].item.folderInfo, undefined);
  queue.want([]);
});

test('cancelled requests still awaiting the worker cannot fill an unbounded channel', async t => {
  const { root } = fixture(t);
  const mounts = [{ mountPoint: '/', fsType: 'ext4' }];
  const pool = createFolderWorkers({ mountFor: () => mounts[0], mounts: () => mounts, heavy: () => false, limit: 1 });
  try {
    const pending = [];
    for (let i = 0; i < 32; i++) {
      const task = pool.run(root, 0);
      task.control(-1);
      pending.push(task.promise);
    }
    assert.equal(pool.run(root, 0), null);
    await Promise.all(pending);
    assert.equal((await pool.run(root, 2).promise).info.bytes, 0);
  } finally { pool.close(); }
});

test('indexed totals supersede a persisted estimate and a live measurement supersedes both', async () => {
  const { sizeLabel } = await import('../model.js');
  const item = { kind: 'folder', folderEstimate: 1, total: 2 };
  assert.equal(sizeLabel([item], { short: true }), '≈ 2 B');
  item.folderInfo = { bytes: 3 };
  assert.equal(sizeLabel([item]), '3 B');
});

test('a failed hint write leaves no partial file and preserves the last complete snapshot', async t => {
  const { cache } = fixture(t);
  const good = createSizeHints(cache);
  await good.ready;
  good.put('/ok', 'stamp', 55);
  await good.flush();
  const bad = createSizeHints(cache, { fs: { ...fs, promises: { ...fs.promises,
    open: async (...args) => {
      const fd = await fs.promises.open(...args);
      if (args[1] === 'wx') fd.writeFile = async () => { throw Error('full'); };
      return fd;
    },
  } } });
  await bad.ready;
  bad.put('/lost', 'stamp', 9);
  await bad.flush();
  assert.deepEqual(fs.readdirSync(cache), ['folder-sizes-v1.json']);
  const again = createSizeHints(cache);
  await again.ready;
  assert.equal(again.get('/ok', 'stamp'), 55);
  assert.equal(again.get('/lost', 'stamp'), undefined);
});

test('shutdown cancels outstanding work without starting another scan', async t => {
  const { root, start } = fixture(t);
  const pool = createFolderWorkers({ mountFor: () => ({ fsType: 'ext4' }), mounts: () => [], heavy: () => false });
  const pending = pool.run(root, 0);
  pool.close();
  await assert.rejects(pending.promise, { code: 'ECANCELED' });
  assert.equal(pool.run(root, 0), null);
  const host = start();
  const result = host.folderInfo(root);
  await host.stopFolderWorkers();
  assert.equal(await result, null);
  await assert.rejects(host.folderInfo(root), { code: 'ECANCELED' });
});

test('reading and writing hints share one gate slot even during a slow load', async t => {
  const { cache } = fixture(t);
  const { createGate } = require('./files-gate.cjs');
  const gate = createGate();
  let started, release;
  const entered = new Promise(resolve => { started = resolve; });
  const slow = new Promise(resolve => { release = resolve; });
  const ops = { ...fs.promises, lstat: async p => {
    started();
    await slow;
    assert.equal(gate.busy, 1);
    return fs.promises.lstat(p);
  } };
  const hints = createSizeHints(cache, { fs: { ...fs, promises: ops }, gate });
  await entered;
  hints.put('/one', '123', 5);
  const writing = hints.flush();
  assert.equal(await gate.run(() => 'foreground'), 'foreground');
  assert.equal(gate.busy, 1);
  release();
  await writing;
  assert.equal(gate.busy, 0);
  assert.ok(fs.existsSync(cache + '/folder-sizes-v1.json'));
});

test('two flushes separated by a change while loading never overlap', async t => {
  const { cache } = fixture(t);
  let active = 0, peak = 0;
  const gate = { async run(work) {
    peak = Math.max(peak, ++active);
    try { return await work(); }
    finally { active--; }
  } };
  const hints = createSizeHints(cache, { gate });
  hints.put('/first', 'a', 1);
  const a = hints.flush();
  hints.ready.then(() => hints.put('/second', 'b', 2));
  await Promise.all([a, hints.flush()]);
  assert.equal(peak, 1);
  const again = createSizeHints(cache);
  await again.ready;
  assert.equal(again.get('/second', 'b'), 2);
});

test('an in-place external edit refreshes only its visible ancestor', { timeout: 5000 }, async t => {
  const { root, start, list } = fixture(t);
  const dir = root + '/project';
  const owner = { key: 2 };
  fs.mkdirSync(dir + '/nested', { recursive: true });
  fs.mkdirSync(root + '/other');
  const file = dir + '/nested/text';
  fs.writeFileSync(file, 'first');
  const host = start();
  try {
    let announce;
    const edited = new Promise(resolve => { announce = resolve; });
    await host.watch(owner, 'one', root, announce);
    await Promise.all([host.folderInfo(dir), host.folderInfo(root + '/other')]);
    fs.writeFileSync(file, 'different');
    const change = await edited;
    assert.deepEqual(change.names, ['project']);
    const rows = await list(host);
    assert.equal(rows.find(row => row.name === 'project').folderInfo, undefined);
    assert.equal(rows.find(row => row.name === 'other').folderInfo.bytes, 0);
    assert.equal((await host.folderInfo(dir)).bytes, 9);
  } finally { host.closeOwner(owner); await host.stopFolderWorkers(); }
});
