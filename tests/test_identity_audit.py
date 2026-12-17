import json
import subprocess

from fastapi.testclient import TestClient
from app import main


def test_identity_audit_dev_prod_parity_and_unchanged_totals(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "archive.sqlite3")
    track = "spotify:track:" + "A" * 22
    artist = "spotify:artist:" + "B" * 22
    album = "spotify:album:" + "C" * 22
    csv = "Track URI,Track Name,Artist Name(s),Artist URI(s),Album Name,Album URI\n"
    csv += f"{track},Song,Linkin Park,{artist},Album,{album}\n"
    history = json.dumps([
        dict(ts=f"2026-12-17T00:0{i}:00Z", ms_played=ms, spotify_track_uri=uri,
             master_metadata_track_name="Song", master_metadata_album_artist_name=name,
             master_metadata_album_album_name=release)
        for i, (ms, uri, name, release) in enumerate([
            (100, track, "Linkin Park", "Album"),
            (200, track, "リンキン・パーク", "アルバム"),
            (300, None, "Linkin Park", "Album"),
            (0, track, "Linkin Park", "Album"),
        ])
    ])
    files = [{"name": "history.json", "text": history}, {"name": "collection.csv", "text": csv}]
    with TestClient(main.app) as client:
        for f in files:
            assert client.post("/api/import", params={"filename": f["name"]}, content=f["text"]).status_code == 200
        before = client.get("/api/stats").json()
        admin = client.get("/api/analysis?kind=identity-audit")
        assert admin.status_code == 200, admin.text
        assert client.get("/api/stats").json() == before
        monkeypatch.setattr(main, "MODE", "prod")
        prod = client.get("/api/analysis?kind=identity-audit")
        assert prod.status_code == 200, prod.text
        assert prod.json() == admin.json()
        assert client.get("/api/stats").json() == before
    fixture = {"files": files, "wrapped": {}, "paths": ["analysis?kind=identity-audit"]}
    dev = subprocess.run(["node", "tests/dev-parity.mjs"], input=json.dumps(fixture),
                         capture_output=True, text=True, check=True)
    result = json.loads(dev.stdout)["results"][0]
    assert result == prod.json()
    assert result["ms"] == before["total_ms"] == 600
    assert result["artist"]["candidate"] == {"events": 1, "ms": 200}
    assert result["artist"]["missing"] == {"events": 1, "ms": 300}
    assert result["album"]["matching_credit"] == {"events": 1, "ms": 100}
