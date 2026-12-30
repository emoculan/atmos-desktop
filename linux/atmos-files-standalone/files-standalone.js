'use strict';
/**
 * Permanent standalone runner for Atmos Files on KDE Plasma / Wayland.
 * Keeps all state in $XDG_CONFIG_HOME/atmos-files (or ~/.config/atmos-files).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { fileURLToPath } = require('url');
const { execFile } = require('child_process');
const {
  app, BrowserWindow, ipcMain, protocol, shell, clipboard, ClipboardItem,
  nativeImage, screen, utilityProcess, webContents,
} = require('electron');

const CONFIG_ROOT = process.env.XDG_CONFIG_HOME && process.env.XDG_CONFIG_HOME.startsWith('/')
  ? process.env.XDG_CONFIG_HOME
  : path.join(os.homedir(), '.config');
const DATA_ROOT = process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME.startsWith('/')
  ? process.env.XDG_DATA_HOME
  : path.join(os.homedir(), '.local', 'share');
const ATMOS_FILES_ICON = path.join(DATA_ROOT, 'atmos-files', 'atmos-files-icon.png');
const WINDOW_ICON = fs.existsSync(ATMOS_FILES_ICON)
  ? ATMOS_FILES_ICON
  : path.join(__dirname, 'assets', 'icon-linux.png');
const PROFILE_DIR = path.join(CONFIG_ROOT, 'atmos-files');
fs.mkdirSync(PROFILE_DIR, { recursive: true });
app.setPath('userData', PROFILE_DIR);
if (typeof app.setDesktopName === 'function') app.setDesktopName('atmos-files.desktop');

// Pre-seed files-prefs.json on first start with right-hand Preview panel open.
const prefsFile = path.join(PROFILE_DIR, 'files-prefs.json');
if (!fs.existsSync(prefsFile)) {
  fs.writeFileSync(prefsFile, JSON.stringify({
    format: 1,
    hidden: false,
    sort: { key: 'name', descending: false },
    preview: { on: true, width: 440 },
  }, null, 2) + '\n', 'utf8');
}

const { createFilesMain } = require('./system/files/host/files-main.cjs');
const { appEnv: filesAppEnv } = require('./system/files/host/files-open.cjs');
const { terminalEnv } = require('./system/terminal/terminal-host.cjs');
const { createAppCatalog } = require('./js/core/desktop-entries.cjs');
const { fromAtmosPage, gated } = require('./js/core/ipc-gate.cjs');
const { ROLE, createWindowRoles } = require('./js/core/window-roles.cjs');
const { mimeFor } = require('./js/core/protocol-files.cjs');
const { resolveContainedPath } = require('./js/core/path-security.cjs');
const { FILES_ICON } = require('./system/files/files-icon.mjs');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'atmos-files',
    privileges: { standard: true, secure: true, stream: true },
  },
  {
    scheme: 'atmos-app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, codeCache: true },
  },
]);

process.on('unhandledRejection', reason => {
  console.error('[atmos-files] unhandled rejection:', reason instanceof Error ? reason.stack || reason.message : reason);
});

/** Parse CLI args into { select: boolean, targets: string[] } (supports file:// URIs and paths). */
function parseTargets(argv) {
  let select = false;
  const targets = [];
  for (const raw of argv.slice(1)) {
    if (!raw || typeof raw !== 'string') continue;
    if (raw === '--select') { select = true; continue; }
    if (raw.startsWith('--')) continue;
    let resolved = raw;
    if (raw.startsWith('file://')) {
      try { resolved = fileURLToPath(raw); } catch { continue; }
    } else if (raw === '~') {
      resolved = os.homedir();
    } else if (raw.startsWith('~/')) {
      resolved = path.join(os.homedir(), raw.slice(2));
    }
    if (resolved.startsWith('/')) targets.push(path.resolve(resolved));
  }
  return { select, targets };
}

const hasLock = app.requestSingleInstanceLock({ argv: process.argv });
if (!hasLock) {
  app.quit();
}

