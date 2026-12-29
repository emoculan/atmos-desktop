'use strict';
// Loaded only by the copied standalone runtime. The Python collector samples
// the process tree at each boundary and acknowledges before the next action.
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');

const fixture = JSON.parse(fs.readFileSync(process.env.ATMOS_RAPID_FIXTURE, 'utf8'));
const launch = process.env.ATMOS_RAPID_LAUNCH;
const launchNs = BigInt(process.env.ATMOS_RAPID_LAUNCH_NS);
const launchWallMs = Number(process.env.ATMOS_RAPID_LAUNCH_WALL_MS);
const input = readline.createInterface({ input: process.stdin, terminal: false });
let ack = null;
input.on('line', line => {
  if (line === 'ACK' && ack) { const resolve = ack; ack = null; resolve(); }
});
function say(event, detail = {}) {
  process.stdout.write('RAPID ' + JSON.stringify({ event, pid: process.pid, ...detail }) + '\n');
}
async function boundary(event, detail = {}) {
  let timer;
  const answer = new Promise((resolve, reject) => {
    ack = resolve;
    timer = setTimeout(() => reject(new Error('collector acknowledgement timed out')), 10000);
  });
  say(event, detail);
  try { await answer; } finally { clearTimeout(timer); ack = null; }
}
say('hello', { launch });

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return (value < 10 ? value.toFixed(1) : Math.round(value)) + ' ' + units[unit];
}

// Runs in the visible renderer. The location prevents an old list with the
// same names being accepted. Only physically visible rows count.
function observeSizes(location, expected, small) {
  return new Promise((resolve, reject) => {
    let shownAt = null, smallAt = null, last = {}, observer, timeout, poll;
    function stop() { observer.disconnect(); clearTimeout(timeout); clearInterval(poll); }
    function check() {
      const crumbs = [...document.querySelectorAll('.files-crumb')];
      const current = crumbs.at(-1)?.textContent.trim();
      const scroller = document.querySelector('.files-scroller');
      if (current !== location || !scroller) return;
      const viewport = scroller.getBoundingClientRect();
      last = Object.fromEntries([...scroller.querySelectorAll('.files-item')].filter(row => {
        const rect = row.getBoundingClientRect();
        return rect.bottom > viewport.top && rect.top < viewport.bottom;
      }).map(row => [row.querySelector('.files-name')?.textContent, row.querySelector('.files-col-size')?.textContent]));
      if (Object.entries(expected).every(([key, size]) => last[key] === size || last[key] === '≈ ' + size)) shownAt ??= Date.now();
      if (small && last[small] === expected[small]) smallAt ??= Date.now();
      if (Object.keys(last).length === Object.keys(expected).length &&
          Object.entries(expected).every(([name, size]) => last[name] === size)) {
        const allAt = Date.now();
        stop();
        resolve({ rows: last, shownAt, smallAt: smallAt ?? allAt, allAt });
      }
    }
    observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    poll = setInterval(check, 20);
    timeout = setTimeout(() => { stop(); reject(new Error(location + ' visible rows not complete: ' + JSON.stringify(last))); }, 18000);
    check();
  });
}

app.once('browser-window-created', (_event, win) => {
  win.setContentSize(1520, 820);
  const page = win.webContents;
  const js = source => page.executeJavaScript(source);
  async function click(selector, name = null, double = false) {
    const point = await js('(() => { const nodes = [...document.querySelectorAll(' + JSON.stringify(selector) + ')];' +
      'const hit = ' + (name === null ? 'nodes[0]' : 'nodes.find(node => node.textContent.trim() === ' + JSON.stringify(name) + ')') +
      '; if (!hit) throw new Error("navigation target missing"); const r = hit.getBoundingClientRect();' +
      'return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}; })()');
    page.sendInputEvent({ type: 'mouseMove', ...point });
    for (let clickCount = 1; clickCount <= (double ? 2 : 1); clickCount++) {
      for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, ...point, button: 'left', clickCount });
    }
  }
  async function phase(name, listing, action = null) {
    const expected = Object.fromEntries(Object.entries(listing.bytes).map(([key, bytes]) => [key, formatSize(bytes)]));
    await js('window.__rapidProbe = (' + observeSizes.toString() + ')(' +
      JSON.stringify(listing.location) + ',' + JSON.stringify(expected) + ',' + JSON.stringify(listing.small || null) + '); void 0');
    let startNs = launchNs, startWall = launchWallMs;
    if (action) {
      await boundary('begin', { phase: name });
      startNs = process.hrtime.bigint();
      startWall = Date.now();
      await action();
    }
    const observed = await js('window.__rapidProbe');
    assert.deepEqual(observed.rows, expected);
    const wallMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    await boundary('end', {
      phase: name, wall_ms: wallMs,
      shown_ms: Math.max(0, observed.shownAt - startWall),
      small_ms: Math.max(0, observed.smallAt - startWall),
      expected_bytes: listing.bytes, sizes: observed.rows, verified: true,
    });
  }
  async function indexOff() {
    const status = await js('window.atmosCore.files.indexStatus()');
    assert.equal(status.on, false, 'file index must remain off in every variant');
  }
  async function validateLogicalBytes() {
    // Extra direct measurements are outside all timed phases, and only after
    // the restart measurement, so they cannot warm any measured visit.
    let id = 1000000000;
    for (const listing of [fixture.overview, fixture.nested, fixture.other]) {
      for (const [name, expected] of Object.entries(listing.bytes)) {
        const where = path.join(listing.path, name);
        const info = await js('window.atmosCore.files.folderInfo(' + JSON.stringify(where) + ',' + (++id) + ',2)');
        assert.ok(info && !info.capped && !info.unreadable, 'measurement was incomplete: ' + name);
        assert.equal(info.bytes, expected, 'logical bytes: ' + listing.location + '/' + name);
      }
    }
    say('validated', { exact_direct_bytes: true, folders: 14 });
  }
  async function run() {
    win.focus(); page.focus();
    if (launch === 'first') {
      await phase('startup', fixture.overview);
      await indexOff();
      await phase('enter-subdir', fixture.nested, () => click('.files-name', fixture.nested.location, true));
      await phase('back', fixture.overview, () => click('[data-act="back"]'));
      await phase('unopened', fixture.other, () => click('.files-place', 'Rapid Other'));
      await indexOff();
      // The same profile must remember the directory for the next launch.
      await delay(650);
      await boundary('settled');
      const prefs = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'files-prefs.json'), 'utf8'));
      assert.equal(prefs.last, fixture.other.path);
    } else {
      assert.equal(launch, 'restart');
      await phase('restart', fixture.other);
      await indexOff();
      await validateLogicalBytes();
    }
    await boundary('done', { launch });
    input.close();
    app.quit();
  }
  page.once('did-finish-load', () => run().catch(error => {
    say('failure', { message: error.stack || String(error) });
    input.close();
    app.exit(1);
  }));
});
const maximum = setTimeout(() => { say('failure', { message: 'Electron timed out' }); app.exit(1); }, 60000);
maximum.unref();
