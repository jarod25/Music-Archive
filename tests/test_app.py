import io
import json
import zipfile

import pytest
from fastapi.testclient import TestClient
from app import main

@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "test.sqlite3")
    with TestClient(main.app) as c:
        yield c

def event(ts, ms, title="Song", **kwargs):
    return dict(ts=ts, ms_played=ms, master_metadata_track_name=title,
                master_metadata_album_artist_name="Example Artist", **kwargs)

def upload(client, name, raw):
    return client.post("/api/import", params={"filename": name}, content=raw)

def test_history_dedup_and_timezone(client):
    events = [event("2013-12-31T23:00:00Z",120000,"Other",skipped=True),
              event("2014-01-01T00:00:00Z",60000,skipped=False,ip_addr="sensitive-test-value"),
              event("2014-01-01T00:01:00Z",0),
              dict(ts="2014-01-01T00:00:00Z",ms_played=30000,episode_name="Podcast")]
    raw = json.dumps(events)
    assert upload(client,"history.json",raw).json()["plays"] == 3
    assert upload(client,"history.json",raw).json()["plays"] == 0
    d = client.get("/api/stats?year=2014&tz=Asia/Tokyo").json()
    assert d["total_ms"] == 180000 and d["positive_events"] == 2
    assert d["records"]["day"]["ms"] == 180000 and d["skip_rate"] == .5
    assert client.get("/api/stats?year=2014").json()["total_ms"] == 60000
    assert "sensitive-test-value" not in main.DB.read_bytes().decode(errors="ignore")
    assert client.get("/api/stats?tz=Invalid/Zone").status_code == 400

def test_playlist_snapshot_duplicates_and_special_collections(client):
    raw = "Track URI,Track Name,Artist Name(s),Track Duration (ms),Added At\nspotify:track:1,<script>,Test,120000,1970-01-01T00:00:00Z\nspotify:local:a:b:c:30,Local,Test,30000,2036-01-01T00:00:00Z\n"
    album = "Album URI,Album Name,Added At\nspotify:album:1,Example,2036-01-01T00:00:00Z\n"
    z = io.BytesIO()
    with zipfile.ZipFile(z,"w") as f:
        for n in ["one.csv","two.csv","liked.csv"]:
            f.writestr(n,raw)
        f.writestr("saved_albums.csv",album)
    r = upload(client,"all.zip",z.getvalue()).json()
    assert r["playlists"] == 2 and r["saved_albums"] == 1 and not r["warnings"]
    d = client.get("/api/stats").json()
    assert d["library_tracks"] == 1 and d["local_tracks"] == 1 and d["library_entries"] == 6
    p = client.get("/api/playlists").json()[0]
    assert len(p["same_content"]) == 2
    detail = client.get(f"/api/playlists/{p['id']}").json()
    assert detail["tracks"][0]["added"] is None
    assert detail["growth"] == [{"month":"2036-01","count":1}]
    assert upload(client,"all.zip",z.getvalue()).json()["entries"] == 6
    assert len(client.get("/api/playlists").json()) == 3

def test_wrapped_is_separate_and_cutoff_inclusive(client):
    assert client.post("/api/wrapped",json={"2036":12345}).status_code == 200
    d = client.get("/api/stats").json()
    assert d["total_ms"] == 0 and d["wrapped"] == [{"year":2036,"minutes":12345}]
    upload(client,"history.json",json.dumps([event("2036-01-01T16:00:00Z",60000)]))
    assert client.get("/api/stats?until=2036-01-01&tz=Asia/Tokyo").json()["total_ms"] == 0
    assert client.get("/api/stats?until=2036-01-01&tz=UTC").json()["total_ms"] == 60000

def test_invalid_inputs_and_static_assets(client):
    assert upload(client,"bad.json","{}").status_code == 400
    assert upload(client,"bad.zip","not a zip").status_code == 400
    assert upload(client,"bad.csv","wrong,header\n1,2\n").status_code == 400
    assert client.get("/").status_code == 200
    assert client.get("/assets/app.js").status_code == 200
    assert client.get("/api/playlists/999").status_code == 404
    assert client.post("/api/wrapped",json={"2036":10},headers={"sec-fetch-site":"cross-site"}).status_code == 403

def test_normalized_analytics_source_and_metadata(client):
    csv = "Track URI,Track Name,Artist Name(s),Album URI,ISRC,Duration (ms)\nspotify:track:one,Example,Artist,spotify:album:one,USABC1234567,120000\n"
    assert client.post("/api/import?filename=sample.csv",content=csv).status_code == 200
    result = client.get("/api/analytics-source").json()
    assert result["playlists"][0]["tracks"][0]["isrc"] == "USABC1234567"
    assert result["playlists"][0]["tracks"][0]["album_uri"] == "spotify:album:one"
    assert result["events"] == []
    assert client.get("/api/wrapped").status_code == 200

