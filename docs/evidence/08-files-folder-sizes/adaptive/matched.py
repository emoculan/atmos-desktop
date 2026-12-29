"""Compare the same fresh route with counters sampled at five seconds."""
import csv
import io
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import time

here = Path(__file__).resolve().parent
bench = runpy.run_path(str(here / 'compare.py'))
visible = bench['visible']
rapid = bench['rapid']
rapid['deltas'] = bench['counters']


def main():
    runtime, before, after, root, a, b, c, output = map(Path, sys.argv[1:])
    paths = [root] + [root / name for name in (a, b, c)]
    assert all(p.parent == root and p.is_dir() and not p.is_symlink() for p in paths[1:])
    os.umask(0o077)
    with tempfile.TemporaryDirectory() as tmp, output.open('x') as stream:
        tmp = Path(tmp)
        original = (here.parent / 'visible/measure.cjs').read_text()
        marker = 'emit({phase, ...result});'
        assert original.count(marker) == 1
        # Delay only the final resource snapshot. Keep all navigation and
        # DOM completion timestamps, including the last return, unchanged.
        (tmp / 'measure.cjs').write_text(original.replace(
            marker, "if (phase === 'back-3') await delay(Math.max(0, startLaunch + 5000 - Date.now())); " + marker))
        visible['launch'].__globals__['HERE'] = tmp
        variants = ['before', 'after']
        for name, tree in zip(variants, (before, after)):
            rapid['install_copy'](runtime, tree, tmp / name)
        writer = csv.writer(stream, lineterminator='\n')
        writer.writerow(['variant', 'run', 'elapsed_ms', 'cpu_ms', 'read_B', 'write_B', 'observed_peak'])
        for i in range(1, 6):
            for name in variants:
                with tempfile.TemporaryDirectory(dir=tmp) as home:
                    buf = io.StringIO()
                    visible['prepare'](Path(home), root, None)
                    bench['launch'](Path(home), tmp / name, name, paths, 'fresh', i, buf)
                    rows = [json.loads(line) for line in buf.getvalue().splitlines()]
                    assert len(rows) == 7 and all(not row['index'] and not row['io_missing_processes'] for row in rows)
                    assert all(set(row['stamps'][-1]['state']) == {'e'} for row in rows)
                    total = [round(sum(row[k] for row in rows), 1)
                             for k in ('elapsed_ms', 'cpu_ms', 'read_bytes', 'write_bytes')]
                    writer.writerow([name, i, *total, max(row['observed_peak'] for row in rows)])
                    stream.flush()
                time.sleep(0.35)
            variants.reverse()


if __name__ == '__main__':
    main()
