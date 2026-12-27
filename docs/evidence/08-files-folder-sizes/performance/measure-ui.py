"""Run in a temporary HOME with an isolated copy of the standalone runtime."""
from pathlib import Path
import os, shutil, sys, tempfile, subprocess
root=Path(__file__).resolve().parent
source=Path(os.getenv('ATMOS_FILES_RUNTIME',Path.home()/'.local/share/atmos-files/current')).resolve()
def run(test, base, mode, output, language):
    runtime=test/'runtime'
    shutil.copytree(source,runtime,symlinks=True)
    app=runtime/'resources/app'
    shutil.copytree(base/'core/system/files',app/'core/system/files',dirs_exist_ok=True)
    shutil.copy2(base/'core/preload.js',app/'core/preload.js')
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
    for n in range(48):
        sub=demo/'Blue'/str(n)
        sub.mkdir()
        for i in range(96):
            (sub/str(i)).write_bytes(b'abcdefgh')
    cfg=home/'.config/gtk-3.0'
    cfg.mkdir(parents=True)
    (cfg/'bookmarks').write_text(demo.as_uri()+' Overview\n'+''.join((demo/n).as_uri()+' '+n+'\n' for n in ['Blue','Green','Empty']))
    rt=test/'run'
    rt.mkdir(mode=0o700)
    env=dict(PATH='/usr/bin:/bin',HOME=str(home),XDG_RUNTIME_DIR=str(rt),XDG_DATA_HOME=str(home/'.local/share'),XDG_CACHE_HOME=str(home/'.cache'),XDG_CONFIG_HOME=str(home/'.config'), XDG_STATE_HOME=str(home/'.local/state'), LANG='tr_TR.UTF-8' if language=='tr' else 'en_US.UTF-8',TMPDIR=str(test),ATMOS_TEST_MAIN=str(root/'measure-ui.cjs'),ATMOS_TEST_CASE=mode,ATMOS_TEST_OUT=str(output))
    args=['dbus-run-session','--',str(runtime/'atmos'),'--ozone-platform=headless','--screen-info={1700x950}','--disable-gpu','--lang='+language,'--disable-background-networking','--disable-dev-shm-usage',str(demo/'Empty')]
    return subprocess.run(args,cwd=test,env=env,timeout=32).returncode

# python3 measure-ui.py <before root> <after root> [rounds]
for i in range(int(sys.argv[3]) if len(sys.argv)>3 else 5):
    cases = [('before',sys.argv[1]),('after',sys.argv[2])]
    if i%2: cases.reverse()
    for name, base in cases:
        print('ROUND', i+1, name, flush=True)
        with tempfile.TemporaryDirectory() as tmp:
            code=run(Path(tmp),Path(base).resolve(),'timing',tmp,'en')
            if code: sys.exit(code)