const _roles = createWindowRoles({ fromAtmosPage: event => fromAtmosPage(event) });
const _page = gated(ipcMain, _roles);
const _catalog = createAppCatalog();

let _win = null;
let picker = null;
let pickerStart = null;
let idleTimer;
const pickerDir = path.join(process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, 'atmos-files');

function pickerControl() {
  fs.mkdirSync(pickerDir, { recursive: true, mode: 0o700 });
  const dir = fs.lstatSync(pickerDir);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077)) return null;
  return path.join(pickerDir, 'control.sock');
}

function quitWhenIdle() {
  clearTimeout(idleTimer);
  if (_win || picker) return;
  // The last window closes before the socket sends its answer or opens the next queued request.
  idleTimer = setTimeout(() => { if (!_win && !picker) app.quit(); }, 10000);
}

const _panelWindowsShim = {
  open(id) {
    if (id === _filesMain.PICK_WINDOW) {
      if (!picker) _createFilesWindow(true);
      return true;
    }
    if (id !== 'files') return false;
    if (!_win) _createFilesWindow(false);
    if (_win.isMinimized()) _win.restore();
    _win.show();
    _win.focus();
    return true;
  },
  isOpen(id) { return !!this.pageOf(id); },
  pageOf(id) {
    const win = id === _filesMain.PICK_WINDOW ? picker : id === 'files' ? _win : null;
    return win && !win.isDestroyed() ? { contents: win.webContents } : null;
  },
  close(id) {
    if (id === _filesMain.PICK_WINDOW && picker && !picker.isDestroyed()) picker.destroy();
  },
  fullscreen(contents, on) {
    const win = BrowserWindow.fromWebContents(contents);
    if (!win || win.isDestroyed()) return false;
    win.setFullScreen(on === true);
    return on === true;
  },
};

// files-open.cjs sets the C locale for gio queries. Applications and terminals keep the user's locale.
const _appEnv = () => filesAppEnv(terminalEnv(process.env, { version: app.getVersion() }));

const _filesMain = createFilesMain({
  electron: { app, BrowserWindow, clipboard, ClipboardItem, nativeImage, protocol, shell, utilityProcess, webContents },
  page: _page,
  roles: _roles,
  ROLE,
  controlPath: pickerControl,
  systemChooser,
  appEnv: _appEnv,
  panelWindows: () => _panelWindowsShim,
  appCatalog: () => _catalog,
  launchApp: id => new Promise(resolve => {
    const entry = _catalog.entryFor(id);
    if (!entry?.file) { resolve({ ok: false, error: 'App not found' }); return; }
    execFile('/usr/bin/gio', ['launch', entry.file], { env: _appEnv() }, err => {
      resolve(err ? { ok: false, error: err.message } : { ok: true });
    });
  }),
  setWallpaper: async where => {
    if (typeof where !== 'string' || !where.startsWith('/')) return 'Invalid image path';
    return new Promise(resolve => {
      execFile('/usr/bin/plasma-apply-wallpaperimage', [where], { env: _appEnv() }, err => {
        resolve(err ? err.message : null);
      });
    });
  },
  runInTerminal: () => false,
});

function handleTargets(parsed) {
  if (!_win || _win.isDestroyed()) return;
  if (_win.isMinimized()) _win.restore();
  _win.show();
  _win.focus();
  for (const target of parsed.targets) {
    let stat = null;
    try { stat = fs.statSync(target); } catch { continue; }
    if (parsed.select || !stat.isDirectory()) {
      shell.showItemInFolder(target);
    } else {
      _filesMain.open(target);
    }
  }
}

app.on('second-instance', (_event, argv, _cwd, additionalData) => {
  launch(Array.isArray(additionalData?.argv) ? additionalData.argv : argv);
});

const ATMOS_DARK_LOOK = {
  appearance: {
    theme: 'atmos-dark',
    scheme: 'dark',
    tokens: {
      ink: '255,255,255',
      surface: '22,22,24',
      workspace: '5,5,6',
      panelTint: '14,14,16',
    },
    font: "'JetBrainsMono Nerd Font Propo', 'JetBrains Mono', sans-serif",
    semantic: {
      positive: '#34d399',
      negative: '#f87171',
      neutral: '#9ca3af',
    },
    shellOpacity: 1,
    shellBlur: 0,
    panelOpacity: 1,
    corners: 10,
  },
};

