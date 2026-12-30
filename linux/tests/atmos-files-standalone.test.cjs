'use strict';
/**
 * linux/atmos-files-standalone: the launcher, its templates and the render
 * done by install.sh, all inside a temporary home. Nothing outside the
 * temporary directory is changed and no systemd command is run.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..', 'atmos-files-standalone');
const realBitLockerApp = process.env.ATMOS_FILES_REAL_APP || '/tmp/opencode/atmos-files-2.0.26/orig/squashfs-root/resources/app';
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function tempHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atmos-files-standalone-'));
  const home = path.join(dir, 'home');
  const dataHome = path.join(dir, 'data');
  const configHome = path.join(dir, 'config');
  fs.mkdirSync(home, { recursive: true });
  return { dir, home, dataHome, configHome };
}

function installInto(t) {
  const env = { ...process.env, HOME: t.home, XDG_DATA_HOME: t.dataHome, XDG_CONFIG_HOME: t.configHome };
  const installed = spawnSync('bash', [path.join(root, 'install.sh')], { encoding: 'utf8', env, timeout: 30000 });
  assert.strictEqual(installed.status, 0, installed.stderr);
  return {
    env,
    bin: path.join(t.home, '.local', 'bin', 'atmos-files'),
    dataDir: path.join(t.dataHome, 'atmos-files'),
  };
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function makeKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return {
    privateKey,
    publicKey: der.toString('base64'),
    keyId: crypto.createHash('sha256').update(der).digest('hex').slice(0, 16),
  };
}

function trustedKeysDoc(key) {
  return { format: 1, keys: [{ id: key.keyId, publisher: 'test', release: true, algorithm: 'ed25519', publicKey: key.publicKey }] };
}

function signIndex(body, key) {
  return {
    ...body,
    keyId: key.keyId,
    signature: crypto.sign(null, Buffer.from(canonicalJson(body)), key.privateKey).toString('base64'),
  };
}

function writeCandidateFixture(dir, version, { bitlocker = true, prepared = false } = {}) {
  const app = path.join(dir, 'resources', 'app');
  const filesDir = path.join(app, 'core', 'system', 'files');
  const hostDir = path.join(filesDir, 'host');
  fs.mkdirSync(hostDir, { recursive: true });
  fs.mkdirSync(path.join(app, 'core', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'atmos'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({
    name: 'atmos',
    version,
    main: prepared ? 'core/files-standalone.js' : 'core/main.js',
    desktopName: prepared ? 'atmos-files.desktop' : 'atmos.desktop',
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(app, 'core', 'files-standalone.js'), "'use strict';\n");
  fs.writeFileSync(path.join(app, 'core', 'preload.js'), "'use strict';\n");
  fs.writeFileSync(path.join(filesDir, 'files-app.js'), 'export {};\n');
  fs.writeFileSync(path.join(hostDir, 'files-host.cjs'), "'use strict';\nmodule.exports = {};\n");
  fs.writeFileSync(path.join(hostDir, 'files-main.cjs'), "'use strict';\nmodule.exports = {};\n");
  const openableBlock = prepared
    ? `function openable(type, stat, hierarchy = NO_HIERARCHY) {
  if (!stat || !stat.isFile()) return { open: false, why: 'not-a-file' };
  if (!type) return { open: false, why: 'unknown' };
  if (type === 'application/vnd.appimage' || type === 'application/x-iso9660-appimage' || type === 'application/x-appimage') return { open: true };
  const why = neverOpened(type, hierarchy);`
    : `function openable(type, stat, hierarchy = NO_HIERARCHY) {
  if (!stat || !stat.isFile()) return { open: false, why: 'not-a-file' };
  if (!type) return { open: false, why: 'unknown' };
  const why = neverOpened(type, hierarchy);`;
  fs.writeFileSync(path.join(hostDir, 'files-open.cjs'), `'use strict';
const NO_HIERARCHY = { parents: new Map(), aliases: new Map() };
function neverOpened(type, hierarchy) {
  if (type === 'application/x-executable' || type === 'application/vnd.appimage' || type === 'application/x-iso9660-appimage' || type === 'application/x-appimage') return 'program';
  return null;
}
${openableBlock}
  if (why) return { open: false, why };
  return { open: true };
}
module.exports = { openable };
`);
  const removable = `'use strict';
const os = require('os');
const path = require('path');
const BITLOCKER = __BITLOCKER__;
const MOUNTABLE = new Set(['vfat', 'exfat', 'ntfs', 'ext2', 'ext3', 'ext4', 'btrfs', 'xfs', 'f2fs', 'iso9660', 'udf', 'hfsplus']);
const MIN_BYTES = 100 * 1024 * 1024;
const fail = (code, message) => Object.assign(new Error(message), { code });
function parseLsblk(text) {
  let tree;
  try { tree = JSON.parse(text); } catch { return []; }
  const raw = [];
  const walk = (list, parentKname) => {
    for (const item of Array.isArray(list) ? list : []) {
      if (!item || typeof item !== 'object') continue;
      const kname = typeof item.kname === 'string' ? item.kname : typeof item.path === 'string' ? item.path.replace(/^\\/dev\\//, '') : null;
      raw.push({ item, kname, pkname: typeof item.pkname === 'string' ? item.pkname : parentKname });
      walk(item.children, kname);
    }
  };
  walk(tree && tree.blockdevices, null);
  const parentOf = new Map(raw.filter(each => each.kname).map(each => [each.kname, each.pkname]));
  const diskOf = kname => { let at = kname; for (let i = 0; i < 16 && parentOf.get(at); i += 1) at = parentOf.get(at); return at; };
  const mountsOf = item => (Array.isArray(item.mountpoints) ? item.mountpoints : []).filter(where => typeof where === 'string');
  const systemDisks = new Set(raw.filter(each => each.kname && mountsOf(each.item).some(where => ['/', '/boot', '/home', '[SWAP]'].includes(where))).map(each => diskOf(each.kname)));
  const out = [];
  for (const { item, kname } of raw) {
    if (typeof item.path !== 'string' || !item.path.startsWith('/dev/')) continue;
    out.push({
      path: item.path,
      parent: typeof item.pkname === 'string' ? '/dev/' + item.pkname : null,
      type: item.type,
      size: Number(item.size) || 0,
      fstype: typeof item.fstype === 'string' ? item.fstype : null,
      label: typeof item.label === 'string' ? item.label : null,
      uuid: typeof item.uuid === 'string' ? item.uuid : null,
      key: typeof item.uuid === 'string' ? 'uuid:' + item.uuid : 'path:' + item.path,
      hotplug: item.hotplug === true || item.hotplug === '1' || item.hotplug === 1,
      parttype: typeof item.parttype === 'string' ? item.parttype.toLowerCase() : null,
      system: !!kname && systemDisks.has(diskOf(kname)),
      mountpoints: mountsOf(item).filter(where => where.startsWith('/')),
      crypt: item.type === 'crypt',
    });
  }
  const parents = new Set(out.map(device => device.parent).filter(Boolean));
  return out.map(device => Object.assign({}, device, { whole: device.type === 'disk' && !parents.has(device.path) }));
}
function mountable(devices) {
  return devices.filter(device => device.hotplug && (device.type === 'part' || device.whole) && MOUNTABLE.has(device.fstype) && device.size >= MIN_BYTES);
}
function offerable(devices) {
  const out = [];
  for (const device of devices) {
    if (device.mountpoints.length || device.system || device.size < MIN_BYTES) continue;
    if (device.type === 'crypt') {
      if (MOUNTABLE.has(device.fstype)) out.push({ device: device.path, label: device.label || device.uuid || null, size: device.size, fsType: device.fstype, removable: device.hotplug, encrypted: null, cleartext: true });
      continue;
    }
    if (!(device.type === 'part' || device.whole)) continue;
    if (BITLOCKER && /^bitlocker$/i.test(String(device.fstype || ''))) {
      if (devices.some(other => other.type === 'crypt' && other.parent === device.path)) continue;
      out.push({ device: device.path, label: device.label, size: device.size, fsType: device.fstype, removable: device.hotplug, encrypted: 'bitlocker' });
      continue;
    }
    if (MOUNTABLE.has(device.fstype)) out.push({ device: device.path, label: device.label, size: device.size, fsType: device.fstype, removable: device.hotplug, encrypted: null });
  }
  return out;
}
function createRemovable({ execFile, fs: fsShim, onChange = () => {}, log = () => {} }) {
  let devices = [];
  const run = (file, args, options = {}) => new Promise(resolve => {
    const env = options.interactive ? Object.assign({}, process.env, { PATH: '/usr/bin:/bin', LC_ALL: 'C' }) : { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
    execFile(file, args, { timeout: options.timeout || 20000, env }, (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
  async function scan() {
    const listed = await run('/usr/bin/lsblk', ['-J', '-b']);
    if (listed.ok) devices = parseLsblk(listed.stdout);
  }
  const cleartextOf = device => {
    const found = devices.find(each => each.type === 'crypt' && each.parent === device);
    return found ? found.path : null;
  };
  async function unlockBitLocker(device, password) {
    let dir = null, keyFile = null;
    try {
      dir = fsShim.mkdtempSync(path.join(os.tmpdir(), 'atmos-bitlk-'));
      keyFile = path.join(dir, 'key');
      fsShim.writeFileSync(keyFile, password, { mode: 0o600 });
      const done = await run('/usr/bin/udisksctl', ['unlock', '--key-file', keyFile, '-b', device], { interactive: true, timeout: 120000 });
      if (done.ok) {
        await scan();
        const match = /(\\/dev\\/(?:dm-\\d+|mapper\\/\\S+))/.exec(done.stdout.trim());
        const target = cleartextOf(device) || (match ? match[1].replace(/[.,;]+$/, '') : null);
        if (!target) throw fail('EFAIL', 'Unlocked, but the cleartext device is not known');
        return target;
      }
      await scan();
      throw fail('EAUTH', done.stderr.trim() || 'The password was not accepted');
    } finally {
      try { if (keyFile) fsShim.unlinkSync(keyFile); if (dir) fsShim.rmdirSync(dir); } catch {}
    }
  }
  return {
    scan,
    offers: () => offerable(devices),
    async mount(device, password = null) {
      await scan();
      const found = offerable(devices).find(each => each.device === device);
      if (!found) throw fail('EINVAL', 'Not a drive to mount');
      if (!fsShim.existsSync('/usr/bin/udisksctl')) throw fail('ENOTSUP', 'udisks2 is not installed');
      let target = device;
      let interactive = false;
      if (found.encrypted === 'bitlocker') {
        if (typeof password !== 'string' || !password.length) throw fail('EINVAL', 'A password is needed to unlock this drive');
        target = await unlockBitLocker(device, password);
        interactive = true;
      } else if (found.cleartext) interactive = true;
      const done = await run('/usr/bin/udisksctl', ['mount'].concat(interactive ? [] : ['--no-user-interaction'], ['-b', target]), interactive ? { interactive: true, timeout: 120000 } : {});
      await scan();
      if (!done.ok) throw fail('EFAIL', done.stderr.trim());
      const entry = devices.find(each => each.path === target);
      const at = (entry && entry.mountpoints[0]) || (/^Mounted \\S+ at (\\/.*?)\\.?$/m.exec(done.stdout) || [])[1];
      if (!at) throw fail('EFAIL', 'Mounted, but where is not known');
      return { path: at };
    },
  };
}
module.exports = { MIN_BYTES, parseLsblk, mountable, offerable, createRemovable };
`.replace('__BITLOCKER__', bitlocker ? 'true' : 'false');
  fs.writeFileSync(path.join(hostDir, 'files-removable.cjs'), removable);
}

function makeFakeAppImage(file, fixtureDir) {
  const tar = spawnSync('tar', ['-czf', '-', '-C', fixtureDir, '.'], { maxBuffer: 20 * 1024 * 1024 });
  assert.strictEqual(tar.status, 0, String(tar.stderr));
  const b64 = tar.stdout.toString('base64');
  const script = `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "--appimage-extract" ]]; then
  mkdir -p squashfs-root
  base64 -d <<'B64' | tar -xzf - -C squashfs-root
${b64}
B64
fi
`;
  fs.writeFileSync(file, script, { mode: 0o755 });
}

function writeRelease(releaseDir, { version, fixtureDir, key, badSha = false }) {
  fs.mkdirSync(releaseDir, { recursive: true });
  const file = `Atmos-${version}.AppImage`;
  makeFakeAppImage(path.join(releaseDir, file), fixtureDir);
  const buffer = fs.readFileSync(path.join(releaseDir, file));
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const body = {
    format: 1,
    name: 'Atmos',
    generated: new Date().toISOString(),
    core: {
      version,
      commit: '0'.repeat(40),
      installers: [{ file, size: buffer.length, sha256: badSha ? '0'.repeat(64) : sha256, platform: 'linux', arch: 'x64' }],
    },
    packages: [],
  };
  fs.writeFileSync(path.join(releaseDir, 'index.json'), JSON.stringify(signIndex(body, key), null, 1));
  return { file, sha256, size: buffer.length };
}

function withMvShim(h, mode) {
  const shimDir = path.join(h.t.dir, 'mv-shim');
  fs.mkdirSync(shimDir, { recursive: true });
  const marker = path.join(h.t.dir, 'mv-shim.marker');
  const realMv = spawnSync('bash', ['-c', 'command -v mv'], { encoding: 'utf8' }).stdout.trim();
  const shim = `#!/usr/bin/env bash
set -euo pipefail
dest="\${@: -1}"
mode="\${ATMOS_TEST_MV_MODE:-}"
marker="\${ATMOS_TEST_MV_MARKER:-}"
if [[ -n "$mode" && -n "$marker" && ! -e "$marker" ]]; then
  if [[ "$mode" == "fail-current" && "$dest" == "\${ATMOS_TEST_CURRENT_LINK:-}" ]]; then
    : > "$marker"; exit 1
  fi
  if [[ "$mode" == "fail-version" && "$dest" == "\${ATMOS_TEST_VERSION_FILE:-}" ]]; then
    : > "$marker"; exit 1
  fi
  if [[ "$mode" == "corrupt-current" && "$dest" == "\${ATMOS_TEST_CURRENT_LINK:-}" ]]; then
    : > "$marker"
    "\${ATMOS_TEST_REAL_MV}" "$@"
    ln -sfn "versions/does-not-exist" "$dest"
    exit 0
  fi
fi
exec "\${ATMOS_TEST_REAL_MV}" "$@"
`;
  fs.writeFileSync(path.join(shimDir, 'mv'), shim, { mode: 0o755 });
  return {
    ...h,
    env: {
      ...h.env,
      PATH: `${shimDir}:${h.env.PATH}`,
      ATMOS_TEST_MV_MODE: mode,
      ATMOS_TEST_MV_MARKER: marker,
      ATMOS_TEST_CURRENT_LINK: path.join(h.dataDir, 'current'),
      ATMOS_TEST_VERSION_FILE: path.join(h.dataDir, 'VERSION'),
      ATMOS_TEST_REAL_MV: realMv,
    },
  };
}

function setupUpdaterHome({ bitlocker = true, badSha = false, tamperIndex = false } = {}) {
  const t = tempHome();
  const installed = installInto(t);
  const { env, bin, dataDir } = installed;
  const key = makeKey();
  fs.writeFileSync(path.join(dataDir, 'trusted-keys.json'), JSON.stringify(trustedKeysDoc(key), null, 2));
  // The fixture files do not carry the full 2.0.26 context for the BitLocker patch;
  // behavior is still exercised by verify-candidate.cjs. Real patch application is
  // covered against the downloaded 2.0.26 candidate in docs/evidence.
  fs.rmSync(path.join(dataDir, 'patches', 'atmos-bitlocker.patch'), { force: true });

  const versions = path.join(dataDir, 'versions');
  fs.mkdirSync(path.join(versions, '2.0.24'), { recursive: true });
  fs.mkdirSync(path.join(versions, '2.0.25'), { recursive: true });
  fs.writeFileSync(path.join(versions, '2.0.25', 'atmos'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  fs.symlinkSync('versions/2.0.25', path.join(dataDir, 'current'));
  fs.writeFileSync(path.join(dataDir, 'VERSION'), '2.0.25\n');

  const binDir = path.join(t.dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const notifyLog = path.join(t.dir, 'notify.log');
  fs.writeFileSync(path.join(binDir, 'notify-send'), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${notifyLog}"\n`, { mode: 0o755 });

  const fixture = path.join(t.dir, 'fixture');
  writeCandidateFixture(fixture, '2.0.99', { bitlocker });
  const release = path.join(t.dir, 'release');
  writeRelease(release, { version: '2.0.99', fixtureDir: fixture, key, badSha });
  if (tamperIndex) {
    const indexFile = path.join(release, 'index.json');
    const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    index.core.version = '2.0.100';
    fs.writeFileSync(indexFile, JSON.stringify(index, null, 1));
  }
  const runEnv = {
    ...env,
    PATH: `${binDir}:${process.env.PATH}`,
    ATMOS_FILES_RELEASE_BASE: `file://${release}`,
  };
  return { t, env: runEnv, bin, dataDir, notifyLog, versions };
}

test('the launcher, runner and D-Bus service are syntactically valid', () => {
  for (const file of ['files-standalone.js', 'verify-release.cjs', 'verify-candidate.cjs']) {
    const out = spawnSync('node', ['--check', path.join(root, file)], { encoding: 'utf8' });
    assert.strictEqual(out.status, 0, `${file}: ${out.stderr}`);
  }
  const bash = spawnSync('bash', ['-n', path.join(root, 'atmos-files')], { encoding: 'utf8' });
  assert.strictEqual(bash.status, 0, bash.stderr);
  const installer = spawnSync('bash', ['-n', path.join(root, 'install.sh')], { encoding: 'utf8' });
  assert.strictEqual(installer.status, 0, installer.stderr);
  const pyFiles = ['filemanager1-dbus.py', 'patch-files-open.py'];
  const script = 'import sys\nfor f in sys.argv[1:]:\n    compile(open(f, encoding="utf-8").read(), f, "exec")\n';
  const py = spawnSync('python3', ['-c', script, ...pyFiles.map(file => path.join(root, file))], { encoding: 'utf8' });
  if (py.error && py.error.code === 'ENOENT') return; // the launcher's helpers are optional when python3 is absent
  assert.strictEqual(py.status, 0, py.stderr);
});

test('install.sh renders the desktop entry, D-Bus service, systemd unit and patches into a temporary home', () => {
  const t = tempHome();
  try {
    const dataDir = path.join(t.dataHome, 'atmos-files');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'patch-files-app.py'), 'old\n');
    fs.writeFileSync(path.join(dataDir, 'patch-files-terminal.py'), 'old\n');
    const env = { ...process.env, HOME: t.home, XDG_DATA_HOME: t.dataHome, XDG_CONFIG_HOME: t.configHome };
    const out = spawnSync('bash', [path.join(root, 'install.sh')], { encoding: 'utf8', env, timeout: 30000 });
    assert.strictEqual(out.status, 0, out.stderr);

    const bin = path.join(t.home, '.local', 'bin', 'atmos-files');
    const icon = path.join(t.dataHome, 'icons', 'hicolor', 'scalable', 'apps', 'atmos-files.svg');
    const rendered = {
      desktop: path.join(t.dataHome, 'applications', 'atmos-files.desktop'),
      dbus: path.join(t.dataHome, 'dbus-1', 'services', 'org.freedesktop.FileManager1.service'),
      service: path.join(t.configHome, 'systemd', 'user', 'atmos-files-update.service'),
      timer: path.join(t.configHome, 'systemd', 'user', 'atmos-files-update.timer'),
    };
    for (const file of [bin, path.join(dataDir, 'files-standalone.js'), path.join(dataDir, 'filemanager1-dbus.py'),
      path.join(dataDir, 'atmos-files-icon.png'), path.join(dataDir, 'patch-files-open.py'),
      path.join(dataDir, 'verify-release.cjs'), path.join(dataDir, 'verify-candidate.cjs'),
      path.join(dataDir, 'trusted-keys.json'), path.join(dataDir, 'patches', 'atmos-bitlocker.patch'),
      icon, rendered.desktop, rendered.dbus, rendered.service, rendered.timer]) {
      assert.ok(fs.existsSync(file), `installed ${file}`);
    }
    for (const obsolete of ['patch-files-app.py', 'patch-files-terminal.py']) {
      assert.ok(!fs.existsSync(path.join(dataDir, obsolete)), `removed obsolete ${obsolete}`);
    }
    assert.ok(fs.statSync(bin).mode & 0o111, 'launcher is executable');
    assert.ok(fs.statSync(path.join(dataDir, 'filemanager1-dbus.py')).mode & 0o111, 'D-Bus helper is executable');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'trusted-keys.json'), 'utf8')).keys[0].id, 'e1203f33c49abf80');

    const desktop = fs.readFileSync(rendered.desktop, 'utf8');
    assert.match(desktop, new RegExp(`^Exec=${bin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} %U$`, 'm'));
    assert.match(desktop, new RegExp(`^Icon=${icon.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
    assert.match(desktop, /^MimeType=inode\/directory;$/m);
    assert.match(fs.readFileSync(rendered.dbus, 'utf8'), new RegExp(`^Exec=${dataDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/filemanager1-dbus.py$`, 'm'));
    const service = fs.readFileSync(rendered.service, 'utf8');
    assert.match(service, new RegExp(`^ExecStart=${bin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} update --notify$`, 'm'));
    assert.match(service, /^NoNewPrivileges=yes$/m);
    assert.match(service, /^ProtectSystem=strict$/m);
    assert.match(service, new RegExp(`^ReadWritePaths=${dataDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
    assert.match(service, /^RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK$/m);
    for (const file of Object.values(rendered)) {
      assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /@(?:BIN|DATA_DIR|ICON)@/, `rendered ${path.basename(file)}`);
    }
  } finally {
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('atmos-files --fg clears AppImage variables and hands paths to the installed version', () => {
  const t = tempHome();
  try {
    const { env, bin, dataDir } = installInto(t);

    const versionDir = path.join(dataDir, 'versions', '2.0.24');
    fs.mkdirSync(versionDir, { recursive: true });
    const record = path.join(t.dir, 'launch.txt');
    const fake = `#!/usr/bin/env bash
{
  printf 'args=%s\\n' "$*"
  printf 'APPDIR=%s\\n' "\${APPDIR-unset}"
  printf 'APPIMAGE=%s\\n' "\${APPIMAGE-unset}"
  printf 'ARGV0=%s\\n' "\${ARGV0-unset}"
  printf 'OWD=%s\\n' "\${OWD-unset}"
} > "${record}"
`;
    fs.writeFileSync(path.join(versionDir, 'atmos'), fake, { mode: 0o755 });
    fs.symlinkSync('versions/2.0.24', path.join(dataDir, 'current'));

    const run = spawnSync(bin, ['--fg', '/tmp/some folder'], {
      encoding: 'utf8',
      env: { ...env, APPDIR: '/bad', APPIMAGE: '/bad', ARGV0: '/bad', OWD: '/bad' },
      timeout: 30000,
    });
    assert.strictEqual(run.status, 0, run.stderr);
    const text = fs.readFileSync(record, 'utf8');
    assert.match(text, /^args=--ozone-platform-hint=auto \/tmp\/some folder$/m);
    for (const name of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']) assert.match(text, new RegExp(`^${name}=unset$`, 'm'));
  } finally {
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('verify-release.cjs accepts a trusted signature and rejects tampering or revoked keys', () => {
  const t = tempHome();
  try {
    const key = makeKey();
    const keysFile = path.join(t.dir, 'keys.json');
    fs.writeFileSync(keysFile, JSON.stringify(trustedKeysDoc(key)));
    const body = {
      format: 1,
      name: 'Atmos',
      generated: new Date().toISOString(),
      core: {
        version: '2.0.99',
        installers: [{ file: 'Atmos-2.0.99.AppImage', size: 1234, sha256: 'a'.repeat(64), platform: 'linux', arch: 'x64' }],
      },
      packages: [],
    };
    const indexFile = path.join(t.dir, 'index.json');
    fs.writeFileSync(indexFile, JSON.stringify(signIndex(body, key)));
    const ok = spawnSync('node', [path.join(root, 'verify-release.cjs'), indexFile, keysFile], { encoding: 'utf8' });
    assert.strictEqual(ok.status, 0, ok.stderr);
    assert.deepEqual(ok.stdout.trim().split('\n'), ['2.0.99', 'Atmos-2.0.99.AppImage', 'a'.repeat(64), '1234']);

    const tampered = signIndex(body, key);
    tampered.core.version = '2.0.100';
    fs.writeFileSync(indexFile, JSON.stringify(tampered));
    const bad = spawnSync('node', [path.join(root, 'verify-release.cjs'), indexFile, keysFile], { encoding: 'utf8' });
    assert.notStrictEqual(bad.status, 0);
    assert.match(bad.stderr, /signature does not match/);

    const revoked = trustedKeysDoc(key);
    revoked.keys[0].revoked = true;
    fs.writeFileSync(keysFile, JSON.stringify(revoked));
    fs.writeFileSync(indexFile, JSON.stringify(signIndex(body, key)));
    const denied = spawnSync('node', [path.join(root, 'verify-release.cjs'), indexFile, keysFile], { encoding: 'utf8' });
    assert.notStrictEqual(denied.status, 0);
    assert.match(denied.stderr, /trusted release key/);
  } finally {
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('verify-candidate.cjs gates AppImage and BitLocker behavior', () => {
  const t = tempHome();
  try {
    const good = path.join(t.dir, 'good');
    writeCandidateFixture(good, '2.0.99', { prepared: true });
    const ok = spawnSync('node', [path.join(root, 'verify-candidate.cjs'), good, '2.0.99'], { encoding: 'utf8' });
    assert.strictEqual(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /candidate ok: 2\.0\.99/);

    const badBitlocker = path.join(t.dir, 'bad-bitlocker');
    writeCandidateFixture(badBitlocker, '2.0.99', { bitlocker: false, prepared: true });
    const bad = spawnSync('node', [path.join(root, 'verify-candidate.cjs'), badBitlocker, '2.0.99'], { encoding: 'utf8' });
    assert.notStrictEqual(bad.status, 0);
    assert.match(bad.stderr, /BitLocker/);

    const badVersion = spawnSync('node', [path.join(root, 'verify-candidate.cjs'), good, '2.0.100'], { encoding: 'utf8' });
    assert.notStrictEqual(badVersion.status, 0);
    assert.match(badVersion.stderr, /version matches/);
  } finally {
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('update verifies the signed index and SHA-256, gates candidate behavior, switches and keeps rollback', () => {
  const h = setupUpdaterHome();
  try {
    const run = spawnSync(h.bin, ['update', '--notify'], { encoding: 'utf8', env: h.env, timeout: 60000 });
    assert.strictEqual(run.status, 0, run.stderr);
    const log = fs.readFileSync(path.join(h.dataDir, 'update.log'), 'utf8');
    assert.match(log, /Güncellendi: Atmos Files 2\.0\.99 \(imza, SHA-256 ve aday testleri doğrulandı\)/);
    assert.strictEqual(fs.readFileSync(path.join(h.dataDir, 'VERSION'), 'utf8').trim(), '2.0.99');
    assert.strictEqual(fs.readlinkSync(path.join(h.dataDir, 'current')), 'versions/2.0.99');
    assert.ok(fs.existsSync(path.join(h.versions, '2.0.99', 'atmos')));
    assert.ok(fs.existsSync(path.join(h.versions, '2.0.25')), 'previous version kept');
    assert.ok(!fs.existsSync(path.join(h.versions, '2.0.24')), 'older version pruned');
    assert.match(fs.readFileSync(h.notifyLog, 'utf8'), /Atmos Files güncellendi \(2\.0\.99\)/);
    assert.deepEqual(fs.readdirSync(h.dataDir).filter(name => name.startsWith('.link.') || name.startsWith('.VERSION.')), [], 'no temporary activation files left');

    const rb = spawnSync(h.bin, ['rollback'], { encoding: 'utf8', env: h.env });
    assert.strictEqual(rb.status, 0, rb.stderr);
    assert.strictEqual(fs.readFileSync(path.join(h.dataDir, 'VERSION'), 'utf8').trim(), '2.0.25');
    assert.strictEqual(fs.readlinkSync(path.join(h.dataDir, 'current')), 'versions/2.0.25');
  } finally {
    fs.rmSync(h.t.dir, { recursive: true, force: true });
  }
});

test('fork update failures are logged without a desktop notification', t => {
  const h = setupUpdaterHome();
  t.after(() => fs.rmSync(h.t.dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(h.dataDir, 'fork-channel'), '');
  fs.writeFileSync(path.join(h.dataDir, 'fork-keys.json'), JSON.stringify(trustedKeysDoc(makeKey())));
  const result = spawnSync(h.bin, ['update', '--notify'], { encoding: 'utf8', env: h.env, timeout: 60000 });
  assert.notEqual(result.status, 0);
  assert.match(fs.readFileSync(path.join(h.dataDir, 'update.log'), 'utf8'), /release index doğrulanamadı/);
  assert.equal(fs.existsSync(h.notifyLog), false);
});

test('each verified fork release notifies once even with identical Files content', () => {
  const h = setupUpdaterHome();
  try {
    const { sign, imageName } = require('../atmos-files-standalone/release/pipeline.cjs');
    const key = makeKey();
    fs.writeFileSync(path.join(h.dataDir, 'fork-channel'), '');
    fs.writeFileSync(path.join(h.dataDir, 'fork-keys.json'), JSON.stringify(trustedKeysDoc(key)));
    const release = path.join(h.t.dir, 'release');
    const fixture = path.join(h.t.dir, 'fixture');
    const update = (...args) => {
      const run = spawnSync(h.bin, ['update', '--notify', ...args], { encoding: 'utf8', env: h.env, timeout: 60000 });
      assert.strictEqual(run.status, 0, run.stderr);
    };
    const notes = () => fs.readFileSync(h.notifyLog, 'utf8').trim().split('\n');
    for (const [i, version] of ['2.0.26', '2.0.27'].entries()) {
      writeCandidateFixture(fixture, `${version}+files.1`, { prepared: true });
      fs.writeFileSync(path.join(fixture, 'resources/app/core/system/files/host/atmos-folder-scan'), '', { mode: 0o755 });
      const file = path.join(release, imageName(version));
      makeFakeAppImage(file, fixture);
      const index = sign(file, version, 'a'.repeat(64), 'b'.repeat(40), 'c'.repeat(40), 'd'.repeat(40), key.privateKey);
      fs.writeFileSync(path.join(release, 'index.json'), JSON.stringify(index));
      update();
      assert.strictEqual(notes().length, i + 1);
      assert.ok(notes()[i].includes(`Atmos Files güncellendi (${version}+files.1)`));
      assert.ok(notes()[i].includes('string:desktop-entry:atmos-files'));
      assert.match(notes()[i], /-u normal -t 5000\b/);
      update();
      update('--force');
      assert.strictEqual(notes().length, i + 1, 'rechecking or reinstalling the same package stays quiet');
    }
  } finally {
    fs.rmSync(h.t.dir, { recursive: true, force: true });
  }
});

test('update skips when another update holds the lock', () => {
  const h = setupUpdaterHome();
  try {
    const lock = path.join(h.dataDir, 'update.lock');
    const script = 'flock "$1" sleep 2 & holder=$!; sleep 0.3; "$2" update --notify; rc=$?; wait "$holder"; exit $rc';
    const run = spawnSync('bash', ['-c', script, '_', lock, h.bin], { encoding: 'utf8', env: h.env, timeout: 30000 });
    assert.strictEqual(run.status, 0, run.stderr);
    assert.match(fs.readFileSync(path.join(h.dataDir, 'update.log'), 'utf8'), /başka bir Atmos Files güncellemesi çalışıyor; bu çalıştırma atlandı/i);
    assert.strictEqual(fs.readFileSync(path.join(h.dataDir, 'VERSION'), 'utf8').trim(), '2.0.25');
    assert.strictEqual(fs.existsSync(h.notifyLog), false, 'no failure or success notification for a skipped run');
  } finally {
    fs.rmSync(h.t.dir, { recursive: true, force: true });
  }
});

test('update fails closed and notifies on signature, SHA-256 and candidate behavior failures', () => {
  for (const { label, options, pattern } of [
    { label: 'signature', options: { tamperIndex: true }, pattern: /release index doğrulanamadı/ },
    { label: 'sha', options: { badSha: true }, pattern: /SHA-256 doğrulaması başarısız/ },
    { label: 'behavior', options: { bitlocker: false }, pattern: /aday davranış doğrulaması başarısız/ },
  ]) {
    const h = setupUpdaterHome(options);
    try {
      const run = spawnSync(h.bin, ['update', '--notify'], { encoding: 'utf8', env: h.env, timeout: 60000 });
      assert.notStrictEqual(run.status, 0, `${label}: update must fail`);
      const log = fs.readFileSync(path.join(h.dataDir, 'update.log'), 'utf8');
      assert.match(log, pattern, `${label}: ${log}`);
      assert.match(log, /Güncelleme başarısız:/, label);
      assert.match(fs.readFileSync(h.notifyLog, 'utf8'), /Atmos Files güncellenemedi/, label);
      assert.strictEqual(fs.readFileSync(path.join(h.dataDir, 'VERSION'), 'utf8').trim(), '2.0.25', `${label}: version unchanged`);
      assert.strictEqual(fs.readlinkSync(path.join(h.dataDir, 'current')), 'versions/2.0.25', `${label}: current unchanged`);
      assert.ok(!fs.existsSync(path.join(h.versions, '2.0.99')), `${label}: failed candidate not installed`);
    } finally {
      fs.rmSync(h.t.dir, { recursive: true, force: true });
    }
  }
});

test('same-version --force uses unique directories and keeps running and previous versions', async () => {
  const h = setupUpdaterHome();
  let sleeper = null;
  try {
    let run = spawnSync(h.bin, ['update', '--notify'], { encoding: 'utf8', env: h.env, timeout: 60000 });
    assert.strictEqual(run.status, 0, run.stderr);
    assert.strictEqual(fs.readlinkSync(path.join(h.dataDir, 'current')), 'versions/2.0.99');
    fs.writeFileSync(path.join(h.versions, '2.0.99', 'old-marker'), 'keep');

    // A process still using an older directory must keep that directory alive.
    sleeper = spawn('bash', ['-c', 'exec -a "$1" sleep 30', '_', path.join(h.versions, '2.0.25', 'atmos')], { stdio: 'ignore' });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.ok(fs.existsSync(`/proc/${sleeper.pid}`), 'fake running process started');

    let forced = spawnSync(h.bin, ['update', '--force', '--notify'], { encoding: 'utf8', env: h.env, timeout: 60000 });
    assert.strictEqual(forced.status, 0, forced.stderr);
    assert.strictEqual(fs.readFileSync(h.notifyLog, 'utf8').trim().split('\n').length, 1);
    const target1 = fs.readlinkSync(path.join(h.dataDir, 'current'));
    assert.match(target1, /^versions\/2\.0\.99\.[A-Za-z0-9]+$/, 'forced reinstall uses a unique directory');
    assert.notStrictEqual(target1, 'versions/2.0.99');
    assert.ok(fs.existsSync(path.join(h.dataDir, 'current', 'atmos')), 'current stays usable');
    assert.ok(fs.existsSync(path.join(h.versions, '2.0.99', 'atmos')), 'previous same-version directory is kept');
    assert.strictEqual(fs.readFileSync(path.join(h.versions, '2.0.99', 'old-marker'), 'utf8'), 'keep');
    assert.ok(fs.existsSync(path.join(h.versions, '2.0.25', 'atmos')), 'directory used by a running process is kept');
    assert.strictEqual(fs.readFileSync(path.join(h.dataDir, 'VERSION'), 'utf8').trim(), '2.0.99');
    assert.match(fs.readFileSync(path.join(h.dataDir, 'update.log'), 'utf8'), /Güncellendi: Atmos Files 2\.0\.99/);

    const firstName = target1.slice('versions/'.length);
    fs.writeFileSync(path.join(h.versions, firstName, 'new-marker'), 'new');
    forced = spawnSync(h.bin, ['update', '--force'], { encoding: 'utf8', env: h.env, timeout: 60000 });
    assert.strictEqual(forced.status, 0, forced.stderr);
    const target2 = fs.readlinkSync(path.join(h.dataDir, 'current'));
    assert.match(target2, /^versions\/2\.0\.99\.[A-Za-z0-9]+$/, 'second forced reinstall uses another unique directory');
    assert.notStrictEqual(target2, target1);
    assert.ok(fs.existsSync(path.join(h.versions, firstName, 'atmos')), 'immediately previous unique directory is kept');
    assert.strictEqual(fs.readFileSync(path.join(h.versions, firstName, 'new-marker'), 'utf8'), 'new');
    assert.strictEqual(fs.readFileSync(path.join(h.dataDir, 'VERSION'), 'utf8').trim(), '2.0.99');
    assert.ok(fs.existsSync(path.join(h.versions, '2.0.25', 'atmos')), 'running directory still kept after second force');

    const rb = spawnSync(h.bin, ['rollback'], { encoding: 'utf8', env: h.env });
    assert.strictEqual(rb.status, 0, rb.stderr);
    assert.strictEqual(fs.readlinkSync(path.join(h.dataDir, 'current')), target1, 'rollback returns to the previous same-version build');
    assert.strictEqual(fs.readFileSync(path.join(h.dataDir, 'VERSION'), 'utf8').trim(), '2.0.99');
    assert.deepEqual(fs.readdirSync(h.dataDir).filter(name => name.startsWith('.link.') || name.startsWith('.VERSION.')), [], 'no temporary activation files left');
  } finally {
    if (sleeper) {
      try { process.kill(sleeper.pid, 'SIGTERM'); } catch {}
    }
    fs.rmSync(h.t.dir, { recursive: true, force: true });
  }
});

test('activation failures roll back current, VERSION and temporary files', () => {
  for (const { mode, pattern } of [
    { mode: 'fail-current', pattern: /current bağlantısı güncellenemedi/ },
    { mode: 'fail-version', pattern: /VERSION dosyası güncellenemedi/ },
    { mode: 'corrupt-current', pattern: /current bağlantısı tutarsız/ },
  ]) {
    const h = setupUpdaterHome();
    try {
      const env = withMvShim(h, mode).env;
      const run = spawnSync(h.bin, ['update', '--notify'], { encoding: 'utf8', env, timeout: 60000 });
      assert.notStrictEqual(run.status, 0, `${mode}: update must fail`);
      const log = fs.readFileSync(path.join(h.dataDir, 'update.log'), 'utf8');
      assert.match(log, pattern, `${mode}: ${log}`);
      assert.match(log, /Güncelleme başarısız:/, mode);
      assert.match(fs.readFileSync(h.notifyLog, 'utf8'), /Atmos Files güncellenemedi/, mode);
      assert.strictEqual(fs.readFileSync(path.join(h.dataDir, 'VERSION'), 'utf8').trim(), '2.0.25', `${mode}: VERSION restored`);
      assert.strictEqual(fs.readlinkSync(path.join(h.dataDir, 'current')), 'versions/2.0.25', `${mode}: current restored`);
      assert.ok(fs.existsSync(path.join(h.dataDir, 'current', 'atmos')), `${mode}: current stays usable`);
      assert.ok(fs.existsSync(path.join(h.versions, '2.0.25', 'atmos')), `${mode}: old version kept`);
      assert.ok(!fs.existsSync(path.join(h.versions, '2.0.99')), `${mode}: failed candidate directory cleaned`);
      assert.deepEqual(
        fs.readdirSync(h.dataDir).filter(name => name.startsWith('.link.') || name.startsWith('.VERSION.') || name.startsWith('.staging.')),
        [],
        `${mode}: temporary files cleaned`,
      );
    } finally {
      fs.rmSync(h.t.dir, { recursive: true, force: true });
    }
  }
});

test('rollback uses the same lock as update and restores on activation failure', () => {
  const h = setupUpdaterHome();
  try {
    const up = spawnSync(h.bin, ['update'], { encoding: 'utf8', env: h.env, timeout: 60000 });
    assert.strictEqual(up.status, 0, up.stderr);
    assert.strictEqual(fs.readlinkSync(path.join(h.dataDir, 'current')), 'versions/2.0.99');

    const lock = path.join(h.dataDir, 'update.lock');
    const script = 'flock "$1" sleep 2 & holder=$!; sleep 0.3; "$2" rollback; rc=$?; wait "$holder"; exit $rc';
    const blocked = spawnSync('bash', ['-c', script, '_', lock, h.bin], { encoding: 'utf8', env: h.env, timeout: 30000 });
    assert.notStrictEqual(blocked.status, 0, 'rollback must not run while the lock is held');
    assert.match(blocked.stderr, /geri alma yapılmadı/);
    assert.strictEqual(fs.readFileSync(path.join(h.dataDir, 'VERSION'), 'utf8').trim(), '2.0.99');
    assert.strictEqual(fs.readlinkSync(path.join(h.dataDir, 'current')), 'versions/2.0.99');

    const failed = spawnSync(h.bin, ['rollback'], { encoding: 'utf8', env: withMvShim(h, 'fail-version').env, timeout: 30000 });
    assert.notStrictEqual(failed.status, 0, 'rollback activation failure must fail');
    assert.strictEqual(fs.readFileSync(path.join(h.dataDir, 'VERSION'), 'utf8').trim(), '2.0.99', 'failed rollback keeps VERSION');
    assert.strictEqual(fs.readlinkSync(path.join(h.dataDir, 'current')), 'versions/2.0.99', 'failed rollback keeps current');
    assert.deepEqual(fs.readdirSync(h.dataDir).filter(name => name.startsWith('.link.') || name.startsWith('.VERSION.')), [], 'no temporary rollback files left');

    const rb = spawnSync(h.bin, ['rollback'], { encoding: 'utf8', env: h.env });
    assert.strictEqual(rb.status, 0, rb.stderr);
    assert.strictEqual(fs.readFileSync(path.join(h.dataDir, 'VERSION'), 'utf8').trim(), '2.0.25');
    assert.strictEqual(fs.readlinkSync(path.join(h.dataDir, 'current')), 'versions/2.0.25');
  } finally {
    fs.rmSync(h.t.dir, { recursive: true, force: true });
  }
});

test('the real BitLocker patch applies to the 2.0.26 upstream tree and passes behavior checks', { skip: !fs.existsSync(realBitLockerApp) }, async () => {
  const t = tempHome();
  try {
    const app = path.join(t.dir, 'app');
    const files = [
      'core/preload.js',
      'core/system/files/files-app.js',
      'core/system/files/host/files-host.cjs',
      'core/system/files/host/files-main.cjs',
      'core/system/files/host/files-removable.cjs',
    ];
    for (const rel of files) {
      const dest = path.join(app, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(realBitLockerApp, rel), dest);
    }
    const patchFile = path.join(root, 'patches', 'atmos-bitlocker.patch');
    const applied = spawnSync('patch', ['-d', app, '-p1', '--batch', '--forward', '--no-backup-if-mismatch'], {
      input: fs.readFileSync(patchFile),
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.strictEqual(applied.status, 0, `${applied.stdout}\n${applied.stderr}`);
    for (const rel of files) {
      if (rel.endsWith('.cjs') || rel.endsWith('.js') && !rel.endsWith('files-app.js')) {
        const check = spawnSync('node', ['--check', path.join(app, rel)], { encoding: 'utf8' });
        assert.strictEqual(check.status, 0, `${rel}: ${check.stderr}`);
      }
    }
    const moduleCheck = spawnSync('node', ['--input-type=module', '--check'], {
      input: fs.readFileSync(path.join(app, 'core/system/files/files-app.js')),
      encoding: 'utf8',
    });
    assert.strictEqual(moduleCheck.status, 0, moduleCheck.stderr);

    const R = require(path.join(app, 'core/system/files/host/files-removable.cjs'));
    const tree = ({ unlocked = false, mounted = false } = {}) => JSON.stringify({ blockdevices: [
      { kname: 'sdb', path: '/dev/sdb', pkname: null, type: 'disk', size: 2e12, fstype: null, label: null, uuid: null, hotplug: false, mountpoints: [null] },
      { kname: 'sdb1', path: '/dev/sdb1', pkname: 'sdb', type: 'part', size: 1e12, fstype: 'BitLocker', label: 'Windows', uuid: 'BITL-1', hotplug: false, mountpoints: [null], parttype: 'ebd0a0a2-b9e5-4433-87c0-68b6b72699c7' },
      ...(unlocked ? [{ kname: 'dm-3', path: '/dev/mapper/bitlk-Windows', pkname: 'sdb1', type: 'crypt', size: 1e12, fstype: 'ntfs', label: null, uuid: null, hotplug: false, mountpoints: mounted ? ['/run/media/me/BitLocker'] : [null] }] : []),
    ] });
    const locked = R.parseLsblk(tree());
    assert.deepEqual(R.mountable(locked), []);
    assert.deepEqual(R.offerable(locked), [{ device: '/dev/sdb1', label: 'Windows', size: 1e12, fsType: 'BitLocker', removable: false, encrypted: 'bitlocker' }]);
    const unlocked = R.parseLsblk(tree({ unlocked: true }));
    assert.deepEqual(R.offerable(unlocked), [{ device: '/dev/mapper/bitlk-Windows', label: null, size: 1e12, fsType: 'ntfs', removable: false, encrypted: null, cleartext: true }]);

    const calls = [];
    const state = { unlocked: false, mounted: false };
    let keyAtCall = null;
    const execFile = (file, args, _options, done) => {
      calls.push([file.split('/').pop(), ...args]);
      if (file.endsWith('lsblk')) return setImmediate(() => done(null, tree(state), ''));
      if (args[0] === 'unlock') {
        const keyFile = args[args.indexOf('--key-file') + 1];
        keyAtCall = {
          keyFile,
          mode: fs.statSync(keyFile).mode & 0o777,
          dirMode: fs.statSync(path.dirname(keyFile)).mode & 0o777,
          content: fs.readFileSync(keyFile, 'utf8'),
        };
        state.unlocked = true;
        return setImmediate(() => done(null, 'Unlocked /dev/sdb1 as /dev/dm-3\n', ''));
      }
      if (args[0] === 'mount') {
        state.mounted = true;
        return setImmediate(() => done(null, `Mounted ${args.at(-1)} at /run/media/me/BitLocker\n`, ''));
      }
      setImmediate(() => done(null, '', ''));
    };
    const fsShim = {
      existsSync: () => true,
      watch: () => ({ on() {}, close() {} }),
      mkdtempSync: fs.mkdtempSync,
      writeFileSync: fs.writeFileSync,
      unlinkSync: fs.unlinkSync,
      rmdirSync: fs.rmdirSync,
    };
    const removable = R.createRemovable({ execFile, fs: fsShim, onChange: () => {}, log: () => {} });
    try {
      await removable.scan();
      calls.length = 0;
      assert.deepEqual(await removable.mount('/dev/sdb1', 'the-password'), { path: '/run/media/me/BitLocker' });
      assert.equal(keyAtCall.content, 'the-password');
      assert.equal(keyAtCall.mode, 0o600);
      assert.equal(keyAtCall.dirMode, 0o700);
      const udisks = calls.filter(call => call[0] === 'udisksctl').map(call => call.map(arg => arg === keyAtCall.keyFile ? '<key>' : arg));
      assert.deepEqual(udisks, [
        ['udisksctl', 'unlock', '--key-file', '<key>', '-b', '/dev/sdb1'],
        ['udisksctl', 'mount', '-b', '/dev/mapper/bitlk-Windows'],
      ]);
      assert.ok(!calls.flat().join(' ').includes('the-password'));
      assert.equal(fs.existsSync(keyAtCall.keyFile), false);
      assert.equal(fs.existsSync(path.dirname(keyAtCall.keyFile)), false);
    } finally {
      if (keyAtCall) fs.rmSync(path.dirname(keyAtCall.keyFile), { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});
