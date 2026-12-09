"""Pin the same synthetic input and expected numbers used for manual MVP 0 acceptance."""
import sqlite3
from contextlib import closing
from pathlib import Path

from app import main

FIXTURES = Path(__file__).with_name("fixtures") / "mvp0"


def test_mvp0_rehearsal_fixture(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "archive.sqlite3")

    def load(relative):
        file = FIXTURES / relative
        result = main.import_archive(file.read_bytes(), file.name)
        assert not result["warnings"]
        return result

    assert load("history.json")["plays"] == 5
    assert load("history.json")["plays"] == 0
    assert load("initial/Acceptance.csv")["entries"] == 2

    baseline = main.stats()
    assert (baseline["events"], baseline["positive_events"], baseline["total_ms"]) == (5, 4, 600000)
    assert baseline["artists"][0]["name"] == "Fixture Artist A"
    assert baseline["artists"][0]["ms"] == 360000
    assert baseline["tracks"][0]["name"] == "Long night"
    assert baseline["tracks"][0]["ms"] == 240000
    assert main.stats(metric="plays")["artists"][0]["plays"] == 3
    assert main.stats(year="2024", tz="UTC")["total_ms"] == 360000
    assert main.stats(year="2024", tz="Europe/Paris")["total_ms"] == 360000
    assert main.stats(year="2024", tz="Asia/Tokyo")["total_ms"] == 240000
    assert main.stats(year="2025", tz="Asia/Tokyo")["total_ms"] == 360000

    assert load("history-update.json")["plays"] == 1
    assert load("history-update.json")["plays"] == 0
    assert load("updated/Acceptance.csv")["entries"] == 3
    load("updated/Acceptance.csv")
    updated = main.stats()
    assert (updated["events"], updated["positive_events"], updated["total_ms"]) == (6, 5, 660000)
    assert (updated["playlists"], updated["library_tracks"]) == (1, 3)
    with closing(sqlite3.connect(main.DB)) as conn:
        assert conn.execute("SELECT count(*) FROM playlist_snapshots").fetchone()[0] == 2
        assert conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0] == 0
        assert conn.execute("PRAGMA journal_mode=DELETE").fetchone()[0] == "delete"
    monkeypatch.setattr(main, "MODE", "prod")
    assert main.stats() == updated
