'use strict';
const {app} = require('electron');
const assert = require('node:assert/strict');
const delay = ms => new Promise(f => setTimeout(f, ms));
const startLaunch = Number(process.env.STARTED);
const what = process.env.MODE;
const [root, ...folders] = JSON.parse(process.env.FOLDERS);
const cfg = Object.fromEntries([root, ...folders]);
function emit(r) {
  process.stdout.write('MEASURE ' + JSON.stringify(r) + '\n');
}
// Each frame records only the state of each size cell. Folder names stay in the window.
// h = saved hint, p = live lower bound, c = capped, u = unreadable, e = exact, x = unavailable.
function sample(name, n, timeout, interrupt) {
  const start = performance.timeOrigin + performance.now();
  let prev = null, last = null, stamps = [], lastFrame = null, firstReady = null, firstNames = null;
  let gap = 0, slow = 0, order = false, shifted = false, scroll = false, origin = null, snap = null,
      frames = 0;
  let mismatched = 0;
  return new Promise(resolve => {
    const kill = setTimeout(() => {
      resolve({
        failed: true,
        started: start,
        prev,
        stamps,
        frames,
        where: document.querySelector('.files-crumb[aria-current="page"]')?.textContent.trim() === name,
        count: [...document.querySelectorAll('.files-item')].filter(n => n._item?.kind === 'folder').length
      });
    }, timeout);
    const frame = () => {
      const time = performance.timeOrigin + performance.now();
      const heading = document.querySelector('.files-crumb[aria-current="page"]');
      const box = document.querySelector('.files-scroller');
      if (!box || !heading || heading.textContent.trim() !== name) return requestAnimationFrame(frame);
      const all = [...box.querySelectorAll('.files-item')].filter(el => el._item?.kind === 'folder');
      if (all.length !== n) return requestAnimationFrame(frame);
      const view = box.getBoundingClientRect();
      const pos = all.map(el => el.getBoundingClientRect());
      const visible = pos.filter(r => r.bottom > view.top && r.top < view.bottom).length;
      const names = all.map(r => r.querySelector('.files-name').textContent);
      const top = pos.map(r => Math.round((r.top - view.top) * 10));
      if (!firstNames) {
        firstNames = names;
        origin = top;
      } else {
        if (names.some((v, i) => v !== firstNames[i])) order = true;
        if (top.some((v, i) => Math.abs(v - origin[i]) > 5)) shifted = true;
        if (box.scrollTop !== 0) scroll = true;
      }
      if (lastFrame !== null && !firstReady) {
        const elapsed = time - lastFrame;
        gap = Math.max(gap, elapsed);
        if (elapsed > 50) slow++;
      }
      lastFrame = time;
      frames++;
      const state = all.map(r => {
                         const txt = r.querySelector('.files-col-size').textContent.trim();
                         const info = r._folderInfo;
                         if (txt.startsWith('≈')) return 'h';
                         if (txt.startsWith('≥')) return r._folderPending ? 'p' : info?.capped ? 'c' : 'u';
                         if (/\d/.test(txt)) return 'e';
                         if (info === null && !r._folderPending) return 'x';
                         return '-';
                       })
                        .join('');
      if (state !== prev) {
        if (state.split('').some(
                (s, i) => s === 'e' &&
                    (!all[i]._folderInfo || all[i]._folderInfo?.capped || all[i]._folderInfo?.unreadable)))
          mismatched++;
        stamps.push({at: time, frame: frames, state, visible});
        prev = state;
        last = time;
        snap = {
          capCounts:
              all.map((r, i) => state[i] === 'c' ? [i, r._folderInfo.files + r._folderInfo.folders] : null)
                  .filter(Boolean)
        };
      }
      const complete = !/[-hp]/.test(state);
      if (complete)
        firstReady ??= time;
      else
        firstReady = null;
      if ((complete && time - last > 260) || (interrupt && time - stamps[0].at >= interrupt)) {
        clearTimeout(kill);
        return resolve({
          started: start,
          stamps,
          frames,
          ready: firstReady,
          order,
          shifted,
          scroll,
          gap,
          slow,
          mismatched,
          ...snap
        });
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}
app.once('browser-window-created', (_event, win) => {
  const page = win.webContents;
  emit({pid: process.pid});
  const js = source => page.executeJavaScript(source);
  function point(sel, folder) {
    const n = [...document.querySelectorAll(sel)].find(el => !folder || el.textContent.trim() === folder);
    if (!n) throw new Error('target unavailable');
    const r = n.getBoundingClientRect();
    return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)};
  }
  async function measure(phase, target, action) {
    const folder = action === 'enter' ? target : '';
    const xy = action ? await js(
                            '(' + point.toString() + ')(' +
                            JSON.stringify(action === 'enter' ? '.files-name' : '[data-act="back"]') + ',' +
                            JSON.stringify(folder) + ')') :
                        null;
    const interrupt = action || what === 'restart' ? 0 : Number(process.env.INTERRUPT_MS || 0);
    const args = JSON.stringify([target, cfg[target], 35000, interrupt]);
    await js('window.__scanPromise=(' + sample.toString() + ')(...' + args + ');void 0');
    let start = startLaunch;
    if (xy) {
      start = Date.now();
      page.sendInputEvent({type: 'mouseMove', ...xy});
      for (let clickCount = 1; clickCount <= (folder ? 2 : 1); clickCount++)
        for (const type of ['mouseDown', 'mouseUp'])
          page.sendInputEvent({type, ...xy, clickCount, button: 'left'});
    }
    const result = await js('window.__scanPromise');
    const dt = val => Math.round((val - start) * 10) / 10;
    if (result.failed) {
      emit({
        failed: true,
        phase,
        count: result.count,
        correct: result.where,
        frames: result.frames,
        stamps: result.stamps.map(s => s.state)
      });
      throw Error('timeout ' + phase);
    }
    result.stamps.forEach(s => s.at = dt(s.at));
    result.started = dt(result.started);
    if (result.ready !== null) result.ready = dt(result.ready);
    result.gap = Math.round(result.gap * 10) / 10;
    result.frameSize = win.getContentSize();
    result.index = await js('window.atmosCore.files.indexStatus().then(v=>v.on)');
    emit({phase, ...result});
    assert.equal(result.index, false);
  }
  page.once('did-finish-load', async () => {
    try {
      win.focus();
      page.focus();
      await measure(what, root[0], null);
      if (what === 'fresh' || what === 'profile') {
        for (const [i, [folder]] of folders.entries()) {
          await measure('enter-' + (i + 1), folder, 'enter');
          await measure('back-' + (i + 1), root[0], 'back');
          if (Number(process.env.INTERRUPT_MS)) break;
        }
        await delay(450);
      }
      emit({done: true});
      app.quit();
    } catch (e) {
      emit({failed: true, error: String(e).slice(0, 160)});
      app.exit(1);
    }
  });
});
setTimeout(() => app.exit(3), 120000).unref();
