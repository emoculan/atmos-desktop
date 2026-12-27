const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: flush } = require('node:timers/promises');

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
