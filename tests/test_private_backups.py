import json
import zipfile
import pytest
from app import main
from scripts.validate_private_backups import compare_private_backups, sqlite_roundtrip


def test_private_backup_roundtrips(tmp_path, monkeypatch):
    event = dict(ts="2024-01-01T00:00:00Z", ms_played=1200,
                 master_metadata_track_name="Synthetic track", spotify_track_uri="spotify:track:demo")
    zero = {**event, "ts":"2024-01-01T00:01:00Z", "ms_played":0}
    path = tmp_path/"fixture.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("a.json", json.dumps([event, zero]))
        z.writestr("b.json", json.dumps([event]))
    database = tmp_path/"archive.sqlite3"
    monkeypatch.setattr(main, "DB", database)
    monkeypatch.setattr(main, "MODE", "admin")
    assert main.import_archive(path.read_bytes(), "history.zip")["plays"] == 2
    collections = tmp_path / "collections.zip"
    with zipfile.ZipFile(collections, "w") as z:
        z.writestr("Synthetic.csv", "Track URI,Track Name,Artist Name(s)\nspotify:track:demo,Synthetic track,Artist\n")
        z.writestr("saved_albums.csv", "Album URI,Album Name\nspotify:album:demo,Album\n")
    assert main.import_archive(collections.read_bytes(), "collections.zip")["entries"] == 1
    destination = tmp_path/"restored.sqlite3"
    result = compare_private_backups(path, database, destination, 2, 1200, collections=collections)
    assert set(result["dev"]) == {"json", "gzip"}
    assert result["sqlite"]["tables"] >= 8
    assert all(result["dev"][kind]["bytes"] > 0 for kind in ("json", "gzip"))
    with pytest.raises(ValueError, match="must not exist"):
        sqlite_roundtrip(database, destination)
