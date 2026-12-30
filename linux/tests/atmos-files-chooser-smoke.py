"""Run with python3 -I and a trusted unpacked Atmos Files runtime directory."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
STANDALONE = ROOT / 'linux/atmos-files-standalone'

# Only the disposable runtime copy drives its own UI. No debugging port or live profile.
DRIVER = '''
app.on('browser-window-created', (_, win) => {
  win.webContents.once('did-finish-load', async () => {
    const probe = code => win.webContents.executeJavaScript(code);
    try {
      await new Promise(resolve => setTimeout(resolve, 1300));
      const request = await probe('window.atmosCore.files.pickRequest()');
      if (!request) {
        await probe(`document.querySelector('.files-drive .files-place').click()`);
        await new Promise(resolve => setTimeout(resolve, 800));
        await probe(`{
          const toggle = [...document.querySelectorAll('.files-clean-switch')].find(el => /system file chooser/i.test(el.textContent));
          if (!toggle || toggle.querySelector('input').checked) throw new Error('missing or enabled chooser switch');
          toggle.querySelector('input').click();
        }`);
        return;
      }
      if (await probe('!!window.atmosCore.files.systemChooser')) throw new Error('picker may not change settings');
      const nameVisible = await probe(`!!document.querySelector('.files-pick-name').getClientRects().length`);
      if (nameVisible !== (request.kind === 'save')) throw new Error('save field visibility');
      if (request.title === 'Close') { win.close(); return; }
      if (request.title === 'Attach') await probe(`{
        const items = [...document.querySelectorAll('.files-item')];
        if (items.length !== 2) throw new Error('file filter');
        for (const row of items) row.dispatchEvent(new MouseEvent('click', {bubbles: true, ctrlKey: true}));
      }`);
      if (request.title === 'Attach' && !request.app) {
        // A real host can expose personal volume labels and disk sizes even with a temporary HOME.
        await win.webContents.insertCSS('.files-drives { visibility: hidden !important; }');
        await new Promise(resolve => setTimeout(resolve, 250));
        const image = await win.webContents.capturePage();
        fs.writeFileSync(path.join(os.homedir(), 'attach.png'), image.toPNG());
      }
      const button = request.title === 'Cancel' ? 'cancel' : 'accept';
      await probe(`document.querySelector('.files-pick-${button}').click()`);
    } catch (e) { console.error('SMOKE:', e.message); }
  });
});
'''


def wait_for(predicate, process):
    for _ in range(100):
        if predicate():
            return
        if process.poll() is not None:
            raise RuntimeError('process exited before ready')
        time.sleep(.1)
    raise TimeoutError('not ready')


def portal_attachment(home, folder):
    from gi.repository import Gio, GLib
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    loop = GLib.MainLoop()
    replies = []
    name = 'org.freedesktop.portal.Desktop'
    bus.signal_subscribe(name, 'org.freedesktop.portal.Request', 'Response', None, None, 0,
                         lambda *args: (replies.append(args[5].unpack()), loop.quit()))
    opts = {'multiple': GLib.Variant('b', True), 'current_folder': GLib.Variant.new_bytestring(bytes(folder)),
            'filters': GLib.Variant('a(sa(us))', [('Text', [(0, '*.txt')])])}
    with (home/'xdp.log').open('w') as log, subprocess.Popen(
            ['/usr/lib/xdg-desktop-portal', '--verbose'], stdout=log, stderr=log) as portal:
        try:
            wait_for(lambda: bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                     'NameHasOwner', GLib.Variant('(s)', (name,)), None, 0, 1000, None).unpack()[0], portal)
            bus.call_sync(name, '/org/freedesktop/portal/desktop', 'org.freedesktop.portal.FileChooser', 'OpenFile',
                          GLib.Variant('(ssa{sv})', ('', 'Attach', opts)), None, 0, 5000, None)
            GLib.timeout_add_seconds(14, loop.quit)
            loop.run()
            assert replies and replies[0][0] == 0, replies
            assert sorted(replies[0][1]['uris']) == [(folder / f).as_uri() for f in ('a.txt', 'b.txt')]
            print('PASS XDG desktop portal → cold Files → selected URIs', flush=True)
        except Exception:
            print((home/'xdp.log').read_text()[-2000:])
            raise
        finally:
            portal.terminate()


def exercise(home):
    exe = home / 'data/atmos-files/current/atmos'
    addr = home / 'atmos-files/picker.sock'
    folder = home / 'sample'
    folder.mkdir()
    for name in ('a.txt', 'b.txt', 'other.png'):
        (folder / name).touch()

    def choose(title, **options):
        request = dict(kind='open', currentFolder=str(folder), title=title) | options
        with socket.socket(socket.AF_UNIX) as sock:
            sock.settimeout(10)
            sock.connect(str(addr))
            sock.sendall((json.dumps(request) + '\n').encode())
            return json.loads(sock.makefile().readline())

    with (home / 'kwin.log').open('w') as log, subprocess.Popen(
            ['kwin_wayland', '--virtual', '--no-lockscreen', '--socket', 'af-test'], stdout=log, stderr=log) as kwin:
        try:
            wait_for((home / 'af-test').is_socket, kwin)
            with subprocess.Popen([exe, '--ozone-platform=wayland', '--disable-gpu', '--portal-picker']) as app:
                try:
                    wait_for(addr.is_socket, app)
                    assert addr.stat().st_mode & 0o777 == 0o600
                    assert (addr.parent.stat().st_mode & 0o777) == 0o700
                    response = choose('Attach', multiple=True, filters=[dict(name='Text', globs=['*.txt'])])
                    assert sorted(response['uris']) == [(folder / f).as_uri() for f in ('a.txt', 'b.txt')], response
                    print('PASS filtered multi-file attachment', flush=True)
                    assert choose('Directory', directory=True)['uris'] == [folder.as_uri()]
                    assert choose('Save', kind='save', currentName='new file.txt')['uris'] == [(folder / 'new file.txt').as_uri()]
                    assert not (folder / 'new file.txt').exists()
                    assert choose('Cancel')['response'] == 1
                    assert choose('Close')['response'] == 1
                    print('PASS folder, save as, cancel, window close', flush=True)
                    subprocess.run([exe, '--ozone-platform=wayland', '--disable-gpu'], check=True, timeout=6)
                    prefs = home / 'config/xdg-desktop-portal/kde-portals.conf'
                    wait_for(prefs.is_file, app)
                    assert 'FileChooser=atmosfiles;kde;' in prefs.read_text()
                    assert choose('Close')['response'] == 1
                    assert app.poll() is None
                    print('PASS manager switch and concurrent picker close', flush=True)
                finally:
                    if app.poll() is None:
                        app.terminate()
            portal_attachment(home, folder)
            for _ in range(140):
                if not addr.exists():
                    break
                time.sleep(.1)
            assert not addr.exists(), 'picker left running after last request'
        finally:
            kwin.terminate()


def main(runtime):
    with tempfile.TemporaryDirectory(prefix='af-smoke-') as tmp:
        home = Path(tmp)
        app = home / 'data/atmos-files/current'
        env = dict(PATH='/usr/bin:/bin', HOME=tmp, XDG_RUNTIME_DIR=tmp, XDG_DATA_HOME=str(home/'data'),
                   XDG_CONFIG_HOME=str(home/'config'), XDG_CURRENT_DESKTOP='KDE', XDG_SESSION_TYPE='wayland',
                   WAYLAND_DISPLAY='af-test', LANG='C.UTF-8')
        subprocess.run(['bash', STANDALONE/'install.sh', '--fork'], env=env, check=True, stdout=subprocess.DEVNULL)
        shutil.copytree(runtime, app, symlinks=True, ignore=lambda d, names: ['core'] if Path(d) == runtime/'resources/app' else [])
        core = app/'resources/app/core'
        shutil.copytree(ROOT/'core', core)
        (core/'files-standalone.js').write_text((STANDALONE/'files-standalone.js').read_text() + DRIVER)
        bus = home/'bus.conf'
        bus.write_text('<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen>'
                       f'<servicedir>{home}/data/dbus-1/services</servicedir>'
                       '<policy context="default"><allow send_destination="*"/><allow receive_sender="*"/>'
                       '<allow own="*"/></policy></busconfig>')
        subprocess.run(['dbus-run-session', f'--config-file={bus}', '--', 'python3', '-I', __file__, '--exercise'],
                       env=env, check=True, timeout=90)
        if len(sys.argv) == 3:
            with Path(sys.argv[2]).open('xb') as shot:
                shot.write((home/'attach.png').read_bytes())


if __name__ == '__main__':
    if sys.argv[1] == '--exercise':
        assert os.environ['WAYLAND_DISPLAY'] == 'af-test' and Path.home().name.startswith('af-smoke-')
        exercise(Path.home())
    else:
        main(Path(sys.argv[1]).resolve(strict=True))
