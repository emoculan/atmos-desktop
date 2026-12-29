'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createScanBudget } = require('./files-folder-load.cjs');

function meter(cpus = 16, load = 0) {
  let at = 0, user = 1000, idle = 5000, wait = 0, cpu = 0, io = 0;
  const files = {};
  const budget = createScanBudget({
    cpus, now: () => at, load: () => [load],
    read(file) {
      if (!(file in files)) throw Error('not available');
      return files[file];
    },
  });
  function tick({ usage = 0, blocked = 0, cpuStall = 0, ioStall = 0, busy = false, missing, bad } = {}) {
    at += 125;
    user += usage;
    wait += blocked;
    idle += 100 - usage - blocked;
    cpu += cpuStall * 1250;
    io += ioStall * 1250;
    files['/proc/stat'] = 'cpu  ' + [user, 0, 0, idle, wait, 0, 0, 0, 0, 0].join(' ') + '\ncpu0 1 2 3 4';
    for (const [name, total] of Object.entries({ cpu, io })) {
      files['/proc/pressure/' + name] = 'some avg10=0.00 avg60=0.00 avg300=0.00 total=' + total + '\n';
    }
    if (missing) delete files[missing];
    if (bad) files[bad] = 'broken';
    return budget.sample(busy);
  }
  return { tick, budget };
}

test('idle capacity respects hardware, high initial load and unavailable Linux statistics', () => {
  assert.equal(meter().tick(), 4);
  assert.equal(meter(4).tick(), 2);
  assert.equal(meter(1).tick(), 1);
  assert.equal(meter(16, 10).tick(), 2);
  assert.equal(meter(16, 16).tick(), 1);
  assert.equal(meter().tick({ missing: '/proc/pressure/io' }), 2);
  assert.equal(meter().tick({ bad: '/proc/stat' }), 2);
  assert.equal(meter().tick({ bad: '/proc/pressure/cpu' }), 2);
});

test('CPU time, iowait and short pressure spikes throttle on the first measured delta', () => {
  for (const [signal, expected] of [
    [{ usage: 65 }, 2], [{ usage: 96 }, 1], [{ blocked: 8 }, 2], [{ blocked: 30 }, 1],
    [{ cpuStall: 16 }, 2], [{ cpuStall: 60 }, 1], [{ ioStall: 8 }, 2], [{ ioStall: 40 }, 1],
  ]) {
    const { tick } = meter();
    assert.equal(tick(), 4);
    assert.equal(tick(signal), expected, JSON.stringify(signal));
  }
});

test('a transfer wins immediately and recovery needs 500 ms of consecutive low pressure', () => {
  const { tick } = meter();
  assert.equal(tick(), 4);
  assert.equal(tick({ busy: true }), 1);
  for (let i = 0; i < 4; i++) assert.equal(tick(), 1);
  assert.equal(tick({ busy: true }), 1);
  for (let i = 0; i < 4; i++) assert.equal(tick(), 1);
  assert.equal(tick(), 4);
  assert.equal(tick({ ioStall: 12 }), 2);
  for (let i = 0; i < 4; i++) assert.equal(tick(), 2);
  assert.equal(tick({ missing: '/proc/pressure/io' }), 2);
  for (let i = 0; i < 4; i++) assert.equal(tick(), 2);
  assert.equal(tick(), 4);
});

test('a moderately loaded host can settle at two scans after a transfer', () => {
  const { tick } = meter();
  assert.equal(tick({ busy: true }), 1);
  tick();
  for (let i = 0; i < 4; i++) assert.equal(tick({ usage: 68 }), 1);
  assert.equal(tick({ usage: 68 }), 2);
  assert.equal(tick({ usage: 94 }), 1);
});