const FILES_ICON_DATA = `data:image/svg+xml;base64,${Buffer.from(FILES_ICON, 'utf8').toString('base64')}`;

const chooserHelper = path.join(DATA_ROOT, 'atmos-files', 'chooser.py');
const hasChooser = (process.env.XDG_CURRENT_DESKTOP || '').toUpperCase().split(':').includes('KDE') && fs.existsSync(chooserHelper);
function systemChooser(on) {
  if (!hasChooser) throw Object.assign(new Error('Unavailable'), { code: 'EACCES' });
  const action = on === null ? 'status' : on ? 'on' : 'off';
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/python3', ['-I', chooserHelper, action], { timeout: 5000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim().split('\n')[0] === 'on');
    });
  });
}

_page.handle('shell:state', [ROLE.panel], () => ATMOS_DARK_LOOK);
_page.handle('panel-window:info', [ROLE.panel], event => ({
  id: event.sender === picker?.webContents ? _filesMain.PICK_WINDOW : 'files',
  label: 'Atmos Files',
  icon: FILES_ICON_DATA,
  bootKeys: [],
}));
_page.handle('panel-window:snap-layouts', [ROLE.panel], () => false);
_page.on('shell:shortcut', [ROLE.panel], () => {});
_page.handle('app:version', [ROLE.panel], () => app.getVersion());

_page.handle('panel-window:control', [ROLE.panel], (event, action) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return false;
  switch (action) {
    case 'minimise':
      win.minimize();
      return true;
    case 'maximise':
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
      return true;
    case 'fullscreen':
      win.setFullScreen(true);
      win.webContents.send('panel-window:chrome', { mode: 'fullscreen' });
      return true;
    case 'borderless':
      win.maximize();
      win.webContents.send('panel-window:chrome', { mode: 'borderless' });
      return true;
    case 'window':
      if (win.isFullScreen()) win.setFullScreen(false);
      else if (win.isMaximized()) win.unmaximize();
      win.webContents.send('panel-window:chrome', { mode: 'window' });
      return true;
    case 'close':
      win.close();
      return true;
    default:
      return false;
  }
});

