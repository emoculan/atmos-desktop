'use strict';
// No real application launches, terminal sessions or conversions during the UI smoke.
const { app, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const opened = [], terminals = [];
function answer(name, run) {
  ipcMain.removeHandler('files:' + name);
  ipcMain.handle('files:' + name, (_, ...args) => ({ ok: true, value: run(...args) }));
}
answer('viewer-first', file => path.basename(file) === 'fallback.png');
answer('open', file => { opened.push(path.basename(file)); return { ok: true }; });
answer('terminal', folder => { terminals.push(path.basename(folder)); });

app.once('browser-window-created', (_, win) => {
  const page = win.webContents;
  const js = s => page.executeJavaScript(s);
  const wait = async (label, check) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await delay(50);
    }
    throw new Error('Timed out waiting for ' + label);
  };
  async function key(keyCode, modifiers = []) {
    for (const type of ['keyDown', 'keyUp']) page.sendInputEvent({ type, keyCode, modifiers });
    await delay(120);
  }
  async function choose(name, modifiers = []) {
    const { x, y } = await js(`(() => {
      const el = [...document.querySelectorAll('.files-name')].find(el => el.textContent === ${JSON.stringify(name)});
      const box = el.getBoundingClientRect();
      return { x: Math.round(box.x + 8), y: Math.round(box.y + box.height / 2) };
    })()`);
    for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, button: 'left', x, y, clickCount: 1, modifiers });
    await delay(220);
  }
  async function run() {
    win.focus();
    page.focus();
    await wait('five items', () => js("document.querySelectorAll('.files-item').length === 5"));
    await page.insertCSS('.files-drives { visibility: hidden !important; }');
    assert.equal(await js("document.querySelector('.files-app').dataset.index"), 'off');
    await key('F', ['control']);
    assert.equal(await js("document.activeElement.matches('.files-bar')"), true);
    assert.match(await js('document.activeElement.placeholder'), /bir yol yazın/);
    await page.insertText('notes');
    await wait('filter', () => js("document.querySelectorAll('.files-item').length === 1"));
    await key('Escape');
    await wait('cleared filter', () => js("document.querySelectorAll('.files-item').length === 5"));
    await key('L', ['control']);
    await page.insertText('/');
    await key('Enter');
    await wait('folder terminal', () => terminals.length === 1);
    assert.deepEqual(terminals, ['Demo']);
    console.log('PASS Turkish search, filter, Escape, terminal request in current folder');
    await choose('Folder');
    await wait('folder preview', () => js("document.querySelector('.files-preview-body').innerText.includes('123 B')"));
    await choose('first.png');
    await choose('second.png', ['control']);
    await wait('conversion controls', () => js("document.querySelector('.files-preview-big') && !!document.querySelector('.files-convert')"));
    const text = await js("document.querySelector('.files-preview-body').innerText");
    assert.match(text, /Toplam boyut/);
    assert.match(text, /Biçim/);
    assert.match(text, /Yarım/);
    fs.writeFileSync(path.join(process.env.FILES_OUTPUT, 'conversion.png'), (await page.capturePage()).toPNG());
    await key('Enter');
    await wait('external defaults', () => opened.length === 2);
    assert.deepEqual(opened.sort(), ['first.png', 'second.png']);
    await choose('fallback.png');
    await key('Enter');
    await wait('built-in viewer', () => js("!!document.querySelector('.files-viewer')"));
    assert.equal(opened.length, 2);
    await key('Escape');
    console.log('PASS folder preview, selection total with conversion, two external images and viewer fallback');
  }
  page.once('did-finish-load', () => run().then(() => app.exit(0), err => {
    console.error(err);
    app.exit(1);
  }));
});
setTimeout(() => app.exit(2), 25000);
