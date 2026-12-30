'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
const src = path.resolve(__dirname, '../atmos-files-standalone');
const busName = 'org.freedesktop.impl.portal.desktop.atmosfiles';
const iface = 'org.freedesktop.impl.portal.FileChooser';
const hasGi = spawnSync('python3', ['-I', '-c', 'from gi.repository import Gio']).status === 0;

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af pick-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const config = path.join(home, 'config'), data = path.join(home, 'data');
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: config, XDG_DATA_HOME: data,
    XDG_CURRENT_DESKTOP: 'KDE', XDG_RUNTIME_DIR: home, XDG_CONFIG_DIRS: path.join(home, 'etc'), XDG_DATA_DIRS: path.join(home, 'share') };
  const install = () => execFileSync('bash', [path.join(src, 'install.sh'), '--fork'], { env });
  install();
  const app = path.join(data, 'atmos-files/current');
  fs.mkdirSync(path.join(app, 'resources/app/core'), { recursive: true });
  fs.copyFileSync(path.join(src, 'files-standalone.js'), path.join(app, 'resources/app/core/files-standalone.js'));
  const exe = path.join(app, 'atmos');
  fs.writeFileSync(exe, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const folder = path.join(config, 'xdg-desktop-portal');
  fs.mkdirSync(folder, { recursive: true });
  const conf = path.join(folder, 'kde-portals.conf');
  const cmd = action => spawnSync(path.join(home, '.local/bin/atmos-files'), ['chooser', action], { env, encoding: 'utf8', timeout: 5000 });
  return { home, data, env, exe, conf, cmd, install };
}

test('install is opt-in; enabling only replaces KDE FileChooser and disabling restores exact user bytes', { skip: !hasGi }, t => {
  const { conf, cmd, install } = setup(t);
  assert.equal(fs.existsSync(conf), false);
  assert.match(cmd('status').stdout, /off/);
  const original = `# mine\n[preferred]\ndefault=kde\n${iface}=gtk\norg.freedesktop.impl.portal.Secret=kwallet`;
  fs.writeFileSync(conf, original);
  for (let i = 0; i < 2; i++) {
    const on = cmd('on');
    assert.equal(on.status, 0, on.stderr);
    const text = fs.readFileSync(conf, 'utf8');
    assert.match(text, /# mine\n\[preferred\]\ndefault=kde\n/);
    assert.match(text, /Secret=kwallet/);
    assert.deepEqual(text.split('\n').filter(line => line.startsWith(iface)), [`${iface}=atmosfiles;kde;`]);
    install();
  }
  assert.match(cmd('status').stdout, /on/);
  assert.equal(cmd('off').status, 0);
  assert.equal(fs.readFileSync(conf, 'utf8'), original);
});

test('inherits generic preferences without changing them; refuses to overwrite subsequent edits or symlinks', { skip: !hasGi }, t => {
  const { conf, cmd } = setup(t);
  const generic = path.join(path.dirname(conf), 'portals.conf');
  const original = '[preferred]\ndefault=kde\norg.freedesktop.impl.portal.Notification=plasmanotify\n';
  fs.writeFileSync(generic, original);
  assert.equal(cmd('on').status, 0);
  assert.match(fs.readFileSync(conf, 'utf8'), /Notification=plasmanotify/);
  assert.equal(cmd('off').status, 0);
  assert.equal(fs.existsSync(conf), false);
  fs.symlinkSync(generic, conf);
  assert.notEqual(cmd('on').status, 0);
  assert.equal(fs.readFileSync(generic, 'utf8'), original);
  fs.unlinkSync(conf);
  assert.equal(cmd('on').status, 0);
  fs.appendFileSync(conf, '# manual edit\n');
  for (const action of ['off', 'on']) assert.notEqual(cmd(action).status, 0);
  assert.match(fs.readFileSync(conf, 'utf8'), /# manual edit/);
});

test('an incompatible runner cannot claim the system chooser', t => {
  const { conf, cmd, exe } = setup(t);
  fs.writeFileSync(path.join(path.dirname(exe), 'resources/app/core/files-standalone.js'), '');
  assert.notEqual(cmd('on').status, 0);
  assert.equal(fs.existsSync(conf), false);
});

const client = `
from gi.repository import Gio, GLib
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
for name in ['org.freedesktop.portal.Desktop', 'org.freedesktop.impl.portal.desktop.kde']:
    bus.call_sync('org.freedesktop.DBus','/org/freedesktop/DBus','org.freedesktop.DBus','RequestName', GLib.Variant('(su)', (name,4)), None, 0, 2000, None)
obj = '/org/freedesktop/portal/desktop'
iface = '${iface}'
args = ''.join('<arg type="'+t+'" direction="in"/>' for t in ['o','s','s','s','a{sv}'])
xml = '<node><interface name="'+iface+'"><method name="OpenFile">'+args+'<arg type="u" direction="out"/><arg type="a{sv}" direction="out"/></method></interface></node>'
info = Gio.DBusNodeInfo.new_for_xml(xml).interfaces[0]
def fallback(conn, sender, path, interface, method, params, invocation):
    print('KDE', flush=True)
    invocation.return_value(GLib.Variant('(ua{sv})',(0,{'uris': GLib.Variant('as',['file:///fallback'])})))
bus.register_object(obj, info, fallback, None, None)
params = GLib.Variant('(osssa{sv})', (obj+'/request/1_1/test','org.test.Files','','Attach',{'multiple':GLib.Variant('b',True)}))
loop = GLib.MainLoop()
def done(conn, result):
    try: print(conn.call_finish(result).unpack(), flush=True)
    finally: loop.quit()
bus.call('${busName}', obj, iface, 'OpenFile', params, None, 0, 14000, None, done)
loop.run()
`;

test('private bus activation starts a picker only, honours cancellation and forwards failure to KDE', {
  skip: !hasGi || spawnSync('dbus-run-session', ['--version']).status !== 0,
}, t => {
  const { home, env, data, conf, exe, cmd } = setup(t);
  assert.equal(cmd('on').status, 0);
  assert.ok(fs.existsSync(conf));
  const services = path.join(data, 'dbus-1/services');
  const bus = path.join(home, 'bus.conf');
  fs.writeFileSync(bus, `<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen><servicedir>${services}</servicedir>
    <policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy></busconfig>`);
  const call = () => execFileSync('dbus-run-session', [`--config-file=${bus}`, '--', 'python3', '-I', '-c', client],
    { env, timeout: 20000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(exe, `#!/usr/bin/python3 -I
import json, os, socket, sys
assert '--portal-picker' in sys.argv
address = os.path.join(os.environ['XDG_RUNTIME_DIR'], 'atmos-files', 'picker.sock')
s = socket.socket(socket.AF_UNIX)
s.bind(address)
s.listen()
c, _ = s.accept()
r = json.loads(c.makefile().readline())
assert r['multiple'] and r['kind'] == 'open'
c.sendall(b'{"response":1}\\n')
os.unlink(address)
`);
  assert.equal(call().trim(), '(1, {})');
  fs.writeFileSync(exe, '#!/bin/sh\nexit 1\n');
  assert.match(call(), /KDE\n.*file:\/\/\/fallback/);
});
