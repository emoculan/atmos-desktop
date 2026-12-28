'use strict';
// One scheduler in a Files worker. The command is a fixed part of the
// package, never a PATH lookup, renderer setting or runtime compilation.
const { spawn } = require('node:child_process');
const { createScanBudget } = require('./files-folder-load.cjs');
const P = require('./files-paths.cjs');
const { signature } = require('./files-folder-info.cjs');
const helper = require('node:path').join(__dirname, 'atmos-folder-scan');
const changed = () => Object.assign(new Error('Folder changed'), { code: 'ECHANGED' });
const timedOut = () => Object.assign(new Error('Folder timed out'), { code: 'ETIMEDOUT' });

function relativeName(hex, direct) {
  if (!/^(?:[a-f0-9]{2})+$/.test(hex) || hex.length > (direct ? 510 : 2048)) return null;
  const name = P.fromBuffer(Buffer.from(hex, 'hex'));
  if (name.includes('\0') || (direct && name.includes('/')) ||
      name.split('/').some(part => !part || part === '.' || part === '..' || part.length > 255)) return null;
  return name;
}

// Only a successful exit with a final root record can populate the cache.
// The shared JS walker takes over for unsupported kernels or malformed output.
function decode(text, job) {
  const records = new Map(), watches = [];
  let result;
  const expires = job.started + 15000;
  const freshForMs = Math.max(0, expires - Date.now());
  for (const line of text.split('\n')) {
    if (!line) continue;
    if (result) return null;
    const [tag, ...fields] = line.split(' ');
    const values = fields.map(Number);
    if (values.some(n => !Number.isSafeInteger(n))) return null;
    if (tag === 'P' && values.length === 1 && values[0] >= 0) continue;
    if (tag === 'L' && values.length === 4 && values.every(n => n >= 0)) {
      const [items, files, folders, bytes] = values;
      result = { info: { items, files, folders, bytes, capped: true, unreadable: 0 } };
      continue;
    }
    if (tag[0] === 'W' && !values.length && watches.length < 32) {
      const name = relativeName(tag.slice(1), false);
      if (!name) return null;
      watches.push(job.where + '/' + name);
      continue;
    }
    const root = tag === 'R';
    if (!root && (tag[0] !== 'C' || records.size >= 64)) return null;
    const name = root ? '' : relativeName(tag.slice(1), true);
    if (name === null || values.length !== 12 || values.slice(7).some(n => n < 0)) return null;
    const [dev, ino, ms, mn, cs, cn, mode, items, files, folders, bytes, unreadable] = values;
    const stamp = signature({ dev, ino, mode, mtimeMs: ms * 1000 + mn / 1e6, ctimeMs: cs * 1000 + cn / 1e6 }, job.mount);
    const info = { items, files, folders, bytes, unreadable, capped: false };
    const path = root ? job.where : job.where + '/' + name;
    if (!unreadable) records.set(path, { stamp, info, expires });
    if (root) {
      if (job.stamp && stamp !== job.stamp) throw changed();
      result = { info: { ...info, freshForMs } };
      if (!unreadable && freshForMs) {
        result.records = records;
        result.watches = watches.concat([...records.keys()]);
      }
    }
  }
  return result || null;
}

