'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

function events() {
  const listeners = new Map();
  return {
    addEventListener(name, callback) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(callback);
    },
    send(name, values = {}) {
      const event = {
        pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 10, clientY: 45, detail: 1,
        defaultPrevented: false, stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        stopImmediatePropagation() { this.stopped = true; },
        ...values,
      };
      for (const listener of listeners.get(name) || []) listener(event);
      return event;
    },
  };
}
function classes() {
  const names = new Set();
  return { add: name => names.add(name), remove: name => names.delete(name), contains: name => names.has(name) };
}
function row(top, bookmark = null) {
  const button = {
    _place: { bookmark }, classList: classes(),
    closest: () => bookmark ? button : null,
    getBoundingClientRect: () => ({ top, height: 30 }),
  };
  return button;
}
async function setup() {
  const { placesDrag } = await import(pathToFileURL(path.join(__dirname, 'places-drag.js')).href);
  const win = events(), fixed = row(0), a = row(30, { path: '/a' }), b = row(60, { path: '/b' }), c = row(90, { path: '/c' });
  const rows = [fixed, a, b, c];
  let captured = null;
  const sidebar = {
    ...events(), classList: classes(), contains: el => rows.includes(el),
    ownerDocument: { defaultView: win, elementFromPoint: (x, y) => x >= 0 && x < 100 ? rows[Math.floor(y / 30)] || null : null },
    setPointerCapture: id => { captured = id; },
    hasPointerCapture: id => captured === id,
    releasePointerCapture: () => { captured = null; },
  };
  const drops = [];
  const drag = placesDrag(sidebar, { onDrop: (...args) => drops.push(args), onRelease() {} });
  const press = (target = a, button = 0) => {
    win.send('pointerdown', { target, button });
    sidebar.send('pointerdown', { target, button });
  };
  return { win, sidebar, fixed, a, b, c, drops, drag, press };
}

test('bookmark drag uses the hovered half, releases once, and swallows its click', async () => {
  const { win, sidebar, a, c, drops, drag, press } = await setup();
  press();
  win.send('pointermove', { clientY: 95 });
  assert.ok(a.classList.contains('files-place-dragging'));
  assert.ok(c.classList.contains('files-place-before'));
  win.send('pointermove', { clientY: 115 });
  assert.ok(!c.classList.contains('files-place-before'));
  assert.ok(c.classList.contains('files-place-after'));
  win.send('pointerup', { clientY: 115, buttons: 0 });
  assert.deepEqual(drops, [['/a', '/c', 'after']]);
  assert.ok(!drag.pressed && !sidebar.hasPointerCapture(1));
  assert.ok(!a.classList.contains('files-place-dragging') && !c.classList.contains('files-place-after'));
  assert.ok(win.send('click').stopped);
  press();
  win.send('pointermove', { clientY: 48 });
  win.send('pointerup', { buttons: 0 });
  assert.ok(!win.send('click').stopped);
  assert.equal(drops.length, 1);
});

test('Escape, cancellation, fixed rows and releases outside Places never reorder bookmarks', async () => {
  const { win, fixed, a, c, drops, drag, press } = await setup();
  for (const target of [fixed, a]) {
    for (const button of [1, 2]) { press(target, button); assert.ok(!drag.pressed); }
  }
  press(fixed);
  assert.ok(!drag.pressed);
  for (const cancel of [
    () => win.send('keydown', { key: 'Escape' }),
    () => win.send('pointercancel'),
    () => win.send('blur'),
    () => win.send('pointerup', { clientY: 10 }),
    () => win.send('pointerup', { clientX: 150, clientY: 115 }),
  ]) {
    press();
    win.send('pointermove', { clientY: 95 });
    assert.ok(c.classList.contains('files-place-before'));
    cancel();
    assert.ok(!drag.pressed);
    assert.ok(!a.classList.contains('files-place-dragging') && !c.classList.contains('files-place-before'));
    win.send('pointerup', { clientY: 115 });
    assert.ok(win.send('click').stopped);
  }
  assert.deepEqual(drops, []);
});
