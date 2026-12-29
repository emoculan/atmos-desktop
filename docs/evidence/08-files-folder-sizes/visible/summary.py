"""Convert state changes to one anonymous, path-free row per phase."""
import csv
import json
from pathlib import Path
import sys


def summarize(a):
    stamps = a['stamps']
    first, last = stamps[0], stamps[-1]
    n = len(first['state'])

    def seen(k):
        return next((s['at'] for s in stamps if sum(c in 'ehpcu' for c in s['state']) >= k), None)

    return dict(
        variant=a['variant'], run=a['run'], mode=a['mode'], phase=a['phase'],
        visible=first['visible'], rows=n, list_ms=first['at'], first_ms=seen(1),
        half_ms=seen((n + 1) // 2), numbers_ms=seen(n), settled_ms=a['ready'],
        first_exact=first['state'].count('e'), first_estimate=first['state'].count('h'),
        exact=last['state'].count('e'), capped=last['state'].count('c'),
        unreadable=last['state'].count('u'), unavailable=last['state'].count('x'),
        frames=len(stamps), gap_ms=a['gap'], moves=int(a['order'] or a['scroll'] or a['shifted']),
        incorrect=a['mismatched'], index=int(a['index']), cpu_ms=int(a['cpu_ms']),
        read_B=a['read_bytes'], write_B=a['write_bytes'], io_missing=a['io_missing_processes'],
    )


if __name__ == '__main__':
    source, dest = map(Path, sys.argv[1:])
    rows = [summarize(json.loads(line)) for line in source.read_text().splitlines()]
    with dest.open('x') as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0].keys(), lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
