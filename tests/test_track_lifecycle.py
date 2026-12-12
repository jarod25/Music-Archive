"""Exercise the selected-track SQLite index path and shared JS reducer."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sqlite3

from app import main


def test_track_lifecycle_indexed_prod_matches_owner_and_caches_context(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "life.sqlite3")
    uri = "spotify:track:life"
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    rows = []
    counts = [1,1,2,8,9,4,2,1] + [0]*14 + [8,9,4,2,1,1,1,1,1,1]
    def event(identity, week, day, hour, ms):
        return dict(ts=(start+timedelta(days=week*7+day,hours=hour)).isoformat(),
                    spotify_track_uri=identity, ms_played=ms, master_metadata_track_name=identity,
                    master_metadata_album_artist_name="Fixture")
    for w, count in enumerate(counts):
        rows.extend(event("spotify:track:other",w,d,1,3600000) for d in range(7))
        rows.extend(event(uri,w,j%3,j+2,180000) for j in range(count))
    main.import_archive(json.dumps(rows).encode(), "history.json")
    header = "Track URI,Track Name,Added At\n"
    main.import_archive((header + f"{uri},Life,2024-01-01T02:00:00Z\n").encode(), "MyAuDHD.csv")
    main.import_archive((header + f"{uri},Life,2024-12-01T00:00:00Z\n").encode(), "All.csv")
    owner = main.aggregate_analysis("track-lifecycle", entity=uri)
    assert owner["plays"] == 57
    assert owner["metrics"]["cycles"] == 2
    assert owner["metrics"]["longest_dormancy_days"] == 105
    assert owner["episodes"][1]["phase"] == "resurgence"
    assert [r["plays_before_addition"] for r in owner["addition_counts"]] == [0,57]
    with sqlite3.connect(main.DB) as c:
        plan = c.execute("EXPLAIN QUERY PLAN SELECT ts,uri,ms FROM plays WHERE uri=? AND ms>0", (uri,)).fetchall()
        assert any("plays_uri" in r[-1] for r in plan)
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main, "MODE", "prod")
    assert main.aggregate_analysis("track-lifecycle", entity=uri) == owner
    revision = main._activity_revision()
    assert main._activity_days.peek(revision, "prod") is not None
    other = main.aggregate_analysis("track-lifecycle", entity="spotify:track:other")
    assert other["plays"] == 224
    assert main._activity_days.peek(revision, "prod") is not None
