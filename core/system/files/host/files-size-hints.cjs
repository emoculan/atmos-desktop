'use strict';
// Last complete totals for the first paint only. A directory timestamp cannot
// detect an in-place edit to a descendant. Never return these as measurements.
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const LIMIT = 512;
const DAY = 86400000;
const MAX_FILE = 96 * 1024;
const keyOf = (where, stamp) => createHash('sha256').update(where, 'latin1').update('\0').update(stamp).digest('hex');

function createSizeHints(dir, { fs = require('node:fs'), now = Date.now, gate } = {}) {
  const file = path.join(dir, 'folder-sizes-v1.json');
  const io = fs.promises;
  const rows = new Map();
  let timer, writing, dirty = false, generation = 0;
  const privateDir = async () => {
    const stat = await io.lstat(dir);
    return stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o022);
  };
  // Hold one shared slot for the entire transaction, including handle I/O.
  // No caller waits for a hint to list a folder.
  const gated = work => gate ? gate.run(work, { toEnd: true }) : work();
  const ready = gated(async () => {
    if (!await privateDir()) return;
    const fd = await io.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.uid !== process.getuid() || stat.size > MAX_FILE || (stat.mode & 0o077)) return;
      const buf = Buffer.alloc(stat.size);
      if ((await fd.read(buf, 0, buf.length, 0)).bytesRead !== buf.length) return;
      const data = JSON.parse(buf.toString());
      if (generation || !Array.isArray(data) || data.length > LIMIT) return;
      const time = now();
      for (const row of data) {
        if (!Array.isArray(row) || row.length !== 3) continue;
        const [key, bytes, at] = row;
        if (typeof key === 'string' && /^[a-f0-9]{64}$/.test(key) && Number.isSafeInteger(bytes) && bytes >= 0 &&
          Number.isSafeInteger(at) && at <= time && at > time - DAY) rows.set(key, row);
      }
    } finally { await fd.close(); }
  }).catch(() => {}); // Missing or damaged cache: list and measure normally.

  async function save() {
    await io.mkdir(dir, { recursive: true, mode: 0o700 });
    if (!await privateDir()) return;
    const tmp = file + '.' + randomUUID();
    const fd = await io.open(tmp, 'wx', 0o600);
    try {
      try { await fd.writeFile(JSON.stringify([...rows.values()])); }
      finally { await fd.close(); }
      await io.rename(tmp, file);
    }
    catch (error) { await io.unlink(tmp).catch(() => {}); throw error; }
  }
  function flush() {
    clearTimeout(timer);
    timer = null;
    // Reserve the next turn before yielding, including during initial load.
    writing = (writing || ready).then(() => {
      if (!dirty) return;
      dirty = false;
      return gated(save);
    }).catch(() => {});
    return writing;
  }
  function schedule() {
    dirty = true;
    timer ??= setTimeout(flush, 250).unref();
  }
  return {
    ready, flush,
    get size() { return rows.size; },
    get(where, stamp) {
      if (!rows.size) return;
      const row = rows.get(keyOf(where, stamp));
      if (row && now() - row[2] < DAY) return row[1];
    },
    put(where, stamp, bytes) {
      if (!Number.isSafeInteger(bytes) || bytes < 0) return;
      const key = keyOf(where, stamp), row = rows.get(key);
      if (row && row[1] === bytes && now() - row[2] < DAY / 2) return;
      generation++;
      rows.delete(key);
      rows.set(key, [key, bytes, now()]);
      if (rows.size > LIMIT) rows.delete(rows.keys().next().value);
      schedule();
    },
    forget(where, stamp) {
      if (rows.size && rows.delete(keyOf(where, stamp))) schedule();
    },
  };
}
module.exports = { createSizeHints };
