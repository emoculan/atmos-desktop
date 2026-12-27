'use strict';
// node compare.cjs <baseline app root> [candidate app root] [rounds] [--with-copy]
// Each root contains core/system/files. Run on Linux with a writable user cache directory.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { performance } = require('node:perf_hooks');
const { setImmediate: flush } = require('node:timers/promises');

const N = 48, PER = 96, SMALL = 12;
const project = 'a-project';
const parts = Array.from({length: N}, (_, i) => 'part-' + i);
const small = Array.from({length: SMALL}, (_, i) => 'small-' + i);
function plant(home) {
  for (const name of ['.config/atmos', '.cache/thumbnails', ...small, ...parts.map(p => project + '/' + p)]) {
    fs.mkdirSync(path.join(home, name), {recursive: true});
  }
  for (const p of parts) {
    for (let i = 0; i < PER; i++) fs.writeFileSync(path.join(home, project, p, 'n' + i), '12345678');
  }
  for (const d of small) for (let i = 0; i < 4; i++) fs.writeFileSync(path.join(home, d, 'n' + i), '12345678');
}
function io() {
  const fields = fs.readFileSync('/proc/self/io', 'utf8').trim().split('\n');
  return Object.fromEntries(fields.map(s => s.split(': ')).map(([k,v]) => [k, Number(v)]));
}
const round = n => +n.toFixed(3);
async function measure(app, home, copying) {
  const base = path.resolve(app, 'core/system/files');
  const { createFilesHost } = require(path.join(base, 'host/files-host.cjs'));
  const { createFolderSizes } = await import(pathToFileURL(path.join(base, 'folder-sizes.js')));
  const counts = { lstat: 0, opendir: 0, dirRead: 0, realpath: 0 };
  const ops = { ...fs.promises };
  for (const key of ['lstat', 'opendir', 'realpath']) {
    ops[key] = (...args) => {
      counts[key]++;
      const p = fs.promises[key](...args);
      if (key !== 'opendir') return p;
      return p.then(dir => {
        const read = dir.read.bind(dir);
        dir.read = (...rest) => { counts.dirRead++; return read(...rest); };
        return dir;
      });
    };
  }
  const host = createFilesHost({
    fs: { ...fs, promises: ops }, spawn, procIo: () => null, home,
    user: os.userInfo().username, uid: process.getuid(),
    userData: path.join(home, '.config/atmos'), thumbnails: path.join(home, '.cache/thumbnails'),
    dataHome: path.join(home, '.local/share'), configHome: path.join(home, '.config'),
  });
  // Warm up module initialization, policies and filesystem wrappers outside the timed region.
  await host.list(home, () => {});
  await host.folderInfo(path.join(home, '.config'));
  let ownerKey = 1;
  async function visit(label, paths, bytes, pick = false) {
    const owner = { key: ownerKey++ };
    const jobs = paths.map(name => ({
      item: { name, kind: 'folder' }, path: path.join(home, name), priority: 1, valid: () => true
    }));
    let done, first, firstSmall, firstPick, pickedAt, finished = 0;
    const complete = new Promise(resolve => { done = resolve; });
    const meter = createFolderSizes({
      read: (p, id, priority) => host.folderInfo(p, {owner, id, priority}),
      control: (id, priority) => host.controlFolderInfo(owner, id, priority),
      changed: (job, measured) => {
        if (!measured) return;
        const t = performance.now();
        first ??= t;
        if (job.item.name !== project) firstSmall ??= t;
        if (job.item === jobs.at(-1).item) firstPick = t;
        if (++finished === jobs.length) done();
      }
    });
    const dest = copying && fs.mkdtempSync(path.join(home, 'dest-'));
    const transfer = copying && await host.plan(owner, [path.join(home, 'copy-source')], dest, 'copy');
    await flush();
    const startIO = io(), counters = { ...counts }, cpu = process.cpuUsage(), start = performance.now();
    meter.want(jobs);
    if (pick) {
      // A small row becomes selected while a much larger folder is still in progress.
      await flush();
      pickedAt = performance.now();
      meter.want([{ ...jobs.at(-1), priority: 2 }, ...jobs.slice(0,-1)]);
    }
    const timeout = setTimeout(() => { throw Error('timeout ' + label); }, 12000);
    let copyMs;
    if (copying) {
      await flush();
      const transferStarted = performance.now();
      const results = await host.paste(owner, transfer.id, {}, () => {});
      copyMs = round(performance.now() - transferStarted);
      assert.deepEqual(results.map(r => r.ok), [true]);
    }
    await complete;
    clearTimeout(timeout);
    const elapsedMs = round(performance.now() - start), used = process.cpuUsage(cpu), endIO = io();
    if (copying) {
      const copied = path.join(dest, 'copy-source');
      assert.equal(fs.readdirSync(copied).length, 96);
      for (let i = 0; i < 96; i++) assert.equal(fs.statSync(path.join(copied, 'n' + i)).size, 8192);
      fs.rmSync(dest, {recursive:true,force:true});
    }
    const measured = jobs.map(({item}) => item.folderInfo);
    assert.ok(measured.every(m => m && !m.capped && !m.unreadable), label);
    assert.equal(measured.reduce((sum,m) => sum+m.bytes, 0), bytes, label);
    host.closeOwner(owner);
    const delta = Object.fromEntries(Object.entries(counts).map(([k,v]) => [k, v - counters[k]]));
    return { label, copyMs, firstMs: round(first-start), smallMs: round(firstSmall-start),
      ...(pick && { selectedMs: round(firstPick-pickedAt) }), elapsedMs, bytes,
      cpuMs: round((used.user+used.system)/1000), userMs: used.user/1000, systemMs: used.system/1000,
      ...delta, metadataOps: Object.values(delta).reduce((a,b)=>a+b,0),
      diskReadBytes: endIO.read_bytes-startIO.read_bytes, diskWriteBytes: endIO.write_bytes-startIO.write_bytes,
      syscr: endIO.syscr-startIO.syscr, rchar: endIO.rchar-startIO.rchar };
  }
  const roots = [project, ...small], total = N*PER*8 + SMALL*4*8;
  if (copying) return [await visit('copy', roots, total)];
  return [
    await visit('first', roots, total, true),
    await visit('reopen', roots, total),
    await visit('children', parts.slice(0,16).map(p => project + '/' + p), 16*PER*8),
  ];
}
function run() {
  const [before,after,rounds='7'] = process.argv.slice(2);
  assert.ok(before && Number.isInteger(+rounds) && +rounds > 0);
  const copying = process.argv.includes('--with-copy');
  const dir = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  const home = fs.mkdtempSync(path.join(dir, 'atmos-files-bench-'));
  try {
    plant(home);
    if (copying) {
      const src = path.join(home, 'copy-source');
      fs.mkdirSync(src);
      for (let i = 0; i < 96; i++) fs.writeFileSync(path.join(src, 'n' + i), Buffer.alloc(8192, i));
    }
    const records = [];
    for (let n=0; n<Number(rounds); n++) {
      const pair = after ? [['before', before],['after', after]] : [['before',before]];
      if (n % 2) pair.reverse();
      for (const [version,app] of pair) {
        const result = spawnSync(process.execPath, [__filename,'--measure',path.resolve(app),home, String(copying)], {encoding:'utf8',timeout:45000});
        if (result.status !== 0) throw Error(result.stderr || String(result.error));
        for (const data of JSON.parse(result.stdout)) {
          records.push({version,round:n+1,...data});
          console.log(JSON.stringify(records.at(-1)));
        }
      }
    }
    for (const version of new Set(records.map(r=>r.version))) {
      for (const label of copying ? ['copy'] : ['first','reopen','children']) {
        const group = records.filter(r=>r.version===version && r.label===label);
        const medians = {version,label, samples:group.length};
        for (const key of Object.keys(group[0])) {
          if (['version','round','label'].includes(key)) continue;
          const values = group.map(r=>r[key]).sort((a,b)=>a-b);
          medians[key] = values[Math.floor(values.length/2)];
        }
        console.log(JSON.stringify({medians}));
      }
    }
  } finally { fs.rmSync(home,{recursive:true,force:true}); }
}
if (process.argv[2] === '--measure') {
  measure(process.argv[3],process.argv[4],process.argv[5]==='true').then(rows => console.log(JSON.stringify(rows))).catch(e => {console.error(e);process.exitCode=1;});
} else run();
