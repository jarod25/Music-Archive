"""Bounded, owner-generated results for common exact PROD analysis keys."""
import hashlib
import json
import os
import subprocess
from functools import lru_cache
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock

from .analysis_key import analysis_params, planned_analysis_key
from .dashboard_snapshot import ZONES, _signature

FORMAT = 1
MAX_BYTES = 2 * 1024 * 1024
_RUNTIME_LOCK = Lock()


def _prepared_keys():
    for zone in ZONES:
        for kind, options in (
            ("quality", {}), ("history", {}), ("insights", {}),
            ("concentration", {"mode": "tracks", "metric": "ms"}),
            ("lifecycle", {"mode": "tracks", "type": "years"}),
            ("musical-profile", {"mode": "eras", "type": "eras"}),
            ("musical-profile", {"mode": "dna", "type": "years"}),
        ):
            yield planned_analysis_key(analysis_params(kind, tz=zone, **options))[0]


# Constant, finite allowlist; never derive a path from an arbitrary HTTP key.
KEYS = {key: hashlib.sha256(json.dumps(key, separators=(",", ":")).encode()).hexdigest()
        for key in _prepared_keys()}


def snapshot_path(db, key):
    token = KEYS.get(key)
    return db.with_name(db.name + ".analysis-" + token + ".json") if token is not None else None


@lru_cache(maxsize=1)
def _runtime_signature():
    """Intl/ICU/tzdb and locale affect the shared Node analysis results."""
    try:
        raw = subprocess.check_output([
            "node", "-p", "JSON.stringify([process.versions,Intl.DateTimeFormat().resolvedOptions(),Intl.Collator().resolvedOptions()])"
        ], stderr=subprocess.DEVNULL, timeout=5)
        return raw.decode("utf-8").strip() if 0 < len(raw) <= 4096 else None
    except (OSError, subprocess.SubprocessError, UnicodeError):
        return None


def runtime_signature():
    # lru_cache alone allows duplicate initial computations under concurrency.
    with _RUNTIME_LOCK:
        return _runtime_signature()


def _valid_result(key, result):
    if not isinstance(result, dict):
        return False
    kind = dict(key)["kind"]
    if kind == "quality":
        return isinstance(result.get("collection"), dict) and isinstance(result.get("history"), dict)
    if kind == "history":
        return isinstance(result.get("annual"), list) and isinstance(result.get("replayed"), list)
    if kind == "insights":
        return isinstance(result.get("months"), list) and isinstance(result.get("most_replayed"), list)
    return isinstance(result.get("rows"), list) and all(type(result.get(name)) is int for name in ("offset", "page_size", "total"))


def load_analysis_snapshot(db, version, revision, key):
    path = snapshot_path(db, key)
    if path is None:
        return None
    try:
        # An absent optional sidecar must not start a Node subprocess.
        with path.open("rb") as file:
            raw = file.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            return None
        data = json.loads(raw)
        if not isinstance(data, dict) or data.get("format") != FORMAT or data.get("version") != version:
            return None
        signature = _signature(db)
        if signature is None or tuple(signature) != tuple(revision[1:]) or data.get("database") != signature:
            return None
        if data.get("key") != [list(pair) for pair in key] or not _valid_result(key, data.get("result")):
            return None
        runtime = runtime_signature()
        if runtime is None or data.get("runtime") != runtime or _signature(db) != signature:
            return None
        return data["result"]
    except (OSError, ValueError, RecursionError, UnicodeError):
        return None


def prepare_analysis_snapshots(db, version, calculate):
    signature = _signature(db)
    if signature is None:
        raise ValueError("Checkpoint the archive before preparing analysis snapshots.")
    runtime = runtime_signature()
    if runtime is None:
        raise ValueError("Unable to fingerprint the Node runtime.")
    written = []
    for key in KEYS:
        result = calculate(dict(key))
        if not _valid_result(key, result):
            raise ValueError("Invalid prepared analysis result.")
        if _signature(db) != signature:
            raise ValueError("Database changed during analysis preparation.")
        raw = json.dumps(dict(format=FORMAT, version=version, database=signature, runtime=runtime,
                              key=key, result=result), ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
        if len(raw) > MAX_BYTES:
            continue
        path = snapshot_path(db, key)
        temp = None
        try:
            with NamedTemporaryFile(dir=path.parent, prefix=path.name+".", delete=False) as file:
                temp = Path(file.name)
                file.write(raw)
                file.flush()
                os.fsync(file.fileno())
            if _signature(db) != signature:
                raise ValueError("Database changed during analysis preparation.")
            os.replace(temp, path)
            written.append(path)
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)
    return written
