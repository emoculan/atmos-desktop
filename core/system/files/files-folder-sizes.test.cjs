const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: flush } = require('node:timers/promises');

test('progress stays on the active row and cannot become a selection sum or displace an estimate', async () => {
  const { createFolderSizes } = await import('./folder-sizes.js');
  const { sizeLabel } = await import('./model.js');
  const calls = [];
  const queue = createFolderSizes({
    read: (path, id) => new Promise(resolve => calls.push({ id, resolve })),
    control() {}, changed() {},
  });
  const item = { kind: 'folder' }, other = { kind: 'folder', folderEstimate: 33 };
  const spec = { item, path: '/a', valid: () => true };
  queue.want([spec, { ...spec, item: other, path: '/b' }]);
  queue.progress(calls[0].id, 23);
  queue.progress(calls[1].id, 5);
  assert.equal(sizeLabel([item], { short: true }), '≥ 23 B');
  assert.equal(sizeLabel([other], { short: true }), '≈ 33 B');
  assert.equal(sizeLabel([item, { kind: 'file', size: 20 }]), 'Calculating…');
  queue.want([]);
  queue.want([spec]);
  queue.progress(calls[0].id, 99);
  assert.equal(item.folderLowerBound, undefined);
  queue.progress(calls[2].id, 30);
  for (const call of calls) call.resolve({ bytes: 42 });
  await flush();
  assert.equal(item.folderLowerBound, undefined);
  assert.equal(sizeLabel([item]), '42 B');
});

test('a changed snapshot can retry once while visible, and never after cancellation', async () => {
  const { createFolderSizes } = await import('./folder-sizes.js');
  const calls = [];
  const queue = createFolderSizes({
    read: (path, id) => new Promise((resolve, reject) => calls.push({ id, reject })),
    control() {}, changed() {},
  });
  const item = { kind: 'folder' };
  const spec = { item, path: '/a', valid: () => true };
  queue.want([spec]);
  queue.progress(calls[0].id, 23);
  calls[0].reject(new Error('ECHANGED'));
  await flush();
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].id, calls[1].id);
  assert.equal(item.folderLowerBound, undefined);
  calls[1].reject(new Error('ECHANGED'));
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(item.folderInfo, null);
  queue.want([{ ...spec, item: { kind: 'folder' } }]);
  queue.want([]);
  calls[2].reject(new Error('ECHANGED'));
  await flush();
  assert.equal(calls.length, 3);
});

test('folder reads are shared with quick look, obsolete requests leave the queue, and stale replies cannot replace a new entry', async () => {
  const { createFolderSizes } = await import('./folder-sizes.js');
  const reads = [], deferred = new Map();
  const meter = createFolderSizes({
    read: path => { reads.push(path); return new Promise(resolve => deferred.set(path, resolve)); },
    changed: () => {},
  });
  let turn = 1;
  const spec = (name, path) => { const at = turn; return { item: { name, kind: 'folder' }, path, valid: () => at === turn }; };
  const a = spec('same', '/one/same'), b = spec('b', '/one/b'), c = spec('c', '/one/c');
  meter.want([a, b, c]);
  await flush();
  assert.deepEqual(reads, [a.path]);
  const detail = meter.info(a);
  meter.want([a, b]);
  assert.equal(c.item.folderPending, false);
  deferred.get(a.path)({ bytes: 4 });
  assert.deepEqual(await detail, { bytes: 4 });
  await flush();
  assert.deepEqual(reads, [a.path, b.path]);
  turn++;
  const newer = spec('same', '/two/same');
  meter.want([newer]);
  await flush();
  assert.deepEqual(reads, [a.path, b.path], 'a new tab cannot start a second background walk');
  deferred.get(b.path)({ bytes: 99 });
  await flush();
  assert.deepEqual(reads, [a.path, b.path, newer.path]);
  deferred.get(newer.path)(null);
  await flush();
  assert.equal(b.item.folderInfo, undefined);
  assert.equal(newer.item.folderInfo, null);
  assert.equal(newer.item.folderPending, false);
  meter.want([newer]);
  await flush();
  assert.equal(reads.length, 3);
});

test('only a fresh request renews old measurements or failures, and a redraw cannot keep remeasuring its own result', async () => {
  const { createFolderSizes } = await import('./folder-sizes.js');
  let clock = 0, reads = 0, drained = 0;
  const item = { name: 'nested', kind: 'folder' };
  const spec = { item, path: '/nested', valid: () => true };
  const meter = createFolderSizes({
    now: () => clock,
    read: async () => { reads++; return reads === 2 ? null : { bytes: reads }; },
    changed: () => {},
    idle: () => { drained++; },
  });
  assert.deepEqual(await meter.info(spec), { bytes: 1 });
  clock = 14999;
  meter.want([{ ...spec, asked: clock }]);
  assert.equal(reads, 1);
  clock = 15000;
  meter.want([{ ...spec, asked: clock }]);
  assert.equal(item.folderInfo, undefined);
  await flush();
  assert.equal(item.folderInfo, null);
  assert.equal(reads, 2);
  clock = 45000;
  meter.want([{ ...spec, asked: 15000 }]);
  assert.equal(reads, 2, 'same viewport generation does not renew its own failed result');
  assert.deepEqual(await meter.info(spec), { bytes: 3 });
  assert.equal(reads, 3);
  assert.equal(drained, 3, 'after each bounded batch another requested batch may be scheduled');
});

