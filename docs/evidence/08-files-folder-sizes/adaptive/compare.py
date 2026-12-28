"""Compare two native packages, including CPU of waited children and helper activity."""
import os
from pathlib import Path
import runpy
import sys
import threading
import time

here = Path(__file__).resolve().parent
native = runpy.run_path(str(here.parent / 'native/compare.py'))
visible = native['visible']
rapid = native['rapid']
deltas = rapid['deltas']


def active_helpers(pid):
    # Native scans are direct children of Electron worker threads. A paused
    # helper is still a process but is not performing a scan.
    children = set()
    for file in (Path('/proc') / str(pid) / 'task').glob('*/children'):
        try:
            children.update(file.read_text().split())
        except FileNotFoundError:
            continue
    count = 0
    for child in children:
        root = Path('/proc') / child
        try:
            if not os.readlink(root / 'exe').endswith('/host/atmos-folder-scan'):
                continue
            state = (root / 'stat').read_text().rsplit(')', 1)[1].split()[0]
            if state not in ('T', 't', 'Z', 'X'):
                count += 1
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue
    return count


class ObservedTree(native['ProcessTree']):
    def __init__(self, pid):
        super().__init__(pid)
        self.stop = threading.Event()
        self.peak = 0
        self.thread = threading.Thread(target=self.observe, daemon=True)
        self.thread.start()

    def observe(self):
        while not self.stop.wait(0.025):
            self.peak = max(self.peak, active_helpers(self.root))

    def sample(self):
        point = super().sample()
        point['peak'] = self.peak
        self.peak = 0
        return point


def launch(*args):
    observers = []

    def start(pid):
        tracker = ObservedTree(pid)
        observers.append(tracker)
        return tracker

    rapid['ProcessTree'] = start
    rapid['ZERO']['at'] = time.monotonic_ns()
    try:
        visible['launch'](*args)
    finally:
        for observer in observers:
            observer.stop.set()
            observer.thread.join()


def counters(start, end):
    row = deltas(start, end)
    row['elapsed_ms'] = round((end['at'] - start['at']) / 1e6, 1)
    row['waited_cpu_ms'] = (end['waited'] - start.get('waited', 0)) * 1000 / rapid['HZ']
    row['observed_peak'] = end['peak']
    return row


if __name__ == '__main__':
    if len(sys.argv) >= 4:
        binary = 'core/system/files/host/atmos-folder-scan'
        old, new = [Path(path) / binary for path in sys.argv[2:4]]
        assert all(os.access(p, os.X_OK) for p in (old, new))
        assert old.read_bytes() == new.read_bytes()
    rapid['deltas'] = counters
    visible['main'].__globals__['launch'] = launch
    visible['main']()
