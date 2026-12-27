'use strict';
/**
 * Bounded folder measurements shared by the Files windows. Each lane streams
 * one directory at a time per walk, and yields to other
 * walks and foreground work. Only complete, checked subtrees are reusable.
 */
const path = require('path').posix;
const P = require('./files-paths.cjs');
const { gateFs } = require('./files-gate.cjs');

const MAX_ENTRIES = 20000;
const MAX_ACTIVE_MS = 2000;
const SLICE_ENTRIES = 48;
const SLICE_MS = 6;
const TURN_ENTRIES = 12; // One gate turn consumes at most this many regular files.
const CACHE_MS = 15000;
const CACHE_LIMIT = 512;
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

function createFolderInfo({ fs, gate, policy, current, mountOf, heavy = () => false, now = Date.now, workers, measured, hints }) {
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
    const found = cache.get(where);
    if (!found) return null;
    if (found.stamp !== stamp) { cache.delete(where); return null; }
    if (found.expires <= now()) return null;
    cache.delete(where);
    cache.set(where, found);
    return found;
  }
  function remember(map, where, record) {
    map.delete(where);
    map.set(where, record);
    if (map.size > CACHE_LIMIT) map.delete(map.keys().next().value);
  }
  const answered = (info, expires = now() + CACHE_MS) => ({ ...info, freshForMs: Math.max(0, Math.min(CACHE_MS, Math.floor(expires - now()))) });

  function makeNode(where, stat, parent = null) {
    return {
      where, stamp: signature(stat, mountOf(where)), id: P.identity(stat), dev: stat.dev,
      parent, info: empty(), children: [], expires: now() + CACHE_MS,
    };
  }
  async function verified(node) {
    if (!policy.mayRead(node.where) || await P.realOf(fsp, node.where) !== node.where) return false;
    const stat = await fsp.lstat(P.fsPath(node.where));
    return stat.isDirectory() && signature(stat, mountOf(node.where)) === node.stamp;
  }
  function unread(job, node) { job.out.unreadable++; node.info.unreadable++; }

  function rank(job) {
    let value = 0;
    for (const request of job.waiters) value = Math.max(value, request.priority);
    return value;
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
    if (hit && await verified(job.root) && !job.changed && hit.expires > now()) { job.answer = answered(hit.info, hit.expires); return; }
    if (job.changed || !job.waiters.size) return;
    job.remote = workers?.run(real, rank(job));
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
      job.handle = await fsp.opendir(P.fsPath(node.where), { encoding: 'buffer', bufferSize: 256 });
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
    if (complete(node.info) && !job.changed) remember(job.candidates, node.where, { stamp: node.stamp, info: node.info, expires: node.expires });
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
      directory = await lane.run(async () => {
        for (let i = 0; i < budget && !stopped(); i++) {
          const entry = await handle.read();
          if (!entry) return null;
          job.walked++;
          node.info.items++;
          if (node === job.root) job.out.items++;
          if (!job.waiters.size || job.out.capped || performance.now() >= expires) return;
          const full = path.join(node.where, P.fromBuffer(entry.name));
          if (!policy.mayRead(full) || (entry.isDirectory?.() && mountOf(full) !== job.mount)) {
            unread(job, node);
            continue;
          }
          try {
            const stat = await fs.lstat(P.fsPath(full));
            if (stat.isDirectory()) return { full, stat };
            job.out.files++; node.info.files++;
            if (stat.isFile()) { job.out.bytes += stat.size; node.info.bytes += stat.size; }
          } catch (error) {
            unread(job, node);
            if (error.code === 'ETIMEDOUT') job.out.capped = true;
          }
          if (gate.waiting) break;
        }
      });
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
      job.seen.add(child.id);
      addCounts(node.info, hit.info); addCounts(job.out, hit.info);
      node.expires = Math.min(node.expires, hit.expires);
    } else node.children.push(child);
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
      measured?.(job.root.where, job.candidates);
      for (const [where, record] of job.candidates) {
        if (record.expires > now()) remember(cache, where, record);
        if (where === job.root.where || path.dirname(where) === job.root.where) hints?.put(where, record.stamp, record.info.bytes);
      }
    }
    const info = error ? null : job.answer ?? answered(job.out, complete(job.out) ? job.root.expires : undefined);
    for (const request of [...job.waiters]) dropRequest(request, info, error);
  }
  async function slice(job) {
    const start = performance.now();
    const expires = start + MAX_ACTIVE_MS - job.activeMs;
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
      const budget = busy ? 16 : measured ? (job.walked ? 160 : 16) : SLICE_ENTRIES;
      const limit = Math.min(MAX_ENTRIES, job.walked + budget);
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
      if (performance.now() >= expires || job.walked >= MAX_ENTRIES) job.out.capped = true;
      if (!job.waiters.size || job.changed || job.answer || job.out.capped || (!job.handle && !job.work.length)) await finish(job);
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
        kick(heavy() ? (measured ? 70 : 35) : elapsed > 25 || gate.waiting ? 12 : 0);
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
      if ((!cache.has(where) && !hints?.size) || !policy.mayRead(where) || heavy()) return;
      const stamp = signature(stat, mountOf(where));
      const hit = cached(where, stamp);
      if (hit) return { folderInfo: answered(hit.info, hit.expires), folderExpiresAt: hit.expires, folderMeasuredAt: now() };
      const old = cache.get(where)?.info.bytes ?? hints?.get(where, stamp);
      if (old !== undefined) return { folderEstimate: old };
    },
    info(value, { owner = null, id = null, priority = 0 } = {}) {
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
        job = { asked, waiters: new Set(), out: empty(), work: [], seen: new Set(), candidates: new Map(), walked: 0, activeMs: 0, last: tick };
        jobs.add(job);
        byPath.set(asked, job);
      }
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      const request = { job, owner: owner?.key, id, priority, resolve, reject, promise };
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
      for (const [key, record] of cache) if (where === null || related(where, key)) {
        hints?.forget(key, record.stamp);
        cache.delete(key);
      }
      for (const job of jobs) if (job.root && (where === null || related(where, job.root.where))) job.changed = true;
    },
  };
}
module.exports = { createFolderInfo };
