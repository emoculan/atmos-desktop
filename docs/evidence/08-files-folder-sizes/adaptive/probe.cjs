'use strict';
// node probe.cjs <candidate resources/app>. Inject pressure readings, then
// verify kernel process states and exact totals using real Linux helpers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { PassThrough } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const host = path.resolve(process.argv[2], 'core/system/files/host');
const { createNativeScans } = require(path.join(host, 'files-folder-native.cjs'));
const { createScanBudget } = require(path.join(host, 'files-folder-load.cjs'));
const { fromBuffer } = require(path.join(host, 'files-paths.cjs'));

async function main() {
  let pressure = 0, idle = 1000;
  const budget = createScanBudget({
    cpus: 16, load: () => [0],
    read(file) {
      if (file === '/proc/stat') return 'cpu 100 0 0 ' + (idle += 100) + ' 0 0 0 0';
      return 'some avg10=' + (file.endsWith('/io') ? pressure : 0) + ' avg60=0.00 avg300=0.00 total=0';
    },
  });
  const helpers = [];
  const scans = createNativeScans({ budget, launch(...args) {
    const child = spawn(...args);
    // Hold input until all transitions are observed. A small fixture cannot
    // finish prematurely, and the probe does not need to saturate the disk.
    const input = child.stdin;
    const hold = child.stdin = new PassThrough();
    helpers.push({ child, release: () => hold.pipe(input) });
    return child;
  } });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adaptive-scan-'));
  const active = () => helpers.filter(({ child }) => {
    const state = fs.readFileSync('/proc/' + child.pid + '/stat', 'utf8').split(') ')[1][0];
    assert.ok(['R', 'S', 'D', 'T'].includes(state));
    return state !== 'T';
  }).length;
  const check = async (count, label) => {
    const start = performance.now();
    while (active() !== count && performance.now() - start < 1800) await delay(10);
    assert.equal(active(), count);
    assert.equal(helpers.length, 4);
    console.log('PASS', label, count, 'active of four original processes');
  };
  try {
    const results = Array.from({ length: 4 }, (_, i) => {
      const dir = path.join(root, String(i));
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'data'), Buffer.alloc(i + 1));
      return scans.run(i, fromBuffer(Buffer.from(dir)), '/', null, 0, assert.fail);
    });
    await delay(40);
    await check(4, 'idle');
    pressure = 8;
    await check(2, 'moderate I/O pressure');
    pressure = 40;
    await check(1, 'critical I/O pressure');
    scans.setBusy(true);
    pressure = 0;
    await delay(600);
    await check(1, 'transfer overrides idle');
    scans.setBusy(false);
    await delay(250);
    assert.equal(active(), 1);
    await check(4, 'recovery');
    for (const helper of helpers) helper.release();
    assert.deepEqual((await Promise.all(results)).map(r => r.info.bytes), [1, 2, 3, 4]);
    console.log('PASS original helpers completed with exact totals');
  } finally {
    await scans.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
