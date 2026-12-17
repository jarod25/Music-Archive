"""Integration contract: localized labels are not identifiers."""
import json
import subprocess
from urllib.parse import urlencode

from fastapi.testclient import TestClient
from app import main


def test_identity_resolution_dev_admin_prod(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "identity.sqlite3")
    aid, homonym = ["spotify:artist:" + n * 22 for n in "AB"]
    album, other_album = ["spotify:album:" + n * 22 for n in "CD"]
    one, two, three, unlisted, conflict, multi = ["spotify:track:" + n * 22 for n in "EFGHIJ"]
    japanese = "リンキン・パーク"
    header = "Track URI,Track Name,Artist Name(s),Artist URI(s),Album Name,Album URI\n"
    def csv(rows):
        return header + "".join(",".join(row) + "\n" for row in rows)
    files = [
        {"name": "english.csv", "text": csv([
            (one, "Song", "Linkin Park", aid, "Album", album),
            (two, "Other", "Linkin Park", aid, "Album", album),
            (three, "Same name", "Linkin Park", homonym, "Other album", other_album),
            (conflict, "Conflict", "Linkin Park", aid, "Album", album),
            (multi, "Collaboration", "Compilation", aid + ";" + homonym, "Album", other_album),
        ])},
        {"name": "conflicting.csv", "text": csv([(conflict, "Conflict", "Linkin Park", homonym, "Other album", other_album)])},
        {"name": "history.json", "text": json.dumps([
            dict(ts=f"2026-12-17T00:{i:02}:00Z", ms_played=ms, spotify_track_uri=uri,
                 master_metadata_track_name="Title", master_metadata_album_artist_name=name,
                 master_metadata_album_album_name=release)
            for i, (uri, name, release, ms) in enumerate([
                (one, "Linkin Park", "Album", 100), (two, japanese, "アルバム", 200),
                (three, "Linkin Park", "Other album", 300), (unlisted, japanese, "Unknown release", 400),
                (conflict, "Conflicting credit", "Other Album", 500),
                (multi, "Compilation", "Album", 600), (one, "Various Artists", "Album", 700),
                (None, japanese, "Unknown release", 800), (one, japanese, "Album", 0),
            ])
        ])},
    ]
    notes = {**main.empty_notes(), "artist_aliases": [{"id": aid, "name": japanese}]}
    def path(kind, **params):
        return "analysis?" + urlencode(dict(kind=kind, **params))
    paths = ["stats", path("entity", type="artists", entity=aid),
             path("entity", type="artists", entity=japanese), path("entity", type="albums", entity=album),
             path("search", type="artists", q=japanese), path("ranking-history", type="artists", from_year="2026", to_year="2026"),
             path("multi-artists", from_year="2026", to_year="2026", selected=json.dumps([aid, homonym])),
             path("recap", start_a="2026-12-17", end_a="2026-12-17"),
             path("concentration", mode="artists"), path("lifecycle", mode="artists"),
             path("library"), path("playlist-diversity"), path("history"),
             path("musical-profile", mode="dna", type="years"), path("time-machine", start_a="2026-12-17"),
             path("insights"), path("ranking-history", type="albums", from_year="2026", to_year="2026"),
             path("ranking-comparison", type="artists", start_a="2026-12-16", end_a="2026-12-17", start_b="2026-12-17", end_b="2026-12-18"),
             path("search", type="artists", q=japanese, entity=json.dumps(["artists", aid], separators=(",", ":"))),
             path("search", type="tracks", q=japanese), path("search", type="albums", q=japanese),
             path("musical-profile", mode="eras", type="eras"), path("musical-profile", mode="dna", type="persistent"),
             path("musical-chaos", mode="listening"), path("musical-chaos", mode="playlist", id="1"),
             path("collection-listening", mode="matched"), path("archaeology", mode="inactive", type="artists")]
    with TestClient(main.app) as client:
        for f in files:
            res = client.post("/api/import", params={"filename": f["name"]}, content=f["text"])
            assert res.status_code == 200, res.text
        before = client.get("/api/stats").json()
        assert next(r for r in before["artists"] if r["key"] == aid)["ms"] == 100
        main.store_research_notes(notes)
        def collect():
            result = []
            for route in paths:
                response = client.get("/api/" + route)
                assert response.status_code == 200, (route, response.text)
                result.append(response.json())
            return result
        admin = collect()
        assert admin[0]["total_ms"] == before["total_ms"] == 3600
        rows = {r["key"]: r["ms"] for r in admin[0]["artists"]}
        assert rows[aid] == 300 and rows[homonym] == 300 and rows[japanese] == 1200
        assert sum(rows.values()) == 3600
        assert admin[0]["unique_artists"] == 6
        assert admin[1]["total_ms"] == 300 and admin[2]["total_ms"] == 1200
        assert admin[3]["total_ms"] == 1000
        assert any(r["id"] == aid and r["ms"] == 300 for r in admin[4]["rows"])
        assert next(r for r in admin[0]["albums"] if r["key"] == album)["ms"] == 1000
        with main.connect() as c:
            assert c.execute("SELECT artist FROM plays WHERE ms=200").fetchone()[0] == japanese
        monkeypatch.setattr(main, "MODE", "prod")
        prod = collect()
        assert client.post("/api/artist-aliases", json={"artist_aliases": []}).status_code == 405
        assert admin == prod
    dev = subprocess.run(["node", "tests/dev-parity.mjs"], input=json.dumps(dict(files=files, wrapped={}, notes=notes, paths=paths)),
                         capture_output=True, text=True, check=True)
    results = json.loads(dev.stdout)["results"]
    for route, a, b in zip(paths, results, prod):
        assert a == b, (route, a, b)
