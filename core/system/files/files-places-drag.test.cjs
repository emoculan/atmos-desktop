'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

function events() {
  const listeners = new Map();
  return {
    addEventListener(name, fn, capture) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name)[capture ? 'unshift' : 'push'](fn);
    },
    removeEventListener(name, fn) {
      listeners.set(name, (listeners.get(name) || []).filter(listener => listener !== fn));
    },
    send(type, extra = {}) {
      const event = {
        type, pointerId: 1, pointerType: 'mouse', button: 0, clientX: 10, clientY: 45,
        preventDefault() { this.defaultPrevented = true; },
        stopImmediatePropagation() { this.stopped = true; },
        ...extra,
      };
      for (const fn of listeners.get(type) || []) {
        fn(event);
        if (event.stopped) break;
      }
      return event;
    },
  };
}

async function setup(t) {
  const { tabDrag } = await import('../../js/sdk/tab-drag.js');
  const { guardPlaceDrag } = await import('./places-drag.js');
  const win = events();
  global.window = win;
  global.getComputedStyle = () => ({ rowGap: '0px' });
  t.after(() => { delete global.window; delete global.getComputedStyle; });
  const rows = ['home', 's:/a', 's:/b', 'trash'].map((place, i) => ({
    dataset: { place }, classList: new Set(), style: {}, closest() { return this; },
    getBoundingClientRect: () => ({ top: i * 30, bottom: i * 30 + 30, height: 30 }),
  }));
  const sidebar = {
    ...events(), classList: new Set(), contains: el => rows.includes(el),
    querySelectorAll: () => rows,
    ownerDocument: { defaultView: win, elementFromPoint: (x, y) => x >= 0 && x < 100 ? rows[Math.floor(y / 30)] : null },
  };
  for (const el of [sidebar, ...rows]) el.classList.remove = el.classList.delete;
  const moves = [];
  const drag = tabDrag(sidebar, { items: '.files-place[data-place]', axis: 'y', glide: false,
    onDrop(el, from, to) { if (from !== to) moves.push([el.dataset.place, to]); },
  });
  guardPlaceDrag(sidebar, drag);
  const press = (i, extra) => sidebar.send('pointerdown', { target: rows[i], clientY: 15 + i * 30, ...extra });
  return { win, sidebar, rows, drag, moves, press };
}

test('Places move vertically including Home and Trash; a drop never opens a folder', async t => {
  const { sidebar, rows, moves, press } = await setup(t);
  press(3);
  sidebar.send('pointermove', { clientY: 15 });
  assert.equal(rows[3].style.transform, 'translateY(-90px)');
  sidebar.send('pointerup', { clientY: 15 });
  assert.ok(sidebar.send('click').stopped);
  press(0);
  sidebar.send('pointermove', { clientY: 75 });
  sidebar.send('pointerup', { clientY: 75 });
  assert.deepEqual(moves, [['trash', 0], ['home', 2]]);
  press(1);
  sidebar.send('pointermove', { clientY: 48 });
  sidebar.send('pointerup');
  assert.ok(!sidebar.send('click').stopped);
});

test('Places: Escape, blur, lost capture and dropping outside cancel without reordering', async t => {
  const { win, sidebar, rows, moves, drag, press } = await setup(t);
  for (const cancel of [
    () => win.send('keydown', { key: 'Escape' }), () => win.send('blur'),
    () => sidebar.send('pointercancel'), () => sidebar.send('lostpointercapture'),
    () => sidebar.send('pointerup', { clientX: 150, clientY: 100 }),
  ]) {
    press(1);
    sidebar.send('pointermove', { clientY: 100 });
    assert.ok(drag.dragging);
    cancel();
    assert.ok(!drag.pressed);
    assert.equal(rows[1].style.transform, '');
    sidebar.send('pointerup', { clientY: 100 });
    assert.ok(sidebar.send('click').stopped);
  }
  press(1, { pointerType: 'touch' });
  assert.ok(!drag.pressed);
  rows[2].dataset.place = rows[1].dataset.place;
  press(2);
  assert.ok(!drag.pressed);
  assert.deepEqual(moves, []);
});
