'use strict';
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { availableParallelism } = require('node:os');
const { dirname } = require('node:path').posix;
const P = require('./files-paths.cjs');
const { helper, createNativeScans } = require('./files-folder-native.cjs');

// Keep local metadata loops off the Electron event loop and the shared libuv
// pool. Network, FUSE and unrecognised mounts retain the original gated walk.
const LOCAL = new Set(['btrfs', 'ext2', 'ext3', 'ext4', 'xfs', 'f2fs', 'tmpfs', 'overlay', 'zfs']);
function createFolderWorkers({ mountFor, mounts, heavy, onDirty, limit = Math.min(2, availableParallelism()) }) {
  // One controller owns the whole native process budget, across all windows.
  // Development checkouts and old packages retain the original JS workers.
  const native = process.platform === 'linux' && require('node:fs').existsSync(helper);
  if (native) limit = 1;
  const pool = new Set();
  let nextId = 0, disabled = false, closed = false;
  function start() {
    const thread = new Worker(__filename, { workerData: { type: 'folder-sizes', native }, env: {}, execArgv: [] });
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
      const drain = native && calls.size && thread.threadId !== -1;
      calls.clear();
      if (!drain) { void thread.terminate(); return; }
      // Let the controller reap its children, including paused ones, before
      // terminating its thread. Keep a last resort for a wedged controller.
      const timer = setTimeout(() => void thread.terminate(), 1500);
      thread.once('exit', () => clearTimeout(timer));
      thread.postMessage({ shutdown: true });
    }
    lane.stop = stop;
    thread.on('error', () => { disabled = true; stop(); });
    thread.on('exit', stop);
    thread.on('message', ({ id, info, records, error, dirty, progress, managed, drained }) => {
      if (drained) { void thread.terminate(); return; }
      if (dirty) { if (!closed) onDirty?.(dirty); return; }
      const call = calls.get(id);
      if (!call) return;
      if (managed !== undefined) {
        clearTimeout(call.timeout);
        call.timeout = managed ? null : setTimeout(call.timedOut, 30000);
        return;
      }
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
  function run(where, priority, onProgress, stamp) {
    if (closed || disabled || !LOCAL.has(mountFor(where)?.fsType) || (!native && heavy())) return null;
    let lane = [...pool].sort((a, b) => a.calls.size - b.calls.size)[0];
    if (!lane || (lane.calls.size && pool.size < limit)) {
      try { lane = start(); } catch { disabled = true; return null; }
    }
    const { thread, calls } = lane;
    function syncBusy() {
      const busy = heavy();
      if (lane.busy !== busy) thread.postMessage({ busy: lane.busy = busy });
    }
    // Cancelled calls still count until the worker responds. Rapid scrolling
    // cannot grow the message queue without bound on a stalled disk.
    if (calls.size >= 32) return null;
    clearTimeout(lane.idle);
    if (!calls.size) {
      thread.ref();
      lane.poll = setInterval(syncBusy, 60).unref();
    }
    // A transfer may start or finish while this worker has no pending calls.
    syncBusy();
    const id = ++nextId;
    const table = mounts();
    if (table !== lane.mounts) {
      thread.postMessage({ points: table.map(m => m.mountPoint) });
      lane.mounts = table;
    }
    const promise = new Promise((resolve, reject) => {
      const timedOut = () => {
        disabled = true;
        reject(Object.assign(new Error('Folder timed out'), { code: 'ETIMEDOUT' }));
        stop();
      };
      calls.set(id, { resolve, reject, timedOut, timeout: setTimeout(timedOut, 30000), onProgress });
      thread.postMessage({ id, where, priority, stamp, watch: !!onDirty });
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
  const native = workerData.native ? createNativeScans() : null;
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
    if (msg.shutdown) {
      await native?.close();
      parentPort.postMessage({ drained: true });
      return;
    }
    if ('points' in msg) { points = new Set(msg.points); return; }
    if ('busy' in msg) { busy = msg.busy; native?.setBusy(busy); return; }
    if ('invalidate' in msg) { sizes.invalidate(msg.invalidate); native?.invalidate(msg.invalidate); return; }
    const { id, where, priority } = msg;
    if (!where) {
      if (!native?.control(id, priority)) sizes.control(owner, id, priority);
      return;
    }
    try {
      // Known submounts go through the mount-aware walker, even for bind
      // mounts on the same device. The helper also checks at open time.
      const progress = value => parentPort.postMessage({ id, progress: value });
      if (native && !P.HIDDEN_ROOTS.some(root => P.isInside(where, root)) &&
          ![...points].some(point => point !== where && P.isInside(point, where))) {
        parentPort.postMessage({ id, managed: true });
        const answer = await native.run(id, where, mountOf(where), msg.stamp, priority, progress);
        if (answer) {
          if (msg.watch && !busy) for (const dir of answer.watches || []) watch(dir);
          parentPort.postMessage({ id, info: answer.info, records: answer.records });
          return;
        }
        parentPort.postMessage({ id, managed: false });
      }
      const info = await sizes.info(P.toIpc(where), {
        owner, id, priority, onProgress: progress,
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
if (!isMainThread && workerData?.type === 'folder-sizes') serve();
module.exports = { createFolderWorkers };
