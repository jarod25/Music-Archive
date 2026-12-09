"""Owner-only rebinding of verified snapshot copies to a new SQLite file identity.

No network endpoint or request-time hashing. The manifest is trusted deployment
metadata, not an authentication signature. Stop writers and the public service.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

from . import analysis_snapshot as analyses
from . import dashboard_snapshot as dashboards

MANIFEST_BYTES = 16 * 1024
FORMAT = 1


def manifest_path(db):
    return db.with_name(db.name + ".snapshot-transfer.json")


def _read_bounded(path, limit):
    with path.open("rb") as file:
        raw = file.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("Snapshot transfer file exceeds its size limit.")
    return raw


def _digest(db, signature):
    with db.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    if dashboards._signature(db) != signature:
        raise ValueError("Database changed during snapshot transfer verification.")
    return digest


def _allowed(db):
    # Paths are constructed only from the finite, existing snapshot allowlists.
    return {**{dashboards.snapshot_path(db, zone).name: (dashboards.snapshot_path(db, zone), dashboards.MAX_BYTES)
               for zone in dashboards.ZONES},
            **{analyses.snapshot_path(db, key).name: (analyses.snapshot_path(db, key), analyses.MAX_BYTES)
               for key in analyses.KEYS}}


def _checked_data(raw, signature, version):
    data = json.loads(raw)
    if (not isinstance(data, dict) or data.get("database") != signature or
            data.get("version") != version or data.get("format") != 1):
        raise ValueError("Snapshot is stale or incompatible; prepare it again before transfer.")
    return data


def _stage(path, raw):
    temp = None
    try:
        with NamedTemporaryFile(dir=path.parent, prefix=path.name + ".", delete=False) as file:
            temp = Path(file.name)
            file.write(raw)
            file.flush()
            os.fsync(file.fileno())
        return temp
    except BaseException:
        if temp is not None:
            temp.unlink(missing_ok=True)
        raise


def _encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


def seal(db, version):
    """Record the exact DB bytes and allowlisted sidecar bytes before copying."""
    signature = dashboards._signature(db)
    if signature is None:
        raise ValueError("Checkpoint the database and stop writers before transfer.")
    digest = _digest(db, signature)
    files = {}
    for name, (path, limit) in _allowed(db).items():
        try:
            raw = _read_bounded(path, limit)
        except FileNotFoundError:
            continue
        _checked_data(raw, signature, version)
        files[name] = hashlib.sha256(raw).hexdigest()
    if not files:
        raise ValueError("No prepared snapshots found.")
    manifest = dict(format=FORMAT, version=version, database=signature,
                    sha256=digest, files=files)
    path = manifest_path(db)
    temp = _stage(path, _encode(manifest))
    try:
        if dashboards._signature(db) != signature:
            raise ValueError("Database changed during snapshot transfer verification.")
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)
    return len(files)


def rebind(db, version):
    """Verify exact copies, then replace only their file-identity metadata."""
    signature = dashboards._signature(db)
    if signature is None:
        raise ValueError("Checkpoint the database and stop writers before transfer.")
    manifest = json.loads(_read_bounded(manifest_path(db), MANIFEST_BYTES))
    allowed = _allowed(db)
    if (not isinstance(manifest, dict) or manifest.get("format") != FORMAT or
            manifest.get("version") != version or
            not isinstance(manifest.get("database"), list) or
            len(manifest["database"]) != 4 or
            not isinstance(manifest.get("files"), dict) or not manifest["files"] or
            not set(manifest["files"]).issubset(allowed)):
        raise ValueError("Invalid or incompatible snapshot transfer manifest.")
    if _digest(db, signature) != manifest.get("sha256"):
        raise ValueError("Database SHA-256 mismatch; refusing to rebind snapshots.")
    staged = []
    try:
        # Validate every supplied file before publishing any replacement. Keep
        # only one decoded result in memory at a time; stage bounded files on disk.
        for name, digest in manifest["files"].items():
            path, limit = allowed[name]
            raw = _read_bounded(path, limit)
            if hashlib.sha256(raw).hexdigest() != digest:
                raise ValueError("Snapshot SHA-256 mismatch; refusing to rebind snapshots.")
            data = _checked_data(raw, manifest["database"], version)
            data["database"] = signature
            encoded = _encode(data)
            if len(encoded) > limit:
                raise ValueError("Rebound snapshot exceeds its size limit.")
            staged.append((path, _stage(path, encoded)))
        if dashboards._signature(db) != signature:
            raise ValueError("Database changed during snapshot transfer verification.")
        for path, temp in staged:
            os.replace(temp, path)
        return len(staged)
    finally:
        for _, temp in staged:
            temp.unlink(missing_ok=True)


def run():
    from .main import app
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("seal", "rebind"))
    parser.add_argument("--db", type=Path, required=True)
    args = parser.parse_args()
    try:
        count = (seal if args.action == "seal" else rebind)(args.db, app.version)
    except (ValueError, OSError, RecursionError) as exc:
        parser.error(str(exc))
    print(f"{args.action}: {count} snapshot files")


if __name__ == "__main__":
    run()