function createNativeScans({ command = helper, budget = createScanBudget(), launch = spawn, timeout = 30000 } = {}) {
  const jobs = new Map();
  let busy = false, disabled = false;
  let poll, slots;

  function sample() {
    const next = budget.sample(busy);
    if (next === slots) return;
    slots = next;
    schedule();
  }

  function stopPolling() {
    clearInterval(poll);
    poll = null;
    budget.idle();
  }

  function terminate(job) {
    if (job.reaping) return;
    // An uninterruptible kernel request may survive SIGKILL. Reserve its
    // slot, but fail blocked callers rather than queueing behind it forever.
    job.reaping = setTimeout(() => {
      job.stalled = true;
      schedule();
    }, Math.min(timeout, 1000));
    job.child.kill('SIGKILL');
  }

  // No deadline while queued or paused. A stuck helper must not tear down
  // the shared worker or cancel unrelated scans.
  function arm(job) {
    job.resumed = performance.now();
    job.timer = setTimeout(() => {
      job.expired = true;
      job.reject(timedOut());
      terminate(job);
    }, job.remaining);
  }
  function disarm(job) {
    if (!job.timer) return;
    clearTimeout(job.timer);
    job.timer = null;
    job.remaining = Math.max(1, job.remaining - (performance.now() - job.resumed));
  }

  function start(job) {
    let output = '', failed = false, reported = false;
    job.started = Date.now();
    let child;
    try {
      child = launch(command, [], { cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      disabled = true;
      jobs.delete(job.id);
      job.resolve(null);
      queueMicrotask(schedule);
      return;
    }
    job.child = child;
    arm(job);
    child.on('error', () => { failed = disabled = true; });
    child.stdin.on('error', () => { failed = true; });
    child.stdout.on('error', () => { failed = true; });
    child.stdout.setEncoding('ascii');
    child.stdout.on('data', chunk => {
      if (failed || job.stopped || job.preempted || job.expired) return;
      if (output.length + chunk.length > 128 * 1024) {
        failed = true;
        terminate(job);
        return;
      }
      output += chunk;
      if (!reported) {
        const partial = /(?:^|\n)P (\d+)\n/.exec(output);
        if (partial && Number.isSafeInteger(Number(partial[1]))) {
          reported = true;
          job.progress(Number(partial[1]));
        }
      }
    });
    child.on('close', code => {
      disarm(job);
      clearTimeout(job.reaping);
      job.reaping = null;
      if (job.preempted && !job.stopped) {
        job.preempted = job.paused = false;
        job.child = null;
        schedule();
        return;
      }
      jobs.delete(job.id);
      if (code === 3) disabled = true; // openat2 not available here.
      try {
        if (job.stopped) job.resolve({ info: null });
        else if (job.expired) { /* Already rejected. The slot is now free. */ }
        else if (code === 2) job.reject(changed());
        else job.resolve(!failed && code === 0 ? decode(output, job) : null);
      } catch (error) { job.reject(error); }
      schedule();
    });
    child.stdin.end(P.fsPath(job.where));
  }

  function schedule() {
    if (!jobs.size) { stopPolling(); return; }
    const all = [...jobs.values()];
    const live = all.filter(job => job.child);
    if (live.some(job => job.stalled)) {
      for (const job of all) if (!job.child || job.paused) {
        job.reject(timedOut());
        stop(job);
      }
      return;
    }
    if (disabled) for (const job of all) {
      if (!job.child) { jobs.delete(job.id); job.resolve(null); }
    }
    if (!jobs.size) { stopPolling(); return; }
    const ranked = all.filter(job => jobs.has(job.id) && !job.stopped && !job.expired && !job.preempted)
      .sort((a, b) => b.priority - a.priority || Number(!!b.child) - Number(!!a.child));
    const active = ranked.slice(0, Math.max(0, slots - (jobs.size - ranked.length)));
    for (const job of ranked) {
      if (!job.child) continue;
      const pause = !active.includes(job);
      if (!!job.paused !== pause) {
        if (pause) disarm(job);
        else arm(job);
        job.child.kill(pause ? 'SIGSTOP' : 'SIGCONT');
        job.paused = pause;
      }
    }
    for (const next of active) {
      if (next.child) continue;
      if (live.length >= 4) {
        // Even paused children count against the hard cap. Requeue one
        // lower-priority walk once it has actually exited.
        if (ranked.length === jobs.size) {
          const victim = ranked.findLast(job => job.paused && job.priority < next.priority);
          if (victim) {
            victim.preempted = true;
            terminate(victim);
          }
        }
        break;
      }
      if (disabled) break;
      start(next);
      if (next.child) live.push(next);
    }
  }

  function stop(job) {
    if (job.stopped) return;
    job.stopped = true;
    disarm(job);
    if (job.child) terminate(job);
    else { jobs.delete(job.id); job.resolve({ info: null }); }
  }
  return {
    run(id, where, mount, stamp, priority, progress) {
      if (disabled || where === '/') return null;
      if (!poll) {
        slots = budget.sample(busy);
        poll = setInterval(sample, 125);
      }
      return new Promise((resolve, reject) => {
        jobs.set(id, { id, where, mount, stamp, priority, progress, resolve, reject, remaining: timeout });
        schedule();
      });
    },
    control(id, priority) {
      const job = jobs.get(id);
      if (!job) return false;
      if (priority < 0) stop(job);
      else job.priority = priority;
      schedule();
      return true;
    },
    setBusy(value) {
      busy = value;
      if (poll) sample();
    },
    async close() {
      disabled = true;
      stopPolling();
      const exits = [];
      for (const job of jobs.values()) {
        if (job.child) exits.push(new Promise(resolve => job.child.once('close', resolve)));
        stop(job);
      }
      await Promise.all(exits);
    },
    invalidate(path) {
      for (const job of jobs.values()) {
        if (!path || P.isInside(path, job.where) || P.isInside(job.where, path)) stop(job);
      }
      schedule();
    },
  };
}

module.exports = { createNativeScans, helper };
