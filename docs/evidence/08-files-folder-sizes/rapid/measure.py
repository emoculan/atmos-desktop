"""Compare two Files source trees in copies of the same 2.0.26 runtime.

Example: python3 measure.py /tmp/771e7da /path/to/live-tree --rounds 7 \
             --out /tmp/rapid.jsonl
Only temporary homes, runtimes, and the requested JSONL are written.
"""
import argparse
import json
import os
from pathlib import Path
import queue
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

DRIVER = Path(__file__).resolve().with_name("measure.cjs")
HZ = os.sysconf("SC_CLK_TCK")
VERSION = "2.0.26"


def inside(path, directory):
    if not path.resolve().is_relative_to(directory.resolve()):
        raise RuntimeError(f"temporary copy unexpectedly points outside: {path}")


def install_copy(source, tree, runtime):
    shutil.copytree(source, runtime, symlinks=True)
    app = runtime / "resources/app"
    files = app / "core/system/files"
    preload = app / "core/preload.js"
    runner = app / "core/files-standalone.js"
    for name in (app, files, preload, runner):
        inside(name, runtime)
    # Replace the entire owned source subtree, so a helper present only in
    # the installed release cannot accidentally affect either variant.
    if files.is_symlink():
        files.unlink()
    else:
        shutil.rmtree(files)
    shutil.copytree(tree / "core/system/files", files)
    preload.unlink()
    shutil.copy2(tree / "core/preload.js", preload)
    with runner.open("a", encoding="utf8") as stream:
        stream.write("\n;require(process.env.ATMOS_RAPID_DRIVER);\n")


def create_fixture(home):
    def listing(where, base, tiny):
        rows = {}
        halves = {}
        for i in range(5):
            name = f"{chr(65 + i)}-Large-{i + 1}"
            folder = where / name
            for j, half in enumerate(("Half-A", "Half-B")):
                part = folder / half
                part.mkdir(parents=True)
                size = base + i * 13 + j
                data = bytes([65 + i]) * size
                for n in range(1000):
                    (part / f"item-{n:04d}.dat").write_bytes(data)
                if i == 0:
                    halves[half] = size * 1000
            rows[name] = 1000 * (2 * (base + i * 13) + 1)
        small = where / "Z-Small"
        small.mkdir()
        (small / "tiny.txt").write_bytes(b"x" * tiny)
        rows[small.name] = tiny
        return {"location": where.name, "path": str(where), "bytes": rows, "small": small.name}, halves

    overview, halves = listing(home / "Bench/Overview", 31, 73)
    other, _ = listing(home / "Bench/Other", 91, 173)
    nested = {
        "location": "A-Large-1",
        "path": str(Path(overview["path"]) / "A-Large-1"),
        "bytes": halves,
    }
    gtk = home / ".config/gtk-3.0"
    gtk.mkdir(parents=True)
    (gtk / "bookmarks").write_text(
        Path(overview["path"]).as_uri() + " Rapid Overview\n" +
        Path(other["path"]).as_uri() + " Rapid Other\n", encoding="utf8"
    )
    profile = home / ".config/atmos-files"
    profile.mkdir(parents=True)
    (profile / "files-prefs.json").write_text(json.dumps({
        "format": 1, "enabled": True, "hidden": False,
        "sort": {"key": "name", "descending": False},
        "preview": {"on": True, "width": 380},
        "index": {"on": False},
        # Start in Overview, without measuring Bench or Home first.
        "last": overview["path"],
    }), encoding="utf8")
    return {"overview": overview, "nested": nested, "other": other}


def proc_stat(pid):
    try:
        text = Path(f"/proc/{pid}/stat").read_text()
        fields = text[text.rfind(")") + 2:].split()
        # /proc stat fields 4, 14, 15, and 22; utime/stime are process totals,
        # including its worker threads but excluding its children's CPU.
        return int(fields[1]), int(fields[11]) + int(fields[12]), int(fields[19])
    except (OSError, ValueError, IndexError):
        return None


def proc_io(pid):
    try:
        with open(f"/proc/{pid}/io") as stream:
            values = dict(line.strip().split(": ", 1) for line in stream)
        return int(values["read_bytes"]), int(values["write_bytes"])
    except (OSError, ValueError, KeyError):
        return None


