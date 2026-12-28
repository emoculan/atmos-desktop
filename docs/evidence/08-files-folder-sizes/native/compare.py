"""Run the previous visible-row driver with Linux child CPU accounting.

Pass the two prepared resources/app directories as the before and after
sources. Only copies of the supplied runtime are instrumented.
"""
from pathlib import Path
import os
import runpy
import sys
import time

here = Path(__file__).resolve().parent
visible = runpy.run_path(str(here.parent / 'visible/measure.py'))
rapid = visible['rapid']


class ProcessTree:
    """Count live processes exactly once, including their waited-for children.

    Short-lived scanners normally exit between phase boundaries. Linux puts
    their CPU ticks in cutime/cstime and their storage I/O in the waiting
    parent's /proc/PID/io. Do not retain exited PIDs as additional samples.
    """
    def __init__(self, root):
        self.root = root

    def sample(self):
        for _ in range(3):
            point = self.snapshot()
            if not point['io_missing_processes']:
                break
        return point

    def snapshot(self):
        pending = [self.root]
        seen = set()
        ticks = waited = reads = writes = missing = 0
        while pending:
            pid = pending.pop()
            if pid in seen:
                continue
            proc = Path('/proc') / str(pid)
            try:
                text = (proc / 'stat').read_text()
                stat = text[text.rfind(')') + 2:].split()
            except FileNotFoundError:
                if pid == self.root:
                    raise
                missing += 1
                continue
            seen.add(pid)
            ticks += sum(map(int, stat[11:15]))
            waited += sum(map(int, stat[13:15]))
            io = rapid['proc_io'](pid)
            if io is None:
                missing += 1
            else:
                reads += io[0]
                writes += io[1]
            try:
                children = set()
                for task in (proc / 'task').iterdir():
                    try:
                        children.update(map(int, (task / 'children').read_text().split()))
                    except FileNotFoundError:
                        continue
            except FileNotFoundError:
                if pid == self.root:
                    raise
                missing += 1
                continue
            pending.extend(children)
        return dict(ticks=ticks, waited=waited, read_bytes=reads, write_bytes=writes,
                    processes_observed=len(seen), io_missing_processes=missing, at=time.monotonic_ns())


if __name__ == '__main__':
    if len(sys.argv) >= 4:
        program = 'core/system/files/host/atmos-folder-scan'
        assert not (Path(sys.argv[2]) / program).exists()
        assert os.access(Path(sys.argv[3]) / program, os.X_OK)
    deltas = rapid['deltas']

    def timed_launch(*args):
        rapid['ZERO']['at'] = time.monotonic_ns()
        return visible['launch'](*args)

    def include_children(start, end):
        row = deltas(start, end)
        row['elapsed_ms'] = round((end['at'] - start['at']) / 1e6, 1)
        row['waited_cpu_ms'] = (end['waited'] - start.get('waited', 0)) * 1000 / rapid['HZ']
        return row

    # Reuse the same isolated profiles, driver and click sequence on both builds.
    rapid.update(ProcessTree=ProcessTree, deltas=include_children)
    visible['main'].__globals__['launch'] = timed_launch
    visible['main']()
