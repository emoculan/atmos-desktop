/** The host interleaves work in small slices with bounded disk concurrency.
 * Send a bounded set of requests and reserve a place for the current selection.
 * The request id belongs to this window, never to a path or a recycled row.
 */
const FRESH_MS = 15000;

let nextId = 0;

export function createFolderSizes({ read, control, changed, maxRequests = 6, idle = () => {}, now = Date.now }) {
  const running = new Map();
  let waiting = new Map();

  // "asked" is fixed for a user action, including any redraws and later batches.
  const needs = (item, asked = null) => item.kind === 'folder' && (item.folderInfo === undefined ||
    (asked !== null && asked >= item.folderExpiresAt));

  function make(spec) {
    let resolve;
    const done = new Promise(finish => { resolve = finish; });
    const job = { ...spec, id: ++nextId, priority: spec.priority ?? 0, done, resolve };
    const { item } = job;
    const old = item.folderInfo;
    if (old && !old.capped && !old.unreadable) item.folderEstimate = old.bytes;
    delete item.folderInfo;
    item.folderPending = true;
    changed(job, false);
    return job;
  }
  async function signal(job, priority) {
    if (!control || !job.sent) return;
    try { await control(job.id, priority); } catch { /* The window may already be closing. */ }
  }
  function prioritize(job, priority) {
    if (priority === job.priority) return;
    job.priority = priority;
    signal(job, priority);
  }
  function finish(job, info, measured) {
    const { item } = job;
    const valid = job.valid();
    if (valid && measured) {
      item.folderInfo = info ?? null;
      item.folderMeasuredAt = now();
      const ttl = info?.freshForMs;
      item.folderExpiresAt = item.folderMeasuredAt + (Number.isFinite(ttl) ? Math.max(1, Math.min(ttl, FRESH_MS)) : FRESH_MS);
    }
    delete item.folderEstimate;
    delete item.folderLowerBound;
    item.folderPending = false;
    if (valid) changed(job, measured);
    job.resolve(valid && measured ? item.folderInfo : null);
  }
  function cancel(job) {
    if (running.has(job.item)) {
      if (!control) return; // A single legacy reader must finish before another can start.
      running.delete(job.item);
      signal(job, -1);
    }
    waiting.delete(job.item);
    finish(job, null, false);
  }
  async function run(job) {
    let info = null;
    job.sent = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        info = await read(job.path, job.id, job.priority);
        break;
      } catch (error) {
        // A write during a long walk can invalidate the snapshot. Retry a
        // still-visible row once, with a fresh id to discard late progress.
        if (attempt || (error?.code ?? error?.message) !== 'ECHANGED' || running.get(job.item) !== job || !job.valid()) break;
        job.id = ++nextId;
        delete job.item.folderLowerBound;
        delete job.item.folderEstimate;
        changed(job, false);
      }
    }
    if (running.get(job.item) !== job) return;
    running.delete(job.item);
    finish(job, info, true);
    pump();
    if (!running.size && !waiting.size) idle();
  }
  const byPriority = (a, b) => b[1].priority - a[1].priority;
  function pump() {
    while (waiting.size) {
      const job = waiting.values().next().value;
      if (!control && running.size) break;
      if (running.size >= maxRequests - 1 && job.priority < 2) break;
      if (running.size === maxRequests) {
        // Focus changed twice before any reply. Requeue the newest low-priority request
        // with a new identity, so its old reply cannot overwrite the new measurement.
        let back;
        for (const other of running.values()) {
          if (other.priority < job.priority && (!back || other.priority <= back.priority)) back = other;
        }
        if (!back) break;
        running.delete(back.item);
        signal(back, -1);
        if (back.item.folderLowerBound !== undefined) {
          delete back.item.folderLowerBound;
          changed(back, false);
        }
        waiting.set(back.item, { ...back, id: ++nextId, sent: false });
        if (back.priority) waiting = new Map([...waiting].sort(byPriority));
      }
      waiting.delete(job.item);
      if (!job.valid()) { finish(job, null, false); continue; }
      running.set(job.item, job);
      void run(job);
    }
  }
  function retain(keep) {
    for (const jobs of [waiting, running]) {
      for (const job of jobs.values()) if (!job.valid() || (!job.urgent && !keep(job))) cancel(job);
    }
  }
  return {
    needs, retain,
    progress(id, bytes) {
      if (!Number.isSafeInteger(bytes) || bytes <= 0) return;
      for (const job of running.values()) {
        if (job.id !== id || !job.valid()) continue;
        const { item } = job;
        if (item.total == null && item.folderEstimate == null) {
          item.folderLowerBound = bytes;
          changed(job, false);
        }
        return;
      }
    },
    want(specs) {
      const wanted = new Set(specs.map(spec => spec.item));
      retain(job => wanted.has(job.item));
      const next = new Map([...waiting].filter(([, job]) => job.urgent));
      for (const spec of specs) {
        const { item } = spec;
        if (!needs(item, spec.asked) || next.has(item) || !spec.valid()) continue;
        const job = running.get(item) || waiting.get(item) || make(spec);
        if (!job.urgent) prioritize(job, spec.priority ?? 0);
        if (!running.has(item)) next.set(item, job);
      }
      waiting = new Map([...next].sort(byPriority));
      pump();
    },
    /** Quick look joins an in-flight read and promotes it to the front. */
    info(spec) {
      const { item } = spec;
      if (!needs(item, now())) return Promise.resolve(item.folderInfo);
      const job = running.get(item) || waiting.get(item) || make(spec);
      job.urgent = true;
      prioritize(job, 2);
      if (!running.has(item)) {
        waiting.delete(item);
        waiting = new Map([[item, job], ...waiting]);
        pump();
      }
      return job.done;
    },
  };
}
