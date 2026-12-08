"""Optional owner-generated dashboard results for an unchanged read-only archive.

These are local trusted deployment files, never accepted through HTTP. A missing,
stale, oversized or unreadable file simply falls back to normal calculation.
"""
import hashlib
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from zoneinfo import TZPATH
from importlib import resources

ZONES = ("UTC", "Asia/Tokyo", "Europe/Paris")
MAX_BYTES = 4 * 1024 * 1024
FORMAT = 1


def _signature(db):
    # Owner must checkpoint and stop writers before preparing public data.
    for suffix in ("-wal", "-journal"):
        try:
            if Path(str(db) + suffix).stat().st_size:
                return None
        except FileNotFoundError:
            pass
    s = db.stat()
    return [s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns]


def _zone_signature(zone):
    if zone == "UTC":
        return "utc"
    if zone not in ZONES:
        return None
    for root in TZPATH:
        path = Path(root).joinpath(*zone.split("/"))
        try:
            return hashlib.sha256(path.read_bytes()).hexdigest()
        except FileNotFoundError:
            continue
    try:
        path = resources.files("tzdata.zoneinfo").joinpath(*zone.split("/"))
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except (ImportError, FileNotFoundError, OSError):
        return None


def snapshot_path(db, zone):
    if zone not in ZONES:
        raise ValueError("Unsupported dashboard snapshot zone")
    return db.with_name(db.name + ".stats-" + zone.replace("/", "-") + ".json")


def load_snapshot(db, zone, version, revision):
    if zone not in ZONES:
        return None
    try:
        signature = _signature(db)
        if signature is None or tuple(signature) != tuple(revision[1:]):
            return None
        tz = _zone_signature(zone)
        if tz is None:
            return None
        with snapshot_path(db, zone).open("rb") as file:
            raw = file.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            return None
        data = json.loads(raw)
        if not isinstance(data, dict) or any(data.get(k) != v for k,v in (
            ("format", FORMAT), ("version", version), ("database", signature), ("zone", zone), ("tzdata", tz)
        )):
            return None
        result = data.get("result")
        if not isinstance(result, dict) or set(result) != {"common", "ms", "plays"} or not all(isinstance(v, dict) for v in result.values()):
            return None
        if result["common"].get("tz") != zone or result["common"].get("since") != "" or result["common"].get("until") != "":
            return None
        if _signature(db) != signature:
            return None
        return result
    except (OSError, ValueError, RecursionError, UnicodeError):
        return None


def prepare_snapshots(db, version, calculate, *, calculate_many=None):
    signature = _signature(db)
    if signature is None:
        raise ValueError("Checkpoint the archive before preparing dashboard snapshots.")
    written = []
    signatures = {zone: _zone_signature(zone) for zone in ZONES}
    zones = tuple(zone for zone, value in signatures.items() if value is not None)
    # Capture every timezone revision before the shared calculation. The
    # independent callback remains available for compatibility and parity.
    shared = calculate_many(zones) if calculate_many is not None else None
    if shared is not None and (_signature(db) != signature or
            any(_zone_signature(zone) != signatures[zone] for zone in zones)):
        raise ValueError("Database or timezone data changed during dashboard preparation.")
    for zone in zones:
        tz = signatures[zone]
        result = shared[zone] if shared is not None else calculate("all", zone, "both", "", "")
        if _signature(db) != signature or _zone_signature(zone) != tz:
            raise ValueError("Database or timezone data changed during dashboard preparation.")
        data = dict(format=FORMAT, version=version, database=signature, zone=zone, tzdata=tz, result=result)
        raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(raw) > MAX_BYTES:
            continue
        path = snapshot_path(db, zone)
        temp = None
        try:
            with NamedTemporaryFile(dir=path.parent, prefix=path.name+".", delete=False) as file:
                temp = Path(file.name)
                file.write(raw)
                file.flush()
                os.fsync(file.fileno())
            if _signature(db) != signature:
                raise ValueError("Database changed during dashboard preparation.")
            os.replace(temp, path)
            written.append(path)
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)
    return written
