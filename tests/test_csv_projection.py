"""CSV column projection preserves alias, duplicate-header and short-row semantics."""
import csv
import io
import json

import pytest

from app import main


def test_csv_projection_aliases_and_snapshots(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "projection.sqlite3")
    headings = ["Track URI", "URI du titre", "Track Name", "Nom du titre",
                "Artist Name(s)", "Nom(s) de l'artiste", "Track Name",
                "Album Name", "Duration (ms)", "Added At", "Album Release Date",
                "ISRC", "Album URI", "Artist URI(s)", "Album Image URL", "Extra"]
    lines = [
        ["spotify:track:a", "spotify:track:ignored", "Ignored", "Titre", "", "Artiste",
         "Last, title\nline", "Album", "1234", "2024-01-01T00:00:00Z", "2020", "Code",
         "spotify:album:a", "spotify:artist:a", "https://i.scdn.co/image/abc123", "ignored"],
        [],
        ["", "spotify:track:b", "Ignored", "Titre B", "Artist", "Alt"],
        ["spotify:track:c"],
        ["", "", "Ignored", "", "", "", ""],
    ]
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    writer.writerow(headings)
    writer.writerows(lines)
    raw = stream.getvalue().encode("utf-8-sig")
    with main.connect() as c:
        assert main.import_csv(c, "Synthetic", raw) == 3
        rows = [tuple(r) for r in c.execute("SELECT uri,title,artist,album,duration,added,release_date,isrc,album_uri,artist_uris,artwork FROM entries ORDER BY position")]
        assert rows == [
            ("spotify:track:a", "Last, title\nline", "Artiste", "Album", 1234, "2024-01-01T00:00:00+00:00", "2020", "Code", "spotify:album:a", "spotify:artist:a", "https://i.scdn.co/image/abc123"),
            ("spotify:track:b", "Titre B", "Artist", None, 0, None, None, None, None, None, None),
            ("spotify:track:c", "Unknown track", None, None, 0, None, None, None, None, None, None),
        ]
        versions = c.execute("SELECT tracks_json FROM playlist_snapshots ORDER BY version").fetchall()
        assert len(versions) == 1
        assert json.loads(versions[0][0]) == [dict(uri=r[0], title=r[1], artist=r[2]) for r in rows]
        assert main.import_csv(c, "Synthetic", raw) == 3
        assert c.execute("SELECT count(*) FROM playlist_snapshots").fetchone()[0] == 1
        with pytest.raises(ValueError, match="Unrecognized Exportify CSV"):
            main.import_csv(c, "Invalid", b"Track URI\nspotify:track:x\n")


def test_snapshot_comparison_preserves_order_duplicates_and_metadata_rules(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "snapshot.sqlite3")
    track = dict(uri="spotify:track:a", title="A", artist="Artist")
    local = dict(uri=None, title="Local", artist="Artist")
    with main.connect() as c:
        pid = c.execute("INSERT INTO playlists(name) VALUES (?)", ("Synthetic",)).lastrowid
        def capture(rows):
            main.capture_snapshot(c, pid, rows, "2026-01-01T00:00:00.000Z")
            return c.execute("SELECT count(*) FROM playlist_snapshots").fetchone()[0]
        assert capture([track, local, track]) == 1
        assert capture([{**track, "title": "Renamed"}, local, track]) == 1
        assert capture([local, track, track]) == 2
        assert capture([local, track]) == 3
        assert capture([{**local, "title": "Changed"}, track]) == 4
        assert capture([{**local, "title": "Changed"}, track]) == 4