class ProcessTree:
    """Keep the most recently observed counters of every process identity.

    Periodic observations cover children that exit between phase boundaries.
    Counters from an unreadable io file are explicitly marked missing; a short-
    lived child that starts/exits between samples may not be observable.
    """
    def __init__(self, root):
        self.root = root
        self.root_start = None
        self.seen = {}

    def sample(self):
        stats = {}
        children = {}
        for entry in os.scandir("/proc"):
            if entry.name.isdigit():
                pid = int(entry.name)
                stat = proc_stat(pid)
                if stat is not None:
                    stats[pid] = stat
                    children.setdefault(stat[0], []).append(pid)
        if self.root in stats:
            if self.root_start is None:
                self.root_start = stats[self.root][2]
            if stats[self.root][2] == self.root_start:
                stack = [self.root]
                while stack:
                    pid = stack.pop()
                    parent, ticks, started = stats[pid]
                    del parent
                    key = (pid, started)
                    previous = self.seen.get(key, (0, None, None))
                    io = proc_io(pid)
                    self.seen[key] = (max(previous[0], ticks),
                                      io[0] if io else previous[1],
                                      io[1] if io else previous[2])
                    stack.extend(children.get(pid, ()))
        return {
            "ticks": sum(value[0] for value in self.seen.values()),
            "read_bytes": sum(value[1] for value in self.seen.values() if value[1] is not None),
            "write_bytes": sum(value[2] for value in self.seen.values() if value[2] is not None),
            "processes_observed": len(self.seen),
            "io_missing_processes": sum(value[1] is None or value[2] is None for value in self.seen.values()),
        }


ZERO = {"ticks": 0, "read_bytes": 0, "write_bytes": 0, "processes_observed": 0, "io_missing_processes": 0}


def deltas(start, end):
    return {
        "cpu_ms": (end["ticks"] - start["ticks"]) * 1000 / HZ,
        "read_bytes": end["read_bytes"] - start["read_bytes"],
        "write_bytes": end["write_bytes"] - start["write_bytes"],
        "processes_observed": end["processes_observed"],
        "io_missing_processes": end["io_missing_processes"],
        "io_complete": end["io_missing_processes"] == 0,
    }


def emit(output, **payload):
    print(json.dumps(payload, separators=(",", ":")), file=output, flush=True)


