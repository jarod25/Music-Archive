"""PROD search blocks retain exact public pages and selected detail."""
import json
import sqlite3

from fastapi.testclient import TestClient
from app import main
from app.analysis_key import analysis_params


def test_search_page_blocks(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DB", tmp_path / "search.sqlite3")
    monkeypatch.setattr(main, "MODE", "admin")
    with TestClient(main.app) as client:
        rows = [dict(ts="2024-01-01T00:00:00Z", ms_played=1000+i,
                     master_metadata_track_name=f"Song {i}", master_metadata_album_artist_name=f"Artist {i%50}",
                     master_metadata_album_album_name=f"Album {i%30}", spotify_track_uri=f"spotify:track:{i}")
                for i in range(253)]
        assert client.post("/api/import", params={"filename":"history.json"}, content=json.dumps(rows)).status_code == 200
        with sqlite3.connect(main.DB) as c:
            c.execute("PRAGMA journal_mode=DELETE")
        monkeypatch.setattr(main, "MODE", "prod")
        original = main._calculate_analysis
        calls = []
        def counted(params):
            calls.append((params["offset"], params.get("_page_size")))
            return original(params)
        monkeypatch.setattr(main, "_calculate_analysis", counted)
        for options in (dict(type="tracks", q="song"), dict(type="all", q="artist", entity=json.dumps(["tracks", "spotify:track:1"], separators=(",", ":"))), dict(type="tracks", q="")):
            calls.clear()
            for offset in (0,25,50,75,76,100,125,5000,-1):
                query = dict(kind="search", offset=offset, **options)
                response = client.get("/api/analysis", params=query)
                assert response.status_code == 200
                assert response.json() == original(analysis_params(**query))
                assert response.json()["page_size"] == 25
            assert calls == [(0,100),(76,25),(100,100),(5000,100)]
