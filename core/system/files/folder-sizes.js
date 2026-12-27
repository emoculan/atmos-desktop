/** A window's bounded folder measurements. Only the latest wanted rows and choice are queued.
 * A walk shares the host's disk gate with listings, and an explicit quick look joins an existing read.
 * A fresh user request can renew a measurement (including a failure) after a short cache lifetime.
 */
const FRESH_MS = 15000;

export function createFolderSizes({ read, changed, idle = () => {}, now = Date.now }) {
  let waiting = new Map();
  let running = null;

  // "asked" is the time of a user request, kept fixed for redraws and additional batches.
  const needs = (item, asked = null) => item.kind === 'folder' && (item.folderInfo === undefined ||
    (asked !== null && asked - item.folderMeasuredAt >= FRESH_MS));
  function pending(job, on) {
    if (!!job.item.folderPending === on) return;
    job.item.folderPending = on;
    if (job.valid()) changed(job, false);
  }
  function make(spec) {
    let resolve;
    const done = new Promise(finish => { resolve = finish; });
    return { ...spec, done, resolve, urgent: false };
  }
  function startPending(job) {
    // An expired size is no longer a complete measurement while the new one is requested.
    delete job.item.folderInfo;
    pending(job, true);
  }
  function pump() {
    while (!running && waiting.size) {
      const job = waiting.values().next().value;
      waiting.delete(job.item);
      if (!job.valid()) { pending(job, false); job.resolve(null); continue; }
      running = job;
      Promise.resolve().then(() => job.valid() ? read(job.path) : null).catch(() => null).then(info => {
        running = null;
        const valid = job.valid();
        if (valid) {
          job.item.folderInfo = info ?? null;
          job.item.folderMeasuredAt = now();
        }
        pending(job, false);
        if (valid) changed(job, true);
        job.resolve(valid ? job.item.folderInfo : null);
        pump();
        if (!running && !waiting.size) idle();
      });
    }
  }
  return {
    needs,
    /** Specs have an item, its path, the user's request time (if renewing), and a validity predicate. */
    want(specs) {
      const next = new Map([...waiting].filter(([, job]) => job.urgent));
      for (const spec of specs) {
        const { item } = spec;
        if (!needs(item, spec.asked) || running?.item === item || next.has(item) || !spec.valid()) continue;
        const job = waiting.get(item) || make(spec);
        next.set(item, job);
        startPending(job);
      }
      for (const [item, job] of waiting) if (!next.has(item)) { pending(job, false); job.resolve(null); }
      waiting = next;
      pump();
    },
    /** An explicit quick look gets priority without duplicating an in-flight read. */
    info(spec) {
      const { item } = spec;
      if (!needs(item, now())) return Promise.resolve(item.folderInfo);
      if (running?.item === item) return running.done;
      const job = waiting.get(item) || make(spec);
      job.urgent = true;
      waiting.delete(item);
      waiting = new Map([[item, job], ...waiting]);
      startPending(job);
      pump();
      return job.done;
    },
  };
}
