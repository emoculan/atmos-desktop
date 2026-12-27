'use strict';
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { availableParallelism } = require('node:os');
const { dirname } = require('node:path').posix;
const P = require('./files-paths.cjs');

// Keep local metadata loops off the Electron event loop and the shared libuv
// pool. Network, FUSE and unrecognised mounts retain the original gated walk.
const LOCAL = new Set(['btrfs', 'ext2', 'ext3', 'ext4', 'xfs', 'f2fs', 'tmpfs', 'overlay', 'zfs']);
function createFolderWorkers({ mountFor, mounts, heavy, onDirty, limit = Math.min(2, availableParallelism()) }) {
  const pool = new Set();
  let nextId = 0, disabled = false, closed = false;
  function start() {
    const thread = new Worker(__filename, { workerData: 'folder-sizes', env: {}, execArgv: [] });
    const calls = new Map();
    const lane = { thread, calls, mounts: null, busy: false };
    pool.add(lane);
    function stop() {
      if (!pool.delete(lane)) return;
      clearTimeout(lane.idle);
      clearInterval(lane.poll);
      for (const call of calls.values()) {
        clearTimeout(call.timeout);
        if (closed) call.reject(Object.assign(new Error('Worker stopped'), { code: 'ECANCELED' }));
        else call.resolve(null); // Fall back if a worker cannot start or exits.
      }
      calls.clear();
      void thread.terminate();
    }
    lane.stop = stop;
    thread.on('error', () => { disabled = true; stop(); });
    thread.on('exit', stop);
    thread.on('message', ({ id, info, records, error, dirty, progress }) => {
      if (dirty) { if (!closed) onDirty?.(dirty); return; }
      const call = calls.get(id);
      if (!call) return;
      if (progress !== undefined) { call.onProgress?.(progress); return; }
      calls.delete(id);
      clearTimeout(call.timeout);
      if (error) call.reject(Object.assign(new Error('Folder measurement failed'), { code: error }));
      else call.resolve({ info, records });
      if (!calls.size) {
        thread.unref();
        clearInterval(lane.poll);
        lane.idle = setTimeout(stop, 30000).unref();
      }
    });
    return lane;
  }
  function run(where, priority, onProgress) {
    if (closed || disabled || heavy() || !LOCAL.has(mountFor(where)?.fsType)) return null;
    let lane = [...pool].sort((a, b) => a.calls.size - b.calls.size)[0];
    if (!lane || (lane.calls.size && pool.size < limit)) {
      try { lane = start(); } catch { disabled = true; return null; }
    }
    const { thread, calls } = lane;
    // Cancelled calls still count until the worker responds. Rapid scrolling
    // cannot grow the message queue without bound on a stalled disk.
    if (calls.size >= 32) return null;
    clearTimeout(lane.idle);
    if (!calls.size) {
      thread.ref();
      lane.poll = setInterval(() => {
        const busy = heavy();
        if (lane.busy !== busy) thread.postMessage({ busy: lane.busy = busy });
      }, 60).unref();
    }
    const id = ++nextId;
    const table = mounts();
    if (table !== lane.mounts) {
      thread.postMessage({ points: table.map(m => m.mountPoint) });
      lane.mounts = table;
    }
    const promise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        disabled = true;
        reject(Object.assign(new Error('Folder timed out'), { code: 'ETIMEDOUT' }));
        stop();
      }, 30000);
      calls.set(id, { resolve, reject, timeout, onProgress });
      thread.postMessage({ id, where, priority, watch: !!onDirty });
    });
    return { promise, control(value) { if (calls.has(id)) thread.postMessage({ id, priority: value }); } };
  }
  return {
    run,
    get running() { return [...pool].some(lane => lane.calls.size); },
    invalidate(path) { for (const lane of pool) lane.thread.postMessage({ invalidate: path }); },
    close() { closed = true; for (const lane of pool) lane.stop(); },
  };
}

function serve() {
  const fs = process.versions.electron ? require('original-fs') : require('node:fs');
  const { createGate } = require('./files-gate.cjs');
  const { createFolderInfo } = require('./files-folder-info.cjs');
  const owner = { key: 1 };
  const results = new Map();
  let points = new Set(), busy = false;
  function mountOf(where) {
    while (!points.has(where) && where !== '/') where = dirname(where);
    return points.has(where) ? where : null;
  }
  // Short-lived, non-recursive watches only for already measured local
  // directories. Release each on its first change or worker retirement.
  // If the watch budget is exhausted, normal revalidation still applies.
  const watches = new Map();
  function watch(where) {
    if (watches.has(where)) return;
    if (watches.size >= 128) {
      const [old, handle] = watches.entries().next().value;
      watches.delete(old);
      handle.close();
    }
    try {
      const handle = fs.watch(P.fsPath(where), { persistent: false, encoding: 'buffer' }, changed);
      function changed() {
        if (watches.get(where) !== handle) return;
        watches.delete(where);
        handle.close();
        sizes.invalidate(where);
        parentPort.postMessage({ dirty: where });
      }
      handle.on('error', changed);
      watches.set(where, handle);
    } catch { /* lack of watches must not prevent measurement */ }
  }
  // Reuse all of the normal walk's checks, cancellation, fairness and caps.
  // Only this worker uses synchronous calls. Close each handle on every exit.
  const sizes = createFolderInfo({
    fs: {
      lstat: fs.lstatSync,
      realpath: fs.realpathSync.native,
      opendir(name, opts) {
        const dir = fs.opendirSync(name, opts);
        return { read: () => dir.readSync(), close: () => dir.closeSync() };
      },
    },
    localWorker: true, gate: createGate(), policy: P.createPolicy(), current: () => {},
    mountOf, heavy: () => busy,
    measured(where, records, children) {
      const rows = new Map(children);
      if (records.has(where)) rows.set(where, records.get(where));
      results.set(where, { rows, watches: [...records.keys()].slice(-128) });
    },
  });
  parentPort.on('message', async msg => {
    if ('points' in msg) { points = new Set(msg.points); return; }
    if ('busy' in msg) { busy = msg.busy; return; }
    if ('invalidate' in msg) { sizes.invalidate(msg.invalidate); return; }
    const { id, where, priority } = msg;
    if (!where) { sizes.control(owner, id, priority); return; }
    try {
      const info = await sizes.info(P.toIpc(where), {
        owner, id, priority, onProgress: progress => parentPort.postMessage({ id, progress }),
      });
      const result = results.get(where);
      results.delete(where);
      if (msg.watch && result && !busy) {
        for (const dir of result.watches) watch(dir);
      }
      parentPort.postMessage({ id, info, records: result?.rows });
    } catch (error) {
      results.delete(where);
      parentPort.postMessage({ id, error: error.code || 'EIO' });
    }
  });
}
if (!isMainThread && workerData === 'folder-sizes') serve();
module.exports = { createFolderWorkers };
