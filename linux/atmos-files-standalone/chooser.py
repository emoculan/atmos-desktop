"""Standalone KDE FileChooser: opt-in routing and on-demand Files startup."""
import configparser
import fcntl
import json
import os
from pathlib import Path
import runpy
import socket
import subprocess
import sys
import tempfile
import threading
import time

HOME = Path.home()
CONFIG = Path(os.getenv('XDG_CONFIG_HOME') or HOME / '.config')
DATA = Path(os.getenv('XDG_DATA_HOME') or HOME / '.local/share')
APP = DATA / 'atmos-files'
PREFS = CONFIG / 'xdg-desktop-portal/kde-portals.conf'
STATE = CONFIG / 'atmos-files/chooser.json'
INTERFACE = 'org.freedesktop.impl.portal.FileChooser'
BUS = 'org.freedesktop.impl.portal.desktop.atmosfiles'
PORTAL = DATA / 'xdg-desktop-portal/portals/atmosfiles.portal'
DESCRIPTOR = f'[portal]\nDBusName={BUS}\nInterfaces={INTERFACE};\n'.encode()
LAUNCHER = HOME / '.local/bin/atmos-files'
START_LOCK = threading.Lock()


def supported():
    runner = APP / 'current/resources/app/core/files-standalone.js'
    return (os.access(APP / 'current/atmos', os.X_OK) and runner.is_file()
            and b'--portal-picker' in runner.read_bytes())


def read(file):
    if file.is_symlink():
        raise ValueError(f'Sembolik bağlantı değiştirilmedi: {file.name}')
    return file.read_bytes() if file.exists() else None


def replace(file, content):
    if content is None:
        file.unlink(missing_ok=True)
        return
    file.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=file.parent, delete=False) as out:
        try:
            out.write(content)
            out.flush()
            os.replace(out.name, file)
        finally:
            Path(out.name).unlink(missing_ok=True)


def inherited():
    # Portal preferences are first-match, not merged across directories.
    configs = (os.getenv('XDG_CONFIG_DIRS') or '/etc/xdg').split(':')
    data = (os.getenv('XDG_DATA_DIRS') or '/usr/local/share:/usr/share').split(':')
    for root in [CONFIG, *configs, DATA, *data, '/usr/share']:
        if not Path(root).is_absolute():
            continue
        for name in ('kde-portals.conf', 'portals.conf'):
            file = Path(root) / 'xdg-desktop-portal' / name
            if file.is_file():
                return file.read_bytes()
    return b'[preferred]\ndefault=kde\n'


def routed(source):
    text = source.decode()
    config = configparser.ConfigParser(interpolation=None, delimiters=('=',))
    config.optionxform = str
    config.read_string(text)
    lines = text.splitlines(keepends=True)
    newline = '\r\n' if '\r\n' in text else '\n'
    entry = f'{INTERFACE}=atmosfiles;kde;{newline}'
    start = next((i for i, line in enumerate(lines) if line.strip() == '[preferred]'), None)
    if start is None:
        raise ValueError('Portal ayarlarında [preferred] eksik.')
    end = start + 1
    while end < len(lines) and not lines[end].lstrip().startswith('['):
        if lines[end].partition('=')[0].strip() == INTERFACE:
            lines[end] = entry
            break
        end += 1
    else:
        if not lines[end - 1].endswith('\n'):
            lines[end - 1] += newline
        lines.insert(end, entry)
    return ''.join(lines).encode()


def configure(action):
    STATE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (STATE.parent / 'chooser.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = json.loads(read(STATE) or b'null')
        if not state and action == 'off':
            return 'off'
        current = read(PREFS)
        descriptor = read(PORTAL)
        if state:
            original = state['original'].encode() if state['original'] is not None else None
            expected = state['routed'].encode()
            if current not in (original, expected) or descriptor not in (DESCRIPTOR, None):
                raise ValueError('Portal ayarları elle değiştirildi; üzerine yazılmadı.')
        if action == 'status':
            return 'on' if state and current == expected and descriptor == DESCRIPTOR else 'off'
        if action == 'off':
            if current != original:
                replace(PREFS, original)
            replace(PORTAL, None)
            replace(STATE, None)
            return 'off'
        if 'KDE' not in os.getenv('XDG_CURRENT_DESKTOP', '').upper().split(':'):
            raise ValueError('Bu seçenek KDE oturumu gerektirir.')
        if not supported():
            raise ValueError('Kurulu Atmos Files sürümü dosya seçiciyi desteklemiyor.')
        from gi.repository import Gio  # noqa: F401
        if not state:
            if descriptor is not None:
                raise ValueError('Mevcut atmosfiles.portal değiştirilmedi.')
            expected = routed(inherited())
            state = {'original': current.decode() if current is not None else None, 'routed': expected.decode()}
            replace(STATE, json.dumps(state).encode())
        replace(PORTAL, DESCRIPTOR)
        if current != expected:
            replace(PREFS, expected)
        return 'on'


def connect(asked):
    if not STATE.is_file() or not supported():
        raise OSError('Chooser not available')
    runtime = Path(os.getenv('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}') / 'atmos-files'
    runtime.mkdir(mode=0o700, exist_ok=True)
    info = runtime.lstat()
    if runtime.is_symlink() or not runtime.is_dir() or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise OSError('Unsafe picker directory')
    with START_LOCK:
        deadline = time.monotonic() + 6
        child = None
        while not asked.closed:
            sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                sock.settimeout(1)
                sock.connect(str(runtime / 'picker.sock'))
                return sock
            except (FileNotFoundError, ConnectionRefusedError):
                sock.close()
            if child is None:
                # The Electron process must not inherit the portal service's filesystem sandbox.
                command = (['/usr/bin/systemctl', '--user', 'start', 'atmos-files-picker.service']
                           if sys.argv[1] == 'service' else [LAUNCHER, '--fg', '--portal-picker'])
                child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                         stderr=subprocess.DEVNULL, start_new_session=True)
                threading.Thread(target=child.wait, daemon=True).start()
            if child.poll() not in (None, 0) or time.monotonic() >= deadline:
                break
            time.sleep(.05)
    raise OSError('Picker unavailable')


if __name__ == '__main__':
    try:
        if len(sys.argv) == 2 and sys.argv[1] in ('serve', 'service'):
            portal = runpy.run_path(str(APP / 'atmos-portal'))
            sys.exit(portal['main'](BUS, 'org.freedesktop.impl.portal.desktop.kde', connect))
        if len(sys.argv) != 2 or sys.argv[1] not in ('on', 'off', 'status'):
            sys.exit('atmos-files chooser on|off|status')
        print(configure(sys.argv[1]))
        if sys.argv[1] != 'status':
            print('Değişiklik yeni KDE oturumunda geçerli olur.')
    except (OSError, ValueError, ImportError, configparser.Error) as error:
        sys.exit(str(error))
