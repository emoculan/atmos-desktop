"""Build an isolated standalone candidate and exercise the merged desktop UI."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

repo = Path(__file__).resolve().parents[3]
here = Path(__file__).resolve().parent


def package(runtime):
    source = Path(os.getenv('ATMOS_FILES_RUNTIME', Path.home() / '.local/share/atmos-files/current')).resolve()
    # No stale JS from the previous release, including scripts removed upstream.
    app = source / 'resources/app'
    assert (app / 'core/files-standalone.js').is_file()
    shutil.copytree(source, runtime, symlinks=True, ignore=lambda p, _: ['core'] if Path(p) == app else [])
    target = runtime / 'resources/app'
    assert target.resolve().is_relative_to(runtime.resolve()) and not (target / 'core').exists()
    shutil.copytree(repo / 'core', target / 'core', ignore=shutil.ignore_patterns('*.test.*', 'atmos-folder-scan'))
    standalone = repo / 'linux/atmos-files-standalone'
    shutil.copy2(standalone / 'files-standalone.js', target / 'core/files-standalone.js')
    builder = repo / 'scripts/build/files-folder-scan.cjs'
    if builder.is_file():
        subprocess.run(['node', builder, target], check=True)
    version = json.loads((repo / 'package.json').read_text())['version']
    subprocess.run(['node', standalone / 'verify-candidate.cjs', runtime, version], check=True)
    print('Standalone', version, 'native build', builder.is_file(), flush=True)


def smoke(runtime, output):
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        home = work / 'home'
        demo = home / 'Demo'
        (demo / 'Folder').mkdir(parents=True)
        for name in ('first.png', 'second.png', 'fallback.png'):
            shutil.copyfile(repo / 'core/assets/atmos-mark.png', demo / name)
        (demo / 'Folder/file.txt').write_bytes(b'x' * 123)
        (demo / 'notes.txt').write_bytes(b'notes')
        (work / 'run').mkdir(mode=0o700)
        # Only the temporary Electron entry point is instrumented, then restored.
        runner = runtime / 'resources/app/core/files-standalone.js'
        assert runner.resolve().is_relative_to(runtime.resolve())
        initial = runner.read_bytes()
        env = dict(PATH='/usr/bin:/bin', LANG='tr_TR.UTF-8', HOME=str(home),
                   XDG_RUNTIME_DIR=str(work / 'run'), TMPDIR=temp,
                   XDG_CONFIG_HOME=str(home / '.config'), XDG_DATA_HOME=str(home / '.local/share'),
                   XDG_CACHE_HOME=str(home / '.cache'), XDG_STATE_HOME=str(home / '.local/state'),
                   FILES_SMOKE=str(here / 'smoke.cjs'), FILES_OUTPUT=str(output.resolve()))
        try:
            runner.write_bytes(initial + b'\n;require(process.env.FILES_SMOKE);\n')
            subprocess.run(['dbus-run-session', '--', runtime / 'atmos', '--ozone-platform=headless',
                            '--screen-info={1700x950}', '--disable-gpu', '--lang=tr',
                            '--disable-background-networking', '--disable-dev-shm-usage', demo],
                           cwd=work, env=env, check=True, timeout=30)
        finally:
            runner.write_bytes(initial)
        prefs = json.loads((home / '.config/atmos-files/files-prefs.json').read_text())
        assert not prefs.get('index', {}).get('on', False)
        print('Index off, isolated entry restored')


if __name__ == '__main__':
    work = Path(sys.argv[1]).resolve()
    work.mkdir(exist_ok=False)
    package(work / 'runtime')
    smoke(work / 'runtime', work / 'shots')