test('foreground requests jump a full background queue, late cancelled answers are ignored', async () => {
  const { createFolderSizes } = await import('./folder-sizes.js');
  const reads = [], controls = [], replies = new Map();
  const meter = createFolderSizes({
    read: (path, id, priority) => {
      reads.push({ path, id, priority });
      return new Promise(resolve => replies.set(id, resolve));
    },
    control: (id, priority) => controls.push([id, priority]),
    changed: () => {},
  });
  const rows = Array.from({ length: 10 }, (_, i) => ({
    item: { kind: 'folder', name: String(i) }, valid: () => true, path: '/' + i, priority: 1
  }));
  meter.want(rows);
  await flush();
  assert.equal(reads.length, 5);
  const selected = { ...rows[9], priority: 2 };
  meter.want([selected, ...rows.slice(0,9)]);
  await flush();
  assert.equal(reads.length, 6);
  assert.equal(reads[5].path, '/9');
  assert.equal(reads[5].priority, 2);
  meter.want([{ ...rows[0], priority: 2 }]);
  await flush();
  assert.ok(controls.some(([id,p]) => id === reads[0].id && p === 2));
  assert.equal(controls.filter(([, p]) => p === -1).length, 5);
  for (const resolve of replies.values()) resolve({ bytes: 9 });
  await flush();
  assert.equal(rows[0].item.folderInfo.bytes, 9);
  for (const { item } of rows.slice(1)) {
    assert.equal(item.folderInfo, undefined);
    assert.equal(item.folderPending, false);
  }
});

test('a cached reply keeps its original expiry, and stale bytes are approximate only during refresh', async () => {
  const { createFolderSizes } = await import('./folder-sizes.js');
  const { sizeLabel } = await import('./model.js');
  const item = { kind: 'folder' };
  const spec = { item, path: '/x', valid: () => true };
  let clock = 1000, reads = 0;
  const queue = createFolderSizes({
    now: () => clock, changed: () => {},
    read: async () => ++reads === 1 ? { bytes: 0, freshForMs: 200 } : { bytes: 4 },
  });
  await queue.info(spec);
  assert.equal(queue.needs(item, 1199), false);
  assert.equal(queue.needs(item, 1200), true);
  clock = 1200;
  queue.want([{ ...spec, asked: clock }]);
  assert.equal(sizeLabel([item]), '≈ 0 B');
  assert.equal(sizeLabel([item, { kind: 'file', size: 8 }]), '≈ 8 B');
  await flush();
  assert.equal(sizeLabel([item]), '4 B');
  assert.equal(sizeLabel([item, { kind: 'file', size: 8 }]), '12 B');
});

test('a second focus change can take the last slot while the previous focus remains visible', async () => {
  const { createFolderSizes } = await import('./folder-sizes.js');
  const reads = [], cancelled = [];
  const meter = createFolderSizes({
    read: (path, id) => new Promise(resolve => reads.push({ path, id, resolve })),
    control: (id, priority) => { if (priority === -1) cancelled.push(id); },
    changed: () => {},
  });
  const rows = Array.from({ length: 9 }, (_, i) => ({
    item: { kind: 'folder' }, path: '/' + i, valid: () => true,
  }));
  const focus = n => meter.want(rows.map((row, i) => ({ ...row, priority: i === n ? 2 : 0 })));
  focus(-1);
  focus(8);
  focus(7);
  assert.equal(reads.at(-1).path, '/7');
  assert.equal(cancelled.length, 1);
  const interrupted = reads.find(r => r.id === cancelled[0]);
  // Start it again and simulate a delayed reply to its old id.
  const index = +interrupted.path.slice(1);
  focus(index);
  const resumed = reads.at(-1);
  assert.equal(resumed.path, interrupted.path);
  assert.notEqual(resumed.id, interrupted.id);
  interrupted.resolve({ bytes: 42 });
  await flush();
  assert.equal(rows[index].item.folderInfo, undefined);
  assert.equal(rows[index].item.folderPending, true);
  resumed.resolve({ bytes: 7 });
  await flush();
  assert.equal(rows[index].item.folderInfo.bytes, 7);
  meter.want([]);
});