let _panelCspValue = null;
function _panelCsp() {
  if (_panelCspValue) return _panelCspValue;
  const html = fs.readFileSync(path.join(__dirname, 'panel.html'), 'utf8');
  const importMap = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  const text = importMap ? importMap[1].replace(/\r\n?/g, '\n') : '';
  const hash = importMap ? `'sha256-${crypto.createHash('sha256').update(text).digest('base64')}'` : '';
  _panelCspValue = [
    "default-src 'self'",
    `script-src 'self' ${hash}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: atmos-files:",
    "media-src 'self' data: blob: atmos-files:",
    "font-src 'self' data: blob:",
    "connect-src 'self' data: blob:",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  return _panelCspValue;
}

function _registerAtmosAppProtocol() {
  protocol.handle('atmos-app', async request => {
    try {
      const url = new URL(request.url);
      let rel = decodeURIComponent(url.pathname || '/');
      if (rel === '' || rel === '/') rel = '/panel.html';
      const filePath = resolveContainedPath(__dirname, rel);
      if (!filePath) return new Response('Forbidden', { status: 403 });
      const buf = await fs.promises.readFile(filePath);
      const headers = { 'Content-Type': mimeFor(filePath) };
      const page = path.relative(__dirname, filePath).split(path.sep).join('/');
      if (page === 'panel.html') headers['Content-Security-Policy'] = _panelCsp();
      return new Response(buf, { status: 200, headers });
    } catch (error) {
      console.error('[atmos-files] protocol error:', error.message, request.url);
      return new Response('Not found', { status: 404 });
    }
  });
}

const WINDOW_STATE_FILE = path.join(PROFILE_DIR, 'window-state.json');

function _loadWindowState() {
  try {
    const raw = JSON.parse(fs.readFileSync(WINDOW_STATE_FILE, 'utf8'));
    const b = raw?.bounds;
    if (!b || !Number.isFinite(b.width) || !Number.isFinite(b.height)) return {};
    const onScreen = Number.isFinite(b.x) && Number.isFinite(b.y) && screen.getAllDisplays().some(({ bounds: d }) => (
      b.x < d.x + d.width && b.x + b.width > d.x && b.y < d.y + d.height && b.y + b.height > d.y
    ));
    return {
      bounds: {
        width: Math.max(780, Math.round(b.width)),
        height: Math.max(500, Math.round(b.height)),
        ...(onScreen ? { x: Math.round(b.x), y: Math.round(b.y) } : {}),
      },
      isMaximized: raw.isMaximized === true,
    };
  } catch {
    return {};
  }
}

function _saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const tmp = `${WINDOW_STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({
      bounds: win.getNormalBounds(),
      isMaximized: win.isMaximized(),
    }, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, WINDOW_STATE_FILE);
  } catch { /* ignore */ }
}

function _createFilesWindow(pick, initial = null) {
  clearTimeout(idleTimer);
  const saved = pick ? {} : _loadWindowState();
  const win = new BrowserWindow({
    width: pick ? 980 : 1340,
    height: pick ? 660 : 820,
    ...saved.bounds,
    minWidth: 780,
    minHeight: 500,
    frame: false,
    title: 'Atmos Files',
    backgroundColor: '#0e0e10',
    resizable: true,
    roundedCorners: true,
    icon: WINDOW_ICON,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      additionalArguments: !pick && hasChooser ? ['--system-file-chooser'] : [],
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  if (pick) picker = win;
  else _win = win;
  win.once('closed', () => {
    if (pick) picker = null;
    else _win = null;
  });
  win.webContents.once('render-process-gone', () => { if (!win.isDestroyed()) win.destroy(); });
  _roles.assign(win.webContents, { role: ROLE.panel, extensions: [], panel: 'files' });

  if (saved.isMaximized) win.maximize();

  let saveTimer = null;
  const scheduleSave = () => {
    if (pick) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => _saveWindowState(win), 250);
  };
  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  if (!pick) win.on('close', () => _saveWindowState(win));

  const syncSquare = () => {
    if (win.isDestroyed()) return;
    const max = win.isMaximized() || win.isFullScreen();
    win.webContents.send('panel-window:square', max, win.isMaximized());
  };
  win.on('maximize', () => { syncSquare(); scheduleSave(); });
  win.on('unmaximize', () => { syncSquare(); scheduleSave(); });
  win.on('enter-full-screen', syncSquare);
  win.on('leave-full-screen', () => {
    syncSquare();
    if (!win.isDestroyed()) win.webContents.send('panel-window:chrome', { mode: 'window' });
  });

  win.webContents.on('console-message', details => {
    if (details?.level === 'error') console.error('[atmos-files-renderer]', details.message);
  });

  win.webContents.once('did-finish-load', () => {
    syncSquare();
    if (initial?.targets.length) handleTargets(initial);
  });

  const id = pick ? _filesMain.PICK_WINDOW : 'files';
  win.loadURL(`atmos-app://local/panel.html?panel=${id}`).catch(() => {
    if (!win.isDestroyed()) win.destroy();
  });
}

function launch(argv) {
  if (argv.includes('--portal-picker')) {
    quitWhenIdle();
    pickerStart ??= _filesMain.startPicker().catch(() => { pickerStart = null; });
    return;
  }
  const parsed = parseTargets(argv);
  if (_win) handleTargets(parsed);
  else _createFilesWindow(false, parsed);
}

if (hasLock) {
  app.whenReady().then(() => {
    _registerAtmosAppProtocol();
    _filesMain.registerProtocol();
    _filesMain.start();
    launch(process.argv);
  });
}

app.on('window-all-closed', () => pickerStart ? quitWhenIdle() : app.quit());
app.on('before-quit', () => { if (pickerStart) void _filesMain.stopPicker(); });
