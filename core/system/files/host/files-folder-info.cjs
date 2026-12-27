'use strict';
/**
 * Bounded folder measurements shared by the Files windows. Each lane streams
 * one directory at a time per walk, and yields to other
 * walks and foreground work. Only complete, checked subtrees are reusable.
 */
const path = require('path').posix;
const P = require('./files-paths.cjs');
const { gateFs } = require('./files-gate.cjs');

// The shared lane can be waiting on a remote mount. A dedicated local worker
// can keep going in short, cancellable turns without occupying a host slot.
const GATED_ENTRIES = 20000;
const GATED_MS = 2000;
const LOCAL_MS = 12000;
const PROGRESS_ENTRIES = 4096;
const MAX_PENDING_DIRS = 65536; // Bound the backlog for a very wide directory.
const SLICE_ENTRIES = 48;
const SLICE_MS = 6;
const TURN_ENTRIES = 12; // One gate turn consumes at most this many regular files.
const CACHE_MS = 15000;
const CACHE_LIMIT = 512;
const REQUESTED_LIMIT = 128;
const CHILD_LIMIT = 64;
const REQUEST_LIMIT = 128;
const HANDLE_LIMIT = 8;
const WALK_LIMIT = 64;
const fail = (code, message) => Object.assign(new Error(message), { code });
const empty = () => ({ items: 0, files: 0, folders: 0, bytes: 0, capped: false, unreadable: 0 });
const complete = info => !info.capped && !info.unreadable;
const signature = (stat, mount) => JSON.stringify([stat.dev, stat.ino, stat.mtimeMs, stat.ctimeMs, stat.mode, mount]);
const related = (a, b) => P.isInside(a, b) || P.isInside(b, a);
const addCounts = (into, child) => {
  into.files += child.files;
  into.folders += child.folders;
  into.bytes += child.bytes;
  into.unreadable += child.unreadable;
};

