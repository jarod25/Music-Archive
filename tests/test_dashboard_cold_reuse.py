"""A cold zone request can reuse a verified full dashboard snapshot."""
import os
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app import main
from app.dashboard_snapshot import prepare_snapshots, snapshot_path


def test_missing_zone_snapshot_reuses_verified_source_without_warm_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DB", tmp_path / "archive.sqlite3")
    monkeypatch.setattr(main, "MODE", "admin")
    with main.connect() as c:
        c.executemany("INSERT INTO plays(id,ts,uri,title,artist,album,ms,skipped,country) VALUES(?,?,?,?,?,?,?,?,?)", [
            (str(i), ts, f"spotify:track:{i%3}", "Title", "Artist", "Album", 1000+i if i%3 else 0, i%2, "JP")
            for i, ts in enumerate(("1969-12-31T23:59:00+00:00", "2024-01-01T00:00:00+00:00", "2024-03-31T00:59:59+00:00", "2024-03-31T01:00:00+00:00", "2024-10-27T00:59:59+00:00", "2024-10-27T01:00:00+00:00", "2024-12-31T23:59:00-05:00", "2027-01-01T00:00:00+00:00"))])
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main, "MODE", "prod")
    calculate = main._calculate_stats
    expected = {z: calculate("all", z, "both", "", "") for z in ("UTC", "Asia/Tokyo", "Europe/Paris")}
    prepare_snapshots(main.DB, main.app.version, calculate)
    for z in ("Asia/Tokyo", "Europe/Paris"):
        snapshot_path(main.DB, z).unlink()
    revision = main._db_revision()
    assert all(main._cached_stats.peek(revision, "all", z, "", "") is None for z in expected)
    calls = []
    def counted(*args, **kwargs):
        calls.append(args)
        return calculate(*args, **kwargs)
    monkeypatch.setattr(main, "_calculate_stats", counted)
    with TestClient(main.app) as client:
        for z in ("Asia/Tokyo", "Europe/Paris", "UTC"):
            for metric in ("ms", "plays"):
                response = client.get("/api/stats", params=dict(tz=z, metric=metric))
                assert response.status_code == 200
                assert response.json() == {**expected[z]["common"], **expected[z][metric]}
        assert not calls
        # A changed revision invalidates both memory and disk sources.
        stat = main.DB.stat()
        os.utime(main.DB, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1000000))
        response = client.get("/api/stats", params={"tz": "Asia/Tokyo"})
        assert response.status_code == 200
        assert response.json() == {**expected["Asia/Tokyo"]["common"], **expected["Asia/Tokyo"]["ms"]}
        assert len(calls) == 1
