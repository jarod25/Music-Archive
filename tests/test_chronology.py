"""Cross-check added chronology fields through the actual SQLite / Node bridge."""
import json
import sqlite3
from contextlib import closing

from app import main
from app.analysis_key import analysis_params


def test_chronology_owner_prod_and_narrow_projection(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "archive.sqlite3")
    uri = "spotify:track:chronology"
    def event(ts, ms):
        return dict(ts=ts, ms_played=ms, master_metadata_track_name="Chronology",
                    master_metadata_album_artist_name="Fixture", spotify_track_uri=uri)
    history = [event("2024-01-01T00:00:00Z", 1000), event("2024-01-02T00:00:00Z", 1000),
               event("2024-02-01T00:00:00Z", 1000), event("2023-01-01T00:00:00Z", 0)]
    assert main.import_archive(json.dumps(history).encode(), "history.json")["plays"] == 4
    header = "Track URI,Track Name,Artist Name(s),Added At,Album Release Date\n"
    for filename, added, release in (("All.csv", "2024-10-01T12:00:00Z", "2020-03"),
                                     ("MyAuDHD.csv", "2024-01-03T00:00:00Z", "2021")):
        csv = header + f"{uri},Chronology,Fixture,{added},{release}\n"
        assert main.import_archive(csv.encode(), filename)["entries"] == 1
    entity = json.dumps(["tracks", uri], separators=(",", ":"))
    search = analysis_params("search", q="Chronology", type="tracks", entity=entity)
    collection = analysis_params("collection-listening", mode="matched")
    expected = main._calculate_analysis(search)
    assert expected == main._calculate_analysis(search, narrow_collections=False)
    detail = expected["detail"]
    assert detail["chronology"] == {
        "first": "2024-01-01T00:00:00.000Z", "last": "2024-02-01T00:00:00.000Z",
        "first_added": "2024-01-03T00:00:00.000Z", "delay_days": 2,
        "album_release_dates": ["2020-03", "2021"], "album_release_date_count": 2,
    }
    assert {r["name"]: r["added_at"] for r in detail["collections"]} == {
        "All": "2024-10-01T12:00:00.000Z", "MyAuDHD": "2024-01-03T00:00:00.000Z"}
    aggregate = main._calculate_analysis(collection)
    assert aggregate["collection_tracks"] == 1 and aggregate["history_events"] == 3
    assert aggregate["plays_before_addition"] == 2 and aggregate["median_signed_delay_days"] == 2
    assert aggregate["largest_addition_days"] == [{"day": "2024-01-03", "tracks": 1}]
    with closing(sqlite3.connect(main.DB)) as c:
        assert c.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0] == 0
        assert c.execute("PRAGMA journal_mode=DELETE").fetchone()[0] == "delete"
    monkeypatch.setattr(main, "MODE", "prod")
    assert main.aggregate_analysis("search", q="Chronology", type="tracks", entity=entity)["detail"] == detail
    public = main.aggregate_analysis("collection-listening", mode="matched")
    assert public["median_signed_delay_days"] == 2
    assert public["plays_before_addition"] == 2
    assert public["rows"][0]["last"] == "2024-02-01"