def run_launch(runtime, home, temporary, fixture_path, launch, identity, output, timeout):
    rt = temporary / "run"
    rt.mkdir(mode=0o700, exist_ok=True)
    env = {
        "PATH": "/usr/bin:/bin", "HOME": str(home),
        "XDG_RUNTIME_DIR": str(rt), "XDG_DATA_HOME": str(home / ".local/share"),
        "XDG_CACHE_HOME": str(home / ".cache"), "XDG_CONFIG_HOME": str(home / ".config"),
        "XDG_STATE_HOME": str(home / ".local/state"), "TMPDIR": str(temporary),
        "LANG": "en_US.UTF-8", "ATMOS_RAPID_DRIVER": str(DRIVER),
        "ATMOS_RAPID_FIXTURE": str(fixture_path), "ATMOS_RAPID_LAUNCH": launch,
    }
    args = [
        "dbus-run-session", "--", str(runtime / "atmos"),
        "--ozone-platform=headless", "--screen-info={1700x950}", "--disable-gpu",
        "--lang=en", "--disable-background-networking", "--disable-dev-shm-usage",
    ]
    env["ATMOS_RAPID_LAUNCH_NS"] = str(time.monotonic_ns())
    env["ATMOS_RAPID_LAUNCH_WALL_MS"] = str(time.time_ns() // 1000000)
    process = subprocess.Popen(
        args, cwd=temporary, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT, text=True, encoding="utf8", errors="replace",
        start_new_session=True, bufsize=1,
    )
    lines = queue.Queue()

    def read_lines():
        for line in process.stdout:
            lines.put(line)
        lines.put(None)

    threading.Thread(target=read_lines, daemon=True).start()
    tracker = None
    baselines = {}
    phases = set()
    validated = False
    done = False
    deadline = time.monotonic() + timeout
    try:
        while time.monotonic() < deadline:
            try:
                line = lines.get(timeout=min(0.10, max(0.01, deadline - time.monotonic())))
            except queue.Empty:
                if tracker:
                    tracker.sample()
                continue
            if line is None:
                break
            if not line.startswith("RAPID "):
                print(line.rstrip(), file=sys.stderr, flush=True)
                continue
            message = json.loads(line[6:])
            event = message["event"]
            if event == "hello":
                tracker = ProcessTree(message["pid"])
                tracker.sample()
            elif event == "begin":
                if tracker is None:
                    raise RuntimeError("missing process tree root")
                baselines[message["phase"]] = tracker.sample()
                process.stdin.write("ACK\n")
                process.stdin.flush()
            elif event == "end":
                if tracker is None:
                    raise RuntimeError("missing process tree root")
                phase = message["phase"]
                if phase in phases:
                    raise RuntimeError("duplicate measured phase: " + phase)
                start = baselines.pop(phase, ZERO if phase in ("startup", "restart") else None)
                if start is None:
                    raise RuntimeError("missing phase boundary: " + phase)
                end = tracker.sample()
                emit(output, kind="phase", **identity, launch=launch, phase=phase,
                     wall_ms=message["wall_ms"], shown_ms=message["shown_ms"], small_ms=message["small_ms"],
                     expected_bytes=message["expected_bytes"], sizes=message["sizes"],
                     verified=message["verified"], **deltas(start, end))
                phases.add(phase)
                process.stdin.write("ACK\n")
                process.stdin.flush()
            elif event == "settled":
                cache = home / ".cache/atmos/folder-sizes-v1.json"
                emit(output, kind="through-idle", **identity,
                     hints_bytes=cache.stat().st_size if cache.exists() else 0,
                     **deltas(ZERO, tracker.sample()))
                process.stdin.write("ACK\n")
                process.stdin.flush()
            elif event == "validated":
                validated = message["exact_direct_bytes"] is True
                emit(output, kind="validation", **identity, launch=launch,
                     exact_direct_bytes=validated, folders=message["folders"])
            elif event == "done":
                done = True
                process.stdin.write("ACK\n")
                process.stdin.flush()
            elif event == "failure":
                raise RuntimeError(message["message"])
        else:
            raise TimeoutError(f"Electron {launch} timed out")
        code = process.wait(timeout=max(1, deadline - time.monotonic()))
        expected = {"startup", "enter-subdir", "back", "unopened"} if launch == "first" else {"restart"}
        if code or not done or phases != expected or (launch == "restart" and not validated):
            raise RuntimeError(f"failed {launch}: exit={code}, done={done}, phases={sorted(phases)}, validation={validated}")
    finally:
        if process.poll() is None:
            # This is the dedicated DBus/Electron process group created above,
            # never the installed application or its user's DBus session.
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
        process.stdin.close()
        process.stdout.close()


def run_case(runtime, identity, output, timeout):
    with tempfile.TemporaryDirectory(prefix="atmos-files-rapid-") as directory:
        temporary = Path(directory)
        home = temporary / "home"
        fixture = create_fixture(home)
        fixture_path = temporary / "fixture.json"
        fixture_path.write_text(json.dumps(fixture), encoding="utf8")
        emit(output, kind="case", **identity, shell_version=VERSION,
             fixture_bytes={key: value["bytes"] for key, value in fixture.items()},
             index_enabled=False, clock_ticks_per_second=HZ)
        for launch in ("first", "restart"):
            run_launch(runtime, home, temporary, fixture_path, launch, identity, output, timeout)
        emit(output, kind="complete", **identity, verified=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path, help="snapshot of fork commit 771e7da")
    parser.add_argument("after", type=Path, help="live development source root")
    parser.add_argument("--rounds", type=int, default=7)
    parser.add_argument("--case", choices=("both", "before", "after"), default="both", help="single variant for smoke tests")
    parser.add_argument("--out", type=Path, help="JSONL output file (stdout by default)")
    parser.add_argument("--timeout", type=int, default=75, help="seconds allowed for each application launch")
    parser.add_argument("--runtime", type=Path, default=Path(os.getenv("ATMOS_FILES_RUNTIME", str(Path.home() / ".local/share/atmos-files/current"))))
    options = parser.parse_args()
    if options.rounds < 1 or options.timeout < 1:
        parser.error("rounds and timeout must be positive")
    source = options.runtime.resolve(strict=True)
    package = json.loads((source / "resources/app/package.json").read_text(encoding="utf8"))
    if package["version"] != VERSION:
        parser.error("runtime must be the installed 2.0.26 release shell")
    trees = {"before": options.before.resolve(strict=True), "after": options.after.resolve(strict=True)}
    for tree in trees.values():
        if not (tree / "core/system/files").is_dir() or not (tree / "core/preload.js").is_file():
            parser.error(f"invalid Files source tree: {tree}")
    output = options.out.open("x", encoding="utf8") if options.out else sys.stdout
    # Install each package once. Every pair still gets a fresh profile and
    # fixture. Recopying the executable on every run distorts storage I/O.
    packages = tempfile.TemporaryDirectory(prefix="atmos-files-packages-")
    try:
        for variant, tree in trees.items():
            if options.case in ("both", variant):
                install_copy(source, tree, Path(packages.name) / variant)
        for round_number in range(1, options.rounds + 1):
            order = ("before", "after") if round_number % 2 else ("after", "before")
            for variant in order:
                if options.case not in ("both", variant):
                    continue
                identity = {"round": round_number, "variant": variant}
                print(f"ROUND {round_number} {variant}", file=sys.stderr, flush=True)
                try:
                    run_case(Path(packages.name) / variant, identity, output, options.timeout)
                except Exception as error:
                    emit(output, kind="failure", **identity, message=str(error))
                    raise
    finally:
        packages.cleanup()
        if output is not sys.stdout:
            output.close()


if __name__ == "__main__":
    main()
