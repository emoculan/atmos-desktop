'use strict';
// Read Linux counters only from the scheduler's worker thread, while it has work.
const { readFileSync } = require('node:fs');
const { availableParallelism, loadavg } = require('node:os');

function snapshot(read, at) {
  function file(name) {
    try { return read(name, 'utf8'); } catch { return ''; }
  }
  function pressure(kind) {
    const line = file('/proc/pressure/' + kind).match(/^some avg10=([\d.]+).* total=(\d+)$/m);
    if (!line || !Number.isFinite(+line[1]) || !Number.isSafeInteger(+line[2])) return null;
    return { recent: +line[1] / 100, total: +line[2] };
  }
  const line = file('/proc/stat').split('\n', 1)[0].trim().split(/\s+/);
  // Guest ticks are already included in user and nice time.
  const ticks = line.slice(1, 9).map(Number);
  const valid = line[0] === 'cpu' && ticks.length === 8 && ticks.every(n => Number.isSafeInteger(n) && n >= 0);
  const times = valid ? { sum: ticks.reduce((a, b) => a + b), idle: ticks[3], wait: ticks[4] } : null;
  return { at, times, cpu: pressure('cpu'), io: pressure('io') };
}

function pressure(now, before, ms) {
  if (!now) return 0;
  // PSI totals are microseconds. A busy disk need not lift avg10 immediately.
  const fraction = before && ms > 0 ? (now.total - before.total) / (ms * 1000) : 0;
  return Math.max(now.recent, fraction);
}

function capacity(current, previous, cpus, load) {
  const ms = current.at - previous?.at;
  const cpu = pressure(current.cpu, previous?.cpu, ms);
  const io = pressure(current.io, previous?.io, ms);
  const a = previous?.times, b = current.times;
  const total = a && b && b.sum - a.sum;
  const sampled = total > 0 && b.idle >= a.idle && b.wait >= a.wait;
  const wait = sampled ? (b.wait - a.wait) / total : 0;
  const use = sampled ? 1 - (b.idle - a.idle) / total - wait : load()[0] / cpus;
  if (cpus < 2 || use >= 0.90 || wait >= 0.20 || cpu >= 0.50 || io >= 0.20) return 1;
  // Reserve CPU headroom for the foreground and avoid four workers feeding
  // back into their own load threshold on low-core machines.
  if (cpus < 8 || !current.cpu || !current.io || !b || use >= 0.55 ||
      wait >= 0.05 || cpu >= 0.12 || io >= 0.04) return 2;
  return 4;
}

function createScanBudget({ cpus = availableParallelism(), load = loadavg, read = readFileSync,
                           now = () => performance.now() } = {}) {
  let previous, limit, pending, since;
  return {
    sample(busy) {
      const at = now();
      const current = busy ? null : snapshot(read, at);
      const target = busy ? 1 : capacity(current, previous, cpus, load);
      previous = current;
      if (!limit || target <= limit) {
        pending = null;
        limit = target;
      } else if (pending !== target) {
        pending = target;
        since = at;
      } else if (at - since >= 500) {
        pending = null;
        limit = target;
      }
      return limit;
    },
    idle() {
      // Never treat a gap between batches as a sequence of idle samples.
      previous = pending = null;
    },
  };
}

module.exports = { createScanBudget };
