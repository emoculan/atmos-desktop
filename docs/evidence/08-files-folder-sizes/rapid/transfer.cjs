'use strict';
// node transfer.cjs BEFORE AFTER 7. CPU includes worker threads but excludes cp.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');

async function one(source, home) {
  const { createFilesHost } = require(path.resolve(source, 'core/system/files/host/files-host.cjs'));
  const host = createFilesHost({
    fs, spawn, procIo: () => null, home, fastFolders: true, user: os.userInfo().username, uid: process.getuid(),
    userData: home + '/.config/atmos', thumbnails: home + '/.cache/thumbnails',
    dataHome: home + '/.local/share', configHome: home + '/.config',
  });
  const owner = { key: 1 }, dest = fs.mkdtempSync(home + '/dest-');
  try {
    await host.list(home, () => {});
    const plan = await host.plan(owner, [home + '/source'], dest, 'copy');
    const io = () => Object.fromEntries(fs.readFileSync('/proc/self/io', 'utf8').trim().split('\n').map(s => s.split(': ')));
    const before = io(), cpu = process.cpuUsage(), start = performance.now();
    const tasks = ['one', 'two'].map(name => host.folderInfo(home + '/' + name));
    await wait(6);
    const copy = performance.now();
    const transfer = host.paste(owner, plan.id, {}, () => {});
    await wait(2);
    tasks.push(host.folderInfo(home + '/small'));
    const result = await transfer;
    const copyMs = performance.now() - copy;
    assert.deepEqual(result.map(r => r.ok), [true]);
    const measured = await Promise.all(tasks);
    const allMs = performance.now() - start, usage = process.cpuUsage(cpu), after = io();
    assert.deepEqual(measured.map(r => r.bytes), [32768, 32768, 8]);
    assert.ok(measured.every(r => !r.capped && !r.unreadable));
    const files = fs.readdirSync(dest + '/source');
    assert.equal(files.length, 384);
    for (const name of files) assert.equal(fs.statSync(dest + '/source/' + name).size, 32768);
    console.log(JSON.stringify({ copyMs, allMs, cpuMs: (usage.user + usage.system) / 1000,
      readBytes: after.read_bytes - before.read_bytes, writeBytes: after.write_bytes - before.write_bytes }));
  } finally {
    host.closeOwner(owner);
    await host.stopFolderWorkers?.();
    fs.rmSync(dest, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--one') {
  one(process.argv[3], process.argv[4]).catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const [, , before, after, rounds = '7'] = process.argv;
  assert.ok(before && after);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'files-copy-'));
  try {
    for (const [name, count] of [['one', 4096], ['two', 4096], ['small', 1], ['source', 384]]) {
      fs.mkdirSync(home + '/' + name);
      for (let i = 0; i < count; i++) fs.writeFileSync(home + '/' + name + '/' + i, Buffer.alloc(name === 'source' ? 32768 : 8, i));
    }
    for (let i = 1; i <= Number(rounds); i++) {
      const pair = Object.entries({ before, after });
      if (i % 2 === 0) pair.reverse();
      for (const [variant, source] of pair) {
        const run = spawnSync(process.execPath, [__filename, '--one', source, home], { encoding: 'utf8', timeout: 25000 });
        assert.equal(run.status, 0, run.stderr || String(run.error));
        console.log(JSON.stringify({ round: i, variant, ...JSON.parse(run.stdout) }));
      }
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}
