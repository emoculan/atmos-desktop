"""Time the visible rows of a local folder in two isolated standalone packages."""
import argparse
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
rapid = runpy.run_path(str(HERE.parent / 'rapid' / 'measure.py'))


def prepare(home, target, hints):
    cfg = home / 'config/atmos-files'
    cfg.mkdir(parents=True)
    (cfg / 'files-prefs.json').write_text(json.dumps({
        'format': 1, 'enabled': True, 'last': str(target), 'hidden': False,
        'sort': {'key': 'name', 'descending': False},
        'preview': {'on': True, 'width': 440}, 'index': {'on': False},
    }))
    (cfg / 'window-state.json').write_text(json.dumps({
        'bounds': {'width': 1600, 'height': 858, 'x': 0, 'y': 0}, 'isMaximized': False,
    }))
    if hints:
        dest = home / 'cache/atmos/folder-sizes-v1.json'
        dest.parent.mkdir(parents=True, mode=0o700)
        shutil.copyfile(hints, dest)
        dest.chmod(0o600)
    (home / 'run').mkdir(mode=0o700)


def launch(home, runtime, variant, paths, mode, run, output, interrupt=0):
    folders = [(p.name, sum(1 for entry in p.iterdir() if not entry.name.startswith('.')
                            and not entry.is_symlink() and entry.is_dir())) for p in paths]
    env = {
        'HOME': str(Path.home()), 'PATH': '/usr/bin:/bin', 'LANG': 'tr_TR.UTF-8',
        'XDG_CONFIG_HOME': str(home / 'config'), 'XDG_CACHE_HOME': str(home / 'cache'),
        'XDG_STATE_HOME': str(home / 'state'), 'XDG_DATA_HOME': str(home / 'data'),
        'TMPDIR': str(home), 'XDG_RUNTIME_DIR': str(home / 'run'),
        'ATMOS_RAPID_DRIVER': str(HERE / 'measure.cjs'), 'MODE': mode,
        'INTERRUPT_MS': str(interrupt),
        'FOLDERS': json.dumps(folders), 'STARTED': str(time.time_ns() // 1000000),
    }
    cmd = ['dbus-run-session', '--', str(runtime / 'atmos'), '--ozone-platform=headless',
           '--screen-info={1920x1080}', '--disable-gpu', '--lang=tr',
           '--disable-background-networking', '--disable-dev-shm-usage',
           '--force-device-scale-factor=1.2']
    baseline = rapid['ZERO']
    done = False
    with subprocess.Popen(cmd, env=env, cwd=home, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True, errors='replace') as process:
        for line in process.stdout:
            if not line.startswith('MEASURE '):
                continue
            row = json.loads(line[8:])
            if row.get('pid'):
                tracker = rapid['ProcessTree'](row['pid'])
                tracker.sample()
            elif row.get('done'):
                done = True
            elif row.get('failed'):
                print('Measurement failed', row.get('phase'), flush=True)
            else:
                point = tracker.sample()
                data = dict(variant=variant, run=run, mode=mode, **row, **rapid['deltas'](baseline, point))
                baseline = point
                print(json.dumps(data, separators=(',', ':')), file=output, flush=True)
                states = row['stamps']
                print(variant, run, mode, row['phase'], states[0]['at'], row['ready'],
                      states[-1]['state'], data['cpu_ms'], flush=True)
    if process.returncode or not done:
        raise RuntimeError('Incomplete run. Check visible folders, window size and standalone runtime.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('runtime', 'before', 'after', 'target'):
        parser.add_argument(name, type=Path)
    parser.add_argument('subfolders', nargs=3)
    parser.add_argument('--rounds', type=int, default=5)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--hints', type=Path)
    parser.add_argument('--interrupt-ms', type=int, default=0,
                        help='Enter the first subfolder this many ms after listing, then go back once.')
    args = parser.parse_args()
    target = args.target.resolve()
    paths = [target] + [target / name for name in args.subfolders]
    if any(p.parent != target or not p.is_dir() or p.is_symlink() for p in paths[1:]):
        parser.error('Select three direct local subfolders.')
    os.umask(0o077)
    with tempfile.TemporaryDirectory() as temp, args.out.open('x') as output:
        base = Path(temp)
        variants = ['before', 'after']
        for name in variants:
            rapid['install_copy'](args.runtime, getattr(args, name), base / name)
        modes = ['fresh', 'profile'] if args.hints else ['fresh']
        for i in range(1, args.rounds + 1):
            for mode in modes:
                for name in variants:
                    with tempfile.TemporaryDirectory(dir=base) as path:
                        home = Path(path)
                        prepare(home, target, args.hints if mode == 'profile' else None)
                        launch(home, base / name, name, paths, mode, i, output, args.interrupt_ms)
                        if mode == 'fresh' and not args.interrupt_ms:
                            launch(home, base / name, name, paths, 'restart', i, output)
                    time.sleep(0.35)
            variants.reverse()
            modes.reverse()


if __name__ == '__main__':
    main()
