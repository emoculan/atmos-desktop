"""Run in a temporary HOME with an isolated copy of the standalone runtime."""
from pathlib import Path
import os, shutil, sys, tempfile, subprocess
root=Path(__file__).resolve().parent
source=Path(os.getenv('ATMOS_FILES_RUNTIME',Path.home()/'.local/share/atmos-files/current')).resolve()
def run(test, base, mode, output, language):
    runtime=test/'runtime'
    def skip_core(folder, entries):
        return ['core'] if Path(folder)==source/'resources/app' else []
    shutil.copytree(source,runtime,symlinks=True,ignore=skip_core)
    app=runtime/'resources/app'
    shutil.copytree(base/'core',app/'core',ignore=shutil.ignore_patterns('*.test.*'))
    helpers=base/'linux/atmos-files-standalone'
    shutil.copy2(helpers/'files-standalone.js',app/'core/files-standalone.js')
    shutil.copy2(helpers/'atmos-files-icon.png',app/'core/assets/icon-linux.png')
    subprocess.run(['node',base/'scripts/build/files-folder-scan.cjs',app],check=True)
    runner=app/'core/files-standalone.js'
    assert runner.resolve().is_relative_to(runtime)
    with runner.open('a') as stream:
        stream.write("\n;require(process.env.ATMOS_TEST_MAIN);\n")
    home=test/'home'
    demo=home/'Demo'
    for d in ['Blue/Nested','Green','Empty']:
        (demo/d).mkdir(parents=True)
    (demo/'Blue/Nested/item.txt').write_bytes(b'a'*123)
    (demo/'Green/item.txt').write_bytes(b'b'*234)
    (demo/'plain.txt').write_bytes(b'c'*99)
    cfg=home/'.config/gtk-3.0'
    cfg.mkdir(parents=True)
    (cfg/'bookmarks').write_text(''.join((demo/n).as_uri()+' '+n+'\n' for n in ['Blue','Green','Empty']))
    rt=test/'run'
    rt.mkdir(mode=0o700)
    env=dict(PATH='/usr/bin:/bin',HOME=str(home),XDG_RUNTIME_DIR=str(rt),XDG_DATA_HOME=str(home/'.local/share'),XDG_CACHE_HOME=str(home/'.cache'),XDG_CONFIG_HOME=str(home/'.config'), XDG_STATE_HOME=str(home/'.local/state'), LANG='tr_TR.UTF-8' if language=='tr' else 'en_US.UTF-8',TMPDIR=str(test),ATMOS_TEST_MAIN=str(root/'driver.cjs'),ATMOS_TEST_CASE=mode,ATMOS_TEST_OUT=str(output))
    Path(env['ATMOS_TEST_OUT']).mkdir(exist_ok=True)
    args=['dbus-run-session','--',str(runtime/'atmos'),'--ozone-platform=headless','--screen-info={1700x950}','--disable-gpu','--lang='+language,'--disable-background-networking','--disable-dev-shm-usage',str(demo)]
    return subprocess.run(args,cwd=test,env=env,timeout=32).returncode


if __name__ == '__main__':
    output = Path(tempfile.mkdtemp(prefix='files-pins-')) if len(sys.argv)==1 else Path(sys.argv[1]).resolve()
    print('Screenshots', output, flush=True)
    with tempfile.TemporaryDirectory() as tmp:
        sys.exit(run(Path(tmp), Path.cwd(), 'pins', output, 'tr'))
