"""Opt-in synthetic benchmark instrumentation; not imported by the application."""
from contextlib import contextmanager
import json
import os
from pathlib import Path


@contextmanager
def node_endpoint_profile(path):
    """Record completed child executable high-water marks during sequential requests."""
    script = Path(__file__).resolve().parents[1] / "tests" / "node-peak-rss.cjs"
    names = ("NODE_OPTIONS", "MUSIC_ARCHIVE_BENCHMARK_NODE_METRICS")
    saved = {name: os.environ.get(name) for name in names}
    previous = saved["NODE_OPTIONS"] or ""
    os.environ["NODE_OPTIONS"] = (previous+" " if previous else "")+"--require="+json.dumps(str(script))
    os.environ["MUSIC_ARCHIVE_BENCHMARK_NODE_METRICS"] = str(path.resolve())
    offset = 0
    def collect():
        nonlocal offset
        if not path.exists():
            return []
        with path.open("rb") as file:
            file.seek(offset)
            lines = file.readlines()
            offset = file.tell()
        return [json.loads(line) for line in lines]
    try:
        yield collect
    finally:
        for name, value in saved.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value
