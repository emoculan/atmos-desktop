"""Export anonymous timing and process counters per phase."""
import csv
import json
from pathlib import Path
import runpy
import sys

summarize = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'visible/summary.py'))['summarize']


def sample(raw):
    return dict(summarize(raw), elapsed_ms=raw['elapsed_ms'], waited_cpu_ms=int(raw['waited_cpu_ms']))


if __name__ == '__main__':
    source, dest = map(Path, sys.argv[1:])
    rows = [sample(json.loads(line)) for line in source.read_text().splitlines()]
    with dest.open('x') as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0].keys(), lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
