import json
import shutil
import sqlite3

import pytest

from app import analysis_snapshot as analyses, dashboard_snapshot as dashboards
from app import snapshot_transfer as transfer

VERSION = "synthetic"


def revision(db):
    return (str(db), *dashboards._signature(db))


@pytest.fixture
def prepared(tmp_path, monkeypatch):
    db = tmp_path / "source" / "archive.sqlite3"
    db.parent.mkdir()
    with sqlite3.connect(db) as c:
        c.execute("CREATE TABLE data (value INTEGER)")
        c.execute("INSERT INTO data VALUES (1)")
    # Use the actual sidecar format, but synthetic results to isolate transfer.
    monkeypatch.setattr(dashboards, "_zone_signature", lambda zone: zone)
    monkeypatch.setattr(analyses, "runtime_signature", lambda: "synthetic-runtime")
    def stats(*args):
        return {"common": {"tz": args[1], "since": "", "until": ""}, "ms": {}, "plays": {}}
    def analysis(params):
        return dict(collection={}, history={}, annual=[], replayed=[], months=[],
                    most_replayed=[], rows=[], offset=0, page_size=50, total=0)
    dashboards.prepare_snapshots(db, VERSION, stats)
    analyses.prepare_analysis_snapshots(db, VERSION, analysis)
    assert transfer.seal(db, VERSION) == 24
    target = tmp_path / "target" / db.name
    shutil.copytree(db.parent, target.parent)
    return db, target


def test_transfer_rebind_preserves_all_results_and_runtime_checks(prepared, monkeypatch):
    source, target = prepared
    for zone in dashboards.ZONES:
        assert dashboards.load_snapshot(target, zone, VERSION, revision(target)) is None
    assert transfer.rebind(target, VERSION) == 24
    for zone in dashboards.ZONES:
        assert dashboards.load_snapshot(target, zone, VERSION, revision(target)) == dashboards.load_snapshot(source, zone, VERSION, revision(source))
        assert dashboards.load_snapshot(target, zone, VERSION, revision(target)) is not None
    for key in analyses.KEYS:
        assert analyses.load_analysis_snapshot(target, VERSION, revision(target), key) == analyses.load_analysis_snapshot(source, VERSION, revision(source), key)
        assert analyses.load_analysis_snapshot(target, VERSION, revision(target), key) is not None
    monkeypatch.setattr(analyses, "runtime_signature", lambda: "different")
    assert analyses.load_analysis_snapshot(target, VERSION, revision(target), next(iter(analyses.KEYS))) is None
    monkeypatch.setattr(dashboards, "_zone_signature", lambda zone: "different")
    assert dashboards.load_snapshot(target, "UTC", VERSION, revision(target)) is None


def test_rebind_rejects_changed_db_before_writes(prepared):
    _, target = prepared
    path = dashboards.snapshot_path(target, "UTC")
    before = path.read_bytes()
    with sqlite3.connect(target) as c:
        c.execute("UPDATE data SET value=2")
    with pytest.raises(ValueError, match="Database SHA-256 mismatch"):
        transfer.rebind(target, VERSION)
    assert path.read_bytes() == before


def test_rebind_rejects_changed_last_sidecar_without_partial_publication(prepared):
    _, target = prepared
    manifest = json.loads(transfer.manifest_path(target).read_bytes())
    names = list(manifest["files"])
    first = target.parent / names[0]
    last = target.parent / names[-1]
    before = first.read_bytes()
    last.write_bytes(last.read_bytes() + b" ")
    with pytest.raises(ValueError, match="Snapshot SHA-256 mismatch"):
        transfer.rebind(target, VERSION)
    assert first.read_bytes() == before
    assert not list(target.parent.glob(first.name + ".*"))


def test_seal_rejects_stale_and_rebind_rejects_unlisted_paths(prepared):
    source, target = prepared
    path = transfer.manifest_path(target)
    manifest = json.loads(path.read_bytes())
    manifest["files"]["../outside.json"] = "x"
    path.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="Invalid or incompatible"):
        transfer.rebind(target, VERSION)
    with sqlite3.connect(source) as c:
        c.execute("UPDATE data SET value=2")
    with pytest.raises(ValueError, match="Snapshot is stale"):
        transfer.seal(source, VERSION)


def test_rebind_rejects_active_journal(prepared):
    _, target = prepared
    target.with_name(target.name + "-wal").write_bytes(b"active")
    with pytest.raises(ValueError, match="Checkpoint"):
        transfer.rebind(target, VERSION)