def test_public_mode_is_read_only_and_has_no_raw_history(client, monkeypatch):
    raw = json.dumps([event("2036-01-01T00:00:00Z", 120000, "Demo song")])
    assert upload(client, "history.json", raw).status_code == 200
    with main.connect() as c:
        assert c.execute("SELECT count(*) FROM plays").fetchone()[0] == 1
    # Close WAL before simulating the production mount.
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main, "MODE", "prod")
    assert 'data-mode="prod"' in client.get("/").text
    assert client.get("/api/stats").json()["total_ms"] == 120000
    assert client.get("/api/analysis?kind=history").json()["plays"] == 1
    assert client.get("/api/analytics-source?history=true").status_code == 404
    assert client.get("/docs").status_code == 404
    assert upload(client, "history.json", raw).status_code == 405
    assert client.post("/api/wrapped", json={"2036":100}).status_code == 405
    assert client.get("/api/backup").status_code == 404
    with main.connect() as c:
        with pytest.raises(sqlite3.OperationalError):
            c.execute("DELETE FROM plays")
    assert client.get("/api/stats").json()["total_ms"] == 120000

def test_ranking_comparison_server(client, monkeypatch):
    raw = json.dumps([event("2024-01-01T00:00:00Z",120000),event("2025-01-01T00:00:00Z",60000)])
    assert upload(client,"history.json",raw).status_code == 200
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    r=client.get("/api/analysis",params=dict(kind="ranking-comparison",type="artists",start_a="2024-01-01",end_a="2024-12-31",start_b="2025-01-01",end_b="2025-12-31",limit=10))
    assert r.status_code == 200
    d=r.json()
    assert d["comparable"] and d["rows"][0]["status"] == "same"
    assert d["a"]["ms"] == 120000 and d["b"]["ms"] == 60000

def test_annual_ranking_history_server(client, monkeypatch):
    raw = json.dumps([event("2024-01-01T00:00:00Z",120000),event("2026-01-01T00:00:00Z",60000)])
    assert upload(client,"history.json",raw).status_code == 200
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    r=client.get("/api/analysis",params=dict(kind="ranking-history",type="artists",from_year="2024",to_year="2026",limit=10,entity="Example Artist"))
    assert r.status_code == 200
    d=r.json()["detail"]
    assert d["best_rank"] == 1 and d["top_years"] == 2 and d["returns"] == 0
    assert d["timeline"][1]["status"] == "unobserved"
    assert d["timeline"][2]["status"] == "after_gap"

def test_search_recap_decades_public(client, monkeypatch):
    csv = "Track URI,Track Name,Artist Name(s),Album Release Date,Album Image URL\nspotify:track:one,Demo,Example Artist,1999,https://i.scdn.co/image/abc\n"
    assert upload(client,"example.csv",csv).status_code == 200
    assert upload(client,"history.json",json.dumps([event("2024-01-01T00:00:00Z",120000,"Demo",spotify_track_uri="spotify:track:one")])).status_code == 200
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    a=client.get("/api/analysis",params=dict(kind="search",type="tracks",q="Demo")).json()
    assert a["rows"][0]["history"] and a["rows"][0]["library"]
    assert a["rows"][0]["artwork"] == "https://i.scdn.co/image/abc"
    params=dict(start_a="2024-01-01",end_a="2024-12-31",limit=5)
    assert client.get("/api/analysis",params=dict(kind="recap",**params)).json()["ms"] == 120000
    assert client.get("/api/analysis",params=dict(kind="decades",**params)).json()["matched_ms"] == 120000
    assert client.get("/api/analytics-source?history=true").status_code == 404

def test_owner_playlist_labels_preserve_source_and_public_read_only(client, monkeypatch):
    csv = "Track URI,Track Name\nspotify:track:one,Demo\n"
    assert upload(client,"my__playlist.csv",csv).status_code == 200
    main.set_playlist_labels({"my__playlist":"My _ custom 🎵"})
    assert upload(client,"my__playlist.csv",csv).status_code == 200
    row=client.get("/api/playlists").json()[0]
    assert row["name"] == "my__playlist" and row["display_name"] == "My _ custom 🎵"
    with pytest.raises(ValueError):
        main.set_playlist_labels({"my__playlist":"Changed","not-found":"Unknown"})
    assert client.get("/api/playlists").json()[0]["display_name"] == "My _ custom 🎵"
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    assert client.get("/api/playlists/"+str(row["id"])).json()["playlist"]["display_name"] == "My _ custom 🎵"
    assert client.get("/api/analysis",params=dict(kind="search",type="playlists",q="custom")).json()["rows"][0]["name"] == "My _ custom 🎵"
    assert client.post("/api/playlists/"+str(row["id"])+"/label",json={"label":"Changed"}).status_code == 405

def test_security_headers_and_partial_zip_import(client, monkeypatch):
    buf=io.BytesIO()
    with zipfile.ZipFile(buf,"w") as z:
        z.writestr("good.csv","Track URI,Track Name\nspotify:track:one,Demo\n")
        z.writestr("bad.csv","Track URI,Track Name\nspotify:track:two,Bad\n",compress_type=zipfile.ZIP_BZIP2)
    res=upload(client,"sample.zip",buf.getvalue())
    assert res.status_code == 200 and res.json()["playlists"] == 1
    assert len(res.json()["warnings"]) == 1
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    response=client.get("/")
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["referrer-policy"] == "no-referrer"
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
    assert client.get("/api/stats").headers["cache-control"] == "no-store"
    assert client.get("/assets/favicon.svg").status_code == 200