function createFolderInfo({ fs, gate, policy, current, mountOf, heavy = () => false, now = Date.now, workers, measured, hints, localWorker = false }) {
  const entryLimit = localWorker ? Infinity : GATED_ENTRIES;
  const activeMs = localWorker ? LOCAL_MS : GATED_MS;
  // A row requested by a window must survive a sibling walk which can
  // produce thousands of intermediate results. Keep just one copy per path.
  const requested = new Map();
  const cache = new Map();
  const requests = new Map(); // owner key -> id -> request
  const jobs = new Set();
  const byPath = new Map();
  const pendingCloses = [];
  let count = 0, tick = 0, handles = 0;
  let active = false, scheduled = false, diskBusy = false, stalled = false, stopped = false;

  // A gate timeout does not end a kernel operation. Keep this lane reserved
  // until the actual operation settles, so a second background walk cannot
  // take the foreground's remaining gate slot.
  const lane = {
    run(fn) {
      if (diskBusy) return Promise.reject(fail('ETIMEDOUT', 'Folder disk is busy'));
      diskBusy = true;
      let abandoned = false;
      const freed = () => { stalled = diskBusy = false; kick(); };
      const result = gate.run(() => {
        let operation;
        try { operation = Promise.resolve(fn()); } catch (error) { operation = Promise.reject(error); }
        operation.then(value => {
          if (abandoned && typeof value?.read === 'function' && typeof value?.close === 'function') pendingCloses.push(value);
          freed();
        }, freed);
        return operation;
      });
      result.catch(error => {
        if (diskBusy && error.code === 'ETIMEDOUT') abandoned = stalled = true;
      });
      return result;
    },
  };
  const fsp = gateFs(fs, { gate: lane });

  function cached(where, stamp) {
    if (heavy()) return null;
    const store = requested.has(where) ? requested : cache;
    const found = store.get(where);
    if (!found) return null;
    if (found.stamp !== stamp) { store.delete(where); return null; }
    if (found.expires <= now()) return null;
    store.delete(where);
    store.set(where, found);
    return found;
  }
  function remember(map, where, record, limit = CACHE_LIMIT) {
    map.delete(where);
    map.set(where, record);
    if (map.size > limit) map.delete(map.keys().next().value);
  }
  const answered = (info, expires = now() + CACHE_MS) => ({ ...info, freshForMs: Math.max(0, Math.min(CACHE_MS, Math.floor(expires - now()))) });

  function makeNode(where, stat, parent = null) {
    return {
      where, stamp: signature(stat, mountOf(where)), id: P.identity(stat), dev: stat.dev,
      parent, info: empty(), children: [], expires: now() + CACHE_MS,
    };
  }
  async function verified(node) {
    if (!policy.mayRead(node.where)) return false;
    const name = P.fsPath(node.where);
    const real = localWorker ? P.fromBuffer(fs.realpath(name, { encoding: 'buffer' })) : await P.realOf(fsp, node.where);
    if (real !== node.where) return false;
    const stat = localWorker ? fs.lstat(name) : await fsp.lstat(name);
    return stat.isDirectory() && signature(stat, mountOf(node.where)) === node.stamp;
  }
  function unread(job, node) { job.out.unreadable++; node.info.unreadable++; }

  function rank(job) {
    let value = 0;
    for (const request of job.waiters) value = Math.max(value, request.priority);
    return value;
  }
  function progress(job, bytes) {
    if (job.changed || job.reported) return;
    job.reported = true;
    for (const waiter of job.waiters) waiter.onProgress?.(bytes);
  }
  async function initialize(job) {
    await current(fsp);
    if (!job.waiters.size) return;
    const { path: asked, real } = await P.resolveRead(fsp, policy, P.toIpc(job.asked));
    if (!job.waiters.size) return;
    const stat = await fsp.lstat(P.fsPath(asked));
    if (!stat.isDirectory()) throw fail('ENOTDIR', 'Not a folder');
    job.root = makeNode(real, stat);
    job.mount = mountOf(real);
    const hit = cached(real, job.root.stamp);
    if (hit && await verified(job.root) && !job.changed && hit.expires > now()) {
      // Promotion (including a worker-local hit) preserves the original expiry.
      job.candidates.set(real, hit);
      job.answer = answered(hit.info, hit.expires);
      return;
    }
    if (job.changed || !job.waiters.size) return;
    job.remote = workers?.run(real, rank(job), bytes => progress(job, bytes), job.root.stamp);
    if (!job.remote) { job.work.push({ node: job.root, end: false }); return; }
    // Resolve on the scheduler's next turn. Other requests can be admitted
    // while this tree is being measured, without occupying a gate slot.
    job.remote.promise.then(result => {
      if (result) job.returned = result;
      else job.work.push({ node: job.root, end: false });
    }, error => { job.error = error; }).finally(() => { job.remote = null; kick(); });
  }
  async function closeDir(job) {
    const handle = job.handle;
    if (!handle) return;
    job.handle = null;
    handles--;
    if (diskBusy) { pendingCloses.push(handle); return; }
    await lane.run(() => handle.close()).catch(() => {});
  }
  async function beginDir(job, node) {
    try {
      if (job.seen.has(node.id) || !await verified(node)) throw fail('EACCES', 'Folder changed or unreadable');
      job.seen.add(node.id);
      if (!job.waiters.size) return;
      const name = P.fsPath(node.where);
      const options = { encoding: 'buffer', bufferSize: 256 };
      job.handle = localWorker ? fs.opendir(name, options) : await fsp.opendir(name, options);
      handles++;
      job.node = node;
    } catch (error) {
      if (node === job.root) throw error;
      unread(job, node);
      job.work.push({ node, end: true });
      if (error.code === 'ETIMEDOUT') job.out.capped = true;
    }
  }
  async function endDir(job, node) {
    // Validate again after the children finished, so additions, removals,
    // permissions or mount changes during the walk cannot be cached as exact.
    if (complete(node.info)) try {
      if (!await verified(node)) job.changed = true;
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') job.changed = true;
      unread(job, node);
      if (error.code === 'ETIMEDOUT') job.out.capped = true;
    }
    if (complete(node.info) && !job.changed) {
      const record = { stamp: node.stamp, info: node.info, expires: node.expires };
      remember(job.candidates, node.where, record);
      if (node.parent === job.root) remember(job.children, node.where, record, CHILD_LIMIT);
    }
    if (node.parent) {
      addCounts(node.parent.info, node.info);
      node.parent.expires = Math.min(node.parent.expires, node.expires);
    }
  }
  async function readEntries(job, deadline, budget, expires) {
    const node = job.node, handle = job.handle;
    const stopped = () => !job.waiters.size || job.changed || job.out.capped || performance.now() >= deadline;
    let directory;
    try {
      // Process regular files in a short gate turn. Only one disk operation
      // runs at a time. Release the slot sooner if foreground work is waiting.
      const read = async () => {
        for (let i = 0; i < budget && !stopped(); i++) {
          const entry = localWorker ? handle.read() : await handle.read();
          if (!entry) return null;
          job.walked++;
          node.info.items++;
          if (node === job.root) job.out.items++;
          if (!job.waiters.size || job.out.capped || performance.now() >= expires) return;
          // A dirent is a single component of an already canonical path.
          const full = (node.where === '/' ? '/' : node.where + '/') + P.fromBuffer(entry.name);
          if (!policy.mayRead(full) || (entry.isDirectory?.() && mountOf(full) !== job.mount)) {
            unread(job, node);
            continue;
          }
          try {
            const stat = localWorker ? fs.lstat(P.fsPath(full)) : await fs.lstat(P.fsPath(full));
            if (stat.isDirectory()) return { full, stat };
            job.out.files++; node.info.files++;
            if (stat.isFile()) { job.out.bytes += stat.size; node.info.bytes += stat.size; }
          } catch (error) {
            unread(job, node);
            if (error.code === 'ETIMEDOUT') job.out.capped = true;
          }
          if (gate.waiting) break;
        }
      };
      directory = localWorker ? await read() : await lane.run(read);
    } catch (error) {
      if (node === job.root && !node.info.items) throw error;
      unread(job, node);
      if (error.code === 'ETIMEDOUT') job.out.capped = true;
      directory = null;
    }
    if (directory === undefined) return;
    if (!directory) {
      await closeDir(job);
      job.node = null;
      job.work.push({ node, end: true });
      for (const child of node.children) job.work.push({ node: child, end: false });
      node.children = [];
      return;
    }
    const { full, stat } = directory;
    job.out.folders++; node.info.folders++;
    // Mounts are measured when opened themselves, not by following a
    // possibly remote or cyclic mount while measuring its containing tree.
    if (stat.dev !== job.root.dev || mountOf(full) !== job.mount || job.seen.has(P.identity(stat))) { unread(job, node); return; }
    const child = makeNode(full, stat, node);
    let hit = cached(full, child.stamp);
    if (hit) {
      try { if (!await verified(child) || job.changed || hit.expires <= now()) hit = null; } catch (error) { hit = null; if (error.code === 'ETIMEDOUT') job.out.capped = true; }
    }
    if (hit) {
      if (node === job.root) remember(job.children, full, hit, CHILD_LIMIT);
      job.seen.add(child.id);
      addCounts(node.info, hit.info); addCounts(job.out, hit.info);
      node.expires = Math.min(node.expires, hit.expires);
    } else if (node.children.length + job.work.length >= MAX_PENDING_DIRS) job.out.capped = true;
    else node.children.push(child);
  }

  function forget(job) {
    jobs.delete(job);
    if (byPath.get(job.asked) === job) byPath.delete(job.asked);
  }
  function dropRequest(request, result, error = null) {
    count--;
    if (request.id !== null) {
      const own = requests.get(request.owner);
      own?.delete(request.id);
      if (!own?.size) requests.delete(request.owner);
    }
    const { job } = request;
    job.waiters.delete(request);
    job.remote?.control(job.waiters.size ? rank(job) : -1);
    // Unstarted requests can be dropped even if a different disk operation is stuck.
    if (!job.waiters.size && !job.handle) forget(job);
    if (error) request.reject(error);
    else request.resolve(result);
  }
  async function finish(job, error = null) {
    await closeDir(job);
    forget(job);
    job.remote?.control(-1);
    if (!job.waiters.size) return;
    // A known change can reduce the total, so even a lower bound would be misleading.
    if (job.changed && !error) error = fail('ECHANGED', 'Folder changed during measurement');
    if (!error && job.candidates.size && !heavy()) {
      // Preserve direct children when a deep sibling fills the intermediate
      // cache. The worker returns only those children and the requested row.
      for (const [where, record] of job.children) job.candidates.set(where, record);
      measured?.(job.root.where, job.candidates, job.children);
      for (const [where, record] of job.candidates) {
        if (record.expires > now()) {
          if (where === job.root.where || requested.has(where)) {
            cache.delete(where);
            remember(requested, where, record, REQUESTED_LIMIT);
          } else remember(cache, where, record);
        }
        if (where === job.root.where || path.dirname(where) === job.root.where) hints?.put(where, record.stamp, record.info.bytes);
      }
    }
    const info = error ? null : job.answer ?? answered(job.out, complete(job.out) ? job.root.expires : undefined);
    for (const request of [...job.waiters]) dropRequest(request, info, error);
  }
  async function slice(job) {
    const start = performance.now();
    const expires = start + activeMs - job.activeMs;
    const busy = heavy();
    try {
      if (!job.waiters.size) { await finish(job); return; }
      // During a transfer, drain the throttled local workers before
      // admitting new work on the shared foreground gate.
      if (busy && workers?.running && !job.returned && !job.error && !job.changed) return;
      if (!job.root) await initialize(job);
      if (job.remote) return;
      if (job.error || job.changed) return await finish(job, job.error);
      if (job.returned) {
        if (!await verified(job.root)) job.changed = true;
        job.answer = job.returned.info;
        if (job.returned.records) job.candidates = job.returned.records;
        return await finish(job);
      }
      const deadline = Math.min(expires, start + (busy ? 4 : SLICE_MS));
      // Give later small rows a first turn before extending a large walk.
      const budget = busy ? 16 : localWorker ? (job.walked ? 160 : 16) : SLICE_ENTRIES;
      const limit = Math.min(entryLimit, job.walked + budget);
      let units = 0;
      while (job.waiters.size && !job.changed && !job.answer && !job.out.capped && job.walked < limit &&
        (job.handle || job.work.length) && units++ < budget &&
        performance.now() < deadline) {
        if (job.handle) await readEntries(job, deadline, Math.min(TURN_ENTRIES, limit - job.walked), expires);
        else {
          const task = job.work.pop();
          if (task.end) await endDir(job, task.node);
          else await beginDir(job, task.node);
        }
      }
      if (performance.now() >= expires || job.walked >= entryLimit) job.out.capped = true;
      if (!job.waiters.size || job.changed || job.answer || job.out.capped || (!job.handle && !job.work.length)) await finish(job);
      // One provisional number per long walk. Never put it in either cache.
      else if (localWorker && !job.reported && job.walked >= PROGRESS_ENTRIES && job.out.bytes > 0) progress(job, job.out.bytes);
    } catch (error) { await finish(job, error); }
    finally { job.activeMs += performance.now() - start; }
    return performance.now() - start;
  }

  function priority(job) {
    return rank(job) + (tick - job.last) / 4;
  }
  function next() {
    let best = null;
    for (const job of jobs) {
      if (job.remote) continue;
      if (!job.waiters.size) return job;
      if (handles >= HANDLE_LIMIT && !job.handle) continue;
      if (!best || priority(job) > priority(best)) best = job;
    }
    return best;
  }
  function kick(delay = 0) {
    if (active || scheduled || diskBusy || (!pendingCloses.length && !next())) return;
    scheduled = true;
    const run = async () => {
      scheduled = false;
      if (diskBusy) return;
      active = true;
      let elapsed = 0;
      try {
        if (pendingCloses.length) await lane.run(() => pendingCloses.shift().close()).catch(() => {});
        else {
          const job = next();
          if (job) { job.last = ++tick; elapsed = await slice(job) || 0; }
        }
      } finally {
        // No new work can start on this lane until the kernel call returns.
        // Settle queued callers now, retaining the foreground gate slot for listings.
        if (stalled) {
          const error = fail('ETIMEDOUT', 'Folder disk is busy');
          for (const job of [...jobs]) await finish(job, error);
        }
        active = false;
        // Yield for listings, and more often while copying/converting or after
        // a slow disk operation. Time between slices isn't a walk's budget.
        kick(heavy() ? (localWorker ? 70 : 35) : elapsed > 25 || gate.waiting ? 12 : 0);
      }
    };
    if (delay) setTimeout(run, delay);
    else setImmediate(run);
  }
  function ownerRequest(owner, id) { return requests.get(owner?.key)?.get(id); }

  return {
    // A listing already did lstat. Serve matching memory results up front,
    // and label older values as estimates until a fresh walk finishes.
    listed(where, stat) {
      if ((!requested.has(where) && !cache.has(where) && !hints?.size) || !policy.mayRead(where) || heavy()) return;
      const stamp = signature(stat, mountOf(where));
      const hit = cached(where, stamp);
      if (hit) return { folderInfo: answered(hit.info, hit.expires), folderExpiresAt: hit.expires, folderMeasuredAt: now() };
      const old = (requested.get(where) ?? cache.get(where))?.info.bytes ?? hints?.get(where, stamp);
      if (old !== undefined) return { folderEstimate: old };
    },
    info(value, { owner = null, id = null, priority = 0, onProgress } = {}) {
      if (stopped) throw fail('ECANCELED', 'Folder service stopped');
      const asked = P.pathFromIpc(value);
      if (stalled) throw fail('ETIMEDOUT', 'Folder disk is busy');
      if (!Number.isInteger(priority) || priority < 0 || priority > 2 ||
        (id !== null && (!Number.isSafeInteger(id) || id <= 0 || owner?.key === undefined))) throw fail('EINVAL', 'Invalid folder size request');
      const old = id === null ? null : ownerRequest(owner, id);
      if (old) {
        if (old.job.asked !== asked) throw fail('EINVAL', 'Folder size request is already used');
        old.priority = priority;
        old.job.remote?.control(rank(old.job));
        return old.promise;
      }
      if (count >= REQUEST_LIMIT) throw fail('EBUSY', 'Too many folder size requests');
      let job = byPath.get(asked);
      if (!job || !job.waiters.size || job.changed) {
        if (jobs.size >= WALK_LIMIT) throw fail('EBUSY', 'Too many folder size walks');
        job = { asked, waiters: new Set(), out: empty(), work: [], seen: new Set(), candidates: new Map(), children: new Map(),
          walked: 0, activeMs: 0, last: tick };
        jobs.add(job);
        byPath.set(asked, job);
      }
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      const request = { job, owner: owner?.key, id, priority, onProgress, resolve, reject, promise };
      if (id !== null) {
        if (!requests.has(owner.key)) requests.set(owner.key, new Map());
        requests.get(owner.key).set(id, request);
      }
      job.waiters.add(request);
      count++;
      job.remote?.control(rank(job));
      kick();
      return promise;
    },
    control(owner, id, priority) {
      if (!Number.isSafeInteger(id) || id <= 0 || !Number.isInteger(priority) || priority < -1 || priority > 2) return false;
      const request = ownerRequest(owner, id);
      if (!request) return false;
      if (priority === -1) dropRequest(request, null);
      else { request.priority = priority; request.job.remote?.control(rank(request.job)); }
      kick();
      return true;
    },
    stop() {
      stopped = true;
      for (const job of jobs) for (const request of [...job.waiters]) dropRequest(request, null);
      workers?.close();
      kick();
    },
    closeOwner(owner) {
      void hints?.flush();
      for (const job of jobs) for (const request of [...job.waiters]) if (request.owner === owner.key) dropRequest(request, null);
      kick();
    },
    invalidate(where = null) {
      workers?.invalidate(where);
      for (const store of [requested, cache]) {
        for (const [key, record] of store) if (where === null || related(where, key)) {
          hints?.forget(key, record.stamp);
          store.delete(key);
        }
      }
      for (const job of jobs) if (job.root && (where === null || related(where, job.root.where))) job.changed = true;
    },
  };
}
module.exports = { createFolderInfo, signature };
