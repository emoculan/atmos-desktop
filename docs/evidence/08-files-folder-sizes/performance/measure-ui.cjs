'use strict';
// Injected only into the throwaway copy started by measure-ui.py.
const { app } = require('electron');
const assert = require('node:assert/strict');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function sample() {
  // Anchor to the plain file first appearing so listing and window startup are excluded.
  const state = { start: undefined, small: undefined, end: undefined, frames: 0, long: 0, maxGap: 0 };
  let last;
  return new Promise((resolve, reject) => {
    const stop = setTimeout(() => reject(new Error('missing folder size')), 8000);
    const rows = () => Object.fromEntries([...document.querySelectorAll('.files-item')].map(node =>
      [node.querySelector('.files-name').textContent, node.querySelector('.files-col-size').textContent]));
    const observer = new MutationObserver(() => {
      const values = rows();
      if (values['plain.txt'] !== '99 B') return;
      const now = performance.now();
      if (state.start === undefined) {
        state.start = now;
        last = now;
        requestAnimationFrame(frame);
      }
      if (values.Green === '234 B') state.small ??= now;
      if (values.Blue === '36 KB' && values.Empty === '0 B' && state.small !== undefined) {
        state.end = now;
        observer.disconnect();
      }
    });
    function frame() {
      const t = performance.now(), gap = t - last;
      state.maxGap = Math.max(state.maxGap, gap);
      state.frames++;
      if (gap >= 50) state.long++;
      last = t;
      if (!state.end) return requestAnimationFrame(frame);
      clearTimeout(stop);
      const ms = v => +v.toFixed(2);
      resolve({ smallMs: ms(state.small - state.start), allMs: ms(state.end - state.start),
        frames: state.frames, gapsAtLeast50Ms: state.long, maxGapMs: ms(state.maxGap) });
    }
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}

app.once('browser-window-created', (_event, win) => {
  win.setContentSize(1520, 820);
  const page = win.webContents;
  const js = code => page.executeJavaScript(code);
  async function go(name) {
    const point = await js('(() => { const box = [...document.querySelectorAll(".files-place")].find(n => n.textContent.trim() === ' +
      JSON.stringify(name) + ').getBoundingClientRect(); return { x: Math.round(box.left + 50), y: Math.round(box.top + 16) }; })()');
    page.sendInputEvent({ type: 'mouseMove', ...point });
    for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
  }
  async function run() {
    win.focus();
    page.focus();
    for (let i = 0; i < 100 && !await js('!!document.querySelector(".files-place")'); i++) await wait(50);
    await wait(350);
    for (const visit of ['first', 'reopen']) {
      assert.equal(await js('document.querySelectorAll(".files-item").length'), 0);
      await js('window._observeSizes = (' + sample.toString() + ')(); void 0');
      await go('Overview');
      const data = await js('window._observeSizes');
      console.log('TIMING', JSON.stringify({ visit, ...data }));
      if (visit === 'first') {
        await wait(180);
        await go('Empty');
        await wait(300);
      }
    }
  }
  page.once('did-finish-load', () => run().then(() => app.exit(0)).catch(e => { console.error('FAIL', e); app.exit(1); }));
});
setTimeout(() => { console.error('FAIL timeout'); app.exit(1); }, 22000);
