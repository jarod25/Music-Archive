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

def test_dev_prod_parity_on_shared_exports(client, monkeypatch):
    import subprocess
    from pathlib import Path
    from urllib.parse import urlencode
    import sqlite3
    # Deliberately unsorted, Unicode names, ties, DST boundaries, missing metadata,
    # zero-duration records, duplicates, podcast and an invalid date.
    def record(ts, name, artist, uri, ms, **kwargs):
        return dict(ts=ts, master_metadata_track_name=name,
                    master_metadata_album_artist_name=artist,
                    spotify_track_uri=uri, master_metadata_album_album_name="Album",
                    ms_played=ms, **kwargs)
    rows = [
        record("2025-01-01T00:00:00Z","Song","Zed","spotify:track:z",60000,skipped=False,conn_country="FR",platform="Windows 11 unique-secret"),
        record("2024-12-31T23:30:00Z","Été 100%","Été","spotify:track:a",60000,skipped=True,conn_country="JP",platform="Android TV"),
        record("2024-10-27T01:30:00Z","Under_score","alpha","spotify:track:b",60000,skipped=False),
        record("2024-10-27T00:30:00Z","Under_score","alpha","spotify:track:b",60000),
        record("2024-03-31T00:30:00Z","No URI",None,None,1000),
        record("2024-03-31T01:30:00Z","No URI",None,None,0),
        record("2024-02-30T00:00:00Z","Invalid","Invalid",None,8000),
        {"ts":"2024-01-01T00:00:00Z","ms_played":10,"episode_name":"Podcast"},
    ]
    rows.append(rows[1].copy())
    csv = ("Track URI,Track Name,Artist Name(s),Album Name,Duration (ms),Added At,Album Release Date\n"
           "spotify:track:a,Été 100%,Été,Album,120000,2024-01-01T00:00:00Z,1999\n"
           "spotify:track:b,Under_score,alpha,Album,120000,1970-01-01T00:00:00Z,2020\n"
           "spotify:local:one,Local,Local,Local,1000,,2000\n")
    albums = "Album URI,Album Name\nspotify:album:a,Old\nspotify:album:a,Updated\n"
    files = [{"name":"history.json","text":json.dumps(rows,ensure_ascii=False)},
             {"name":"history.json","text":json.dumps(rows,ensure_ascii=False)},
             {"name":"Example.csv","text":csv},
             {"name":"Other.csv","text":csv},
             {"name":"saved_albums.csv","text":albums}]
    wrapped = {"2024":1234}
    paths = ["stats","stats?since=2024-10-27&until=2024-12-31","stats?tz=Asia%2FTokyo&year=2025","stats?tz=Europe%2FParis&year=2024",
             "stats?until=2024-12-31&metric=plays","playlists/1?q=%25","playlists/1?q=_",
             "playlists/1?q=%C3%89T%C3%89","playlists/1?q=Under_score+alpha"]
    def add(kind, **params):
        paths.append("analysis?"+urlencode(dict(kind=kind,**params)))
    add("history", tz="Europe/Paris", year="2024", id="1", since="2024-10-01")
    add("insights", tz="Europe/Paris", since="2024-10-01")
    add("entity",type="tracks",entity="spotify:track:a")
    add("library")
    add("compare",a="1",b="2")
    add("similar",id="1")
    add("ranking-comparison",type="artists",start_a="2024-01-01",end_a="2024-12-31",start_b="2025-01-01",end_b="2025-12-31",limit=10)
    add("ranking-history",from_year=2024,to_year=2026,entity="Été",limit=10)
    add("multi-artists",from_year=2024,to_year=2026,selected=json.dumps(["Été","alpha"]))
    add("search",q="ete")
    add("recap",start_a="2024-01-01",end_a="2025-12-31")
    add("decades",start_a="2024-01-01",end_a="2025-12-31")
    add("quality",tz="Asia/Tokyo")
    add("collection-listening",id="1",mode="matched")
    add("genealogy",id="1",mode="shared")
    add("track-candidates",id="1",mode="all")
    add("archaeology",limit=90,mode="rediscovered")
    add("time-machine",start_a="2025-01-01",tz="Asia/Tokyo")
    add("musical-profile",mode="eras",type="transitions",tz="Asia/Tokyo")
    add("musical-profile",mode="eras",type="drift",tz="UTC")
    add("musical-profile",mode="eras",type="eras",tz="UTC")
    add("musical-profile",mode="dna",type="years",tz="UTC")
    add("musical-chaos",id="1",mode="playlist")
    add("musical-chaos",mode="listening")
    fixture = dict(files=files,wrapped=wrapped,paths=paths)
    script = Path(__file__).with_name("dev-parity.mjs")
    dev = json.loads(subprocess.run(["node",str(script)],input=json.dumps(fixture),capture_output=True,text=True,encoding="utf-8",check=True,timeout=60).stdout)
    for f,expected in zip(files,dev["imports"]):
        response = upload(client,f["name"],f["text"].encode("utf-8"))
        assert response.status_code == 200,response.text
        assert response.json() == {k:v for k,v in expected.items() if k!="duplicates"}
    assert client.post("/api/wrapped",json=wrapped).status_code == 200
    with sqlite3.connect(main.DB) as conn:
        conn.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    for path,expected in zip(paths,dev["results"]):
        response=client.get("/api/"+path)
        assert response.status_code==200,(path,response.text)
        actual=response.json()
        if path.startswith("playlists/"):
            # SQL transport has a foreign-key column; display data must be identical.
            for row in actual["tracks"]:
                row.pop("playlist_id",None)
            if actual["playlist"].get("display_name") is None:
                actual["playlist"]["display_name"]=None
        assert actual==expected,path
    assert client.get("/api/stats?until=2024-02-30").status_code==400

def test_public_journal_blocked_and_date_range(client, monkeypatch):
    raw=json.dumps([event("2024-01-01T00:00:00Z",60000),event("2024-02-01T00:00:00Z",120000,shuffle=True)])
    assert upload(client,"history.json",raw).status_code==200
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    assert client.get("/api/stats?since=2024-02-01").json()["total_ms"]==120000
    assert client.get("/api/stats?since=2024-03-01&until=2024-02-01").status_code==400
    assert client.get("/api/analysis?kind=journal").status_code==400
    assert client.get("/api/analysis?kind=insights&since=2024-02-01").json()["shuffle"]=={"on":1,"off":0,"unknown":0}

def test_playlist_history_import_and_read_only(client, monkeypatch):
    def csv(ids):
        return "Track URI,Track Name,Artist Name(s)\n"+"\n".join(f"spotify:track:{i},{i},Artist" for i in ids)+"\n"
    assert upload(client,"one.csv",csv(["a","a","b"])).status_code==200
    assert upload(client,"one.csv",csv(["a","a","b"])).status_code==200
    main.set_playlist_labels({"one":"My label"})
    assert upload(client,"one.csv",csv(["c","a","b"])).status_code==200
    assert upload(client,"one.csv",csv(["c","b","a"])).status_code==200
    h=client.get("/api/playlists/1/snapshots?a=1&b=2").json()
    assert len(h["versions"])==3
    assert h["comparison"]["added"]==1 and h["comparison"]["removed"]==1 and h["comparison"]["reordered"]==0
    assert client.get("/api/playlists/1/snapshots?a=2&b=3&mode=reordered").json()["comparison"]["reordered"]==2
    assert client.get("/api/playlists/1").json()["playlist"]["display_name"]=="My label"
    assert client.get("/api/playlists/1/snapshots?a=99").status_code==400
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    assert client.get("/api/playlists/1/snapshots?a=1&b=2").json()==h
    assert client.post("/api/playlists/1/snapshots",json={}).status_code==405
    assert client.get("/api/playlists/99/snapshots").status_code==404

def test_legacy_playlist_baseline_has_unknown_date(client, monkeypatch):
    import sqlite3
    assert upload(client,"legacy.csv","Track Name\nOld\n").status_code==200
    with sqlite3.connect(main.DB) as c:
        c.execute("DROP TABLE playlist_snapshots")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    assert client.get("/api/playlists/1/snapshots").json()=={"versions":[],"comparison":None}
    monkeypatch.setattr(main,"MODE","admin")
    assert upload(client,"legacy.csv","Track Name\nNew\n").status_code==200
    h=client.get("/api/playlists/1/snapshots").json()
    assert h["versions"][0]["observed_at"] is None
    assert h["comparison"]["removed"]==1 and h["comparison"]["added"]==1

def test_platform_privacy_and_legacy_reimport(client, monkeypatch):
    raw=json.dumps([event("2024-01-01T00:00:00Z",60000,platform="Windows 11 unique-device-secret")])
    assert upload(client,"history.json",raw).json()["plays"]==1
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("ALTER TABLE plays DROP COLUMN platform")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    assert client.get("/api/analysis?kind=insights").json()["platforms"][0]["platform"]=="unknown"
    monkeypatch.setattr(main,"MODE","admin")
    assert upload(client,"history.json",raw).json()["plays"]==0
    assert client.get("/api/analysis?kind=insights").json()["platforms"]==[dict(platform="windows",ms=60000,plays=1)]
    with sqlite3.connect(main.DB) as c:
        assert c.execute("SELECT count(*) FROM plays").fetchone()[0]==1
        assert c.execute("SELECT platform FROM plays").fetchone()[0]=="windows"
    assert b"unique-device-secret" not in main.DB.read_bytes()

def test_wrapped_details_legacy_and_read_only(client, monkeypatch):
    import sqlite3
    with main.connect() as c:
        c.execute("DROP TABLE wrapped_details")
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    assert client.get("/api/wrapped-details").json()==[]
    monkeypatch.setattr(main,"MODE","admin")
    assert client.post("/api/wrapped",json={"2024":1234}).status_code==200
    v=dict(year=2024,artists=[dict(name="Artist")],tracks=[dict(name="Track",artist="Artist")])
    assert client.post("/api/wrapped-details",json=v).status_code==200
    assert client.post("/api/wrapped-details",json=dict(year=2024,artists=[dict(name="")])).status_code==400
    assert client.post("/api/wrapped",json={"2024":1235}).status_code==200
    assert client.get("/api/stats").json()["total_ms"]==0
    assert client.get("/api/wrapped").json()==[dict(year=2024,minutes=1235)]
    expected=[main.validate_wrapped_details(v)]
    assert client.get("/api/wrapped-details").json()==expected
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    assert client.get("/api/wrapped-details").json()==expected
    assert client.post("/api/wrapped-details",json=v).status_code==405

def test_bounded_requests_and_computation_slots(client, monkeypatch):
    assert upload(client,"one.csv","Track Name\nSong\n").status_code==200
    assert client.post("/api/wrapped",json={"2024":123},headers={"origin":"https://other.invalid"}).status_code==403
    assert client.post("/api/wrapped",json={"2024":123},headers={"origin":"http://testserver"}).status_code==200
    assert client.get("/api/stats?tz="+"A"*101).status_code==400
    assert client.get("/api/playlists/1",params={"q":"x"*501}).status_code==400
    assert client.get("/api/playlists/1?offset=9223372036854775808").status_code==400
    assert client.get("/api/playlists/9223372036854775808").status_code==400
    assert main.ANALYSIS_SLOTS.acquire(blocking=False)
    assert main.ANALYSIS_SLOTS.acquire(blocking=False)
    try:
        assert client.get("/api/stats").status_code==503
        assert client.get("/api/playlists").status_code==503
        assert client.get("/api/analysis?kind=library").status_code==503
    finally:
        main.ANALYSIS_SLOTS.release()
        main.ANALYSIS_SLOTS.release()
    assert client.get("/api/stats").status_code==200
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    assert client.get("/api/stats").status_code==200
    assert client.get("/api/analysis?kind=library").status_code==200
    assert main.ANALYSIS_SLOTS.acquire(blocking=False)
    assert main.ANALYSIS_SLOTS.acquire(blocking=False)
    try:
        assert client.get("/api/stats").status_code==200
        assert client.get("/api/analysis?kind=library").status_code==200
        assert client.get("/api/stats?year=2024").status_code==503
    finally:
        main.ANALYSIS_SLOTS.release()
        main.ANALYSIS_SLOTS.release()
    for r in (client.post("/api/wrapped",json={}),client.get("/api/analytics-source")):
        assert r.status_code in (404,405)
        assert r.headers["cache-control"]=="no-store"
        assert r.headers["x-content-type-options"]=="nosniff"

def test_large_import_batches_and_transactional_rollback(client):
    from datetime import datetime, timezone, timedelta
    start=datetime(2024,1,1,tzinfo=timezone.utc)
    rows=[event((start+timedelta(seconds=i)).isoformat(),1000) for i in range(4100)]
    raw=json.dumps(rows)
    assert upload(client,"large.json",raw).json()["plays"]==4100
    assert upload(client,"large.json",raw).json()["plays"]==0
    assert client.get("/api/stats").json()["total_ms"]==4100000
    newer=[event((start+timedelta(days=1,seconds=i)).isoformat(),1000) for i in range(2049)]
    newer.append(event("2025-01-01T00:00:00Z",1000,title="\ud800"))
    assert upload(client,"bad.json",json.dumps(newer)).status_code==400
    assert client.get("/api/stats").json()["events"]==4100

def test_owner_cli_end_to_end(tmp_path):
    import subprocess, sys, os, sqlite3
    from pathlib import Path
    db=tmp_path/"archive.sqlite3"
    csv=tmp_path/"one.csv";csv.write_text("Track Name\nSong\n",encoding="utf-8")
    history=tmp_path/"history.json";history.write_text(json.dumps([event("2024-01-01T00:00:00Z",1000)]),encoding="utf-8")
    labels=tmp_path/"labels.json";labels.write_text(json.dumps({"one":"My label"}))
    details=tmp_path/"details.json";details.write_text(json.dumps([{"year":2024,"artists":[{"name":"Artist"}]}]))
    args=[sys.executable,"-m","app.admin","--db",str(db),str(csv),str(history),"--wrapped","2024=123","--playlist-labels",str(labels),"--wrapped-details",str(details)]
    subprocess.run(args,cwd=Path(__file__).resolve().parents[1],check=True,capture_output=True,env={**os.environ,"MUSIC_ARCHIVE_MODE":"prod"},timeout=30)
    with sqlite3.connect(db.resolve().as_uri()+"?mode=ro",uri=True) as c:
        assert c.execute("PRAGMA journal_mode").fetchone()[0]=="delete"
        assert c.execute("SELECT count(*) FROM plays").fetchone()[0]==1
        assert c.execute("SELECT display_name FROM playlists").fetchone()[0]=="My label"
        assert c.execute("SELECT minutes FROM wrapped").fetchone()[0]==123
        assert c.execute("SELECT count(*) FROM wrapped_details").fetchone()[0]==1


def test_zip_member_size_bound_before_extraction(client, monkeypatch):
    assert upload(client,"first.csv","Track Name\nExisting\n").status_code == 200
    buf=io.BytesIO()
    with zipfile.ZipFile(buf,"w",compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("large.csv","Track Name\n"+"Song\n"*400)
    raw=buf.getvalue()
    assert len(raw)<1024
    monkeypatch.setattr(main,"MAX_BYTES",1024)
    response=upload(client,"large.zip",raw)
    assert response.status_code==400
    assert "ZIP member exceeds" in response.json()["detail"]
    assert len(client.get("/api/playlists").json())==1


def test_playlist_unfiltered_pagination_and_unicode_search(client):
    assert upload(client,"list.csv","Track Name,Artist Name(s)\nFirst,One\nÉté,Deux\nThird,Three\n").status_code==200
    pid=client.get("/api/playlists").json()[0]["id"]
    base=f"/api/playlists/{pid}"
    page=client.get(base,params={"limit":1,"offset":1}).json()
    assert page["total"]==3 and [t["title"] for t in page["tracks"]]==["Été"]
    found=client.get(base,params={"q":"ÉTÉ"}).json()
    assert found["total"]==1 and found["tracks"][0]["title"]=="Été"


def test_iter_history_records_late_failure_and_encoding(client, monkeypatch):
    # Force the large-member scanner so malformed late rows exercise rollback
    # after at least one batch has been sent to SQLite.
    monkeypatch.setattr(main, "NATIVE_HISTORY_CHARS", 0)
    from datetime import datetime, timedelta, timezone
    start=datetime(2024,1,1,tzinfo=timezone.utc)
    records=[event((start+timedelta(seconds=i)).isoformat(),1000,title='Song , ] } " \\ '+str(i),extra={"nested":[1,{"x":"[},]"},None]}) for i in range(2050)]
    raw=json.dumps(records)
    assert list(main.iter_history_records(raw.encode()))==records
    assert list(main.iter_history_records(raw.encode("utf-16")))==records
    assert upload(client,"first.json",raw).json()["plays"]==2050
    newer=json.dumps([event((start+timedelta(days=1,seconds=i)).isoformat(),1000) for i in range(2050)])
    for malformed in (newer[:-1]+",]",newer+" null",newer[:-1]+',{"broken":}]',"[{},null]"):
        assert upload(client,"broken.json",malformed).status_code==400
        assert client.get("/api/stats").json()["events"]==2050
    assert upload(client,"empty.json","[ \r\n\t ]").json()["plays"]==0


def test_admin_json_actual_stream_bound_and_strict_values(client):
    def chunks():
        yield b'{"2024":'
        yield b" " * (1024 * 1024)
        yield b"123}"
    result=client.post("/api/wrapped",content=chunks())
    assert result.status_code==413
    assert result.headers["cache-control"]=="no-store"
    assert client.post("/api/wrapped",json={"2024":True}).status_code==400
    assert client.post("/api/wrapped",json={"2024":"123"}).status_code==400
    assert client.post("/api/wrapped",content=b"{bad").status_code==400
    assert client.post("/api/wrapped-details",content=chunks()).status_code==413
    assert client.post("/api/wrapped",json={"2024":123}).status_code==200


def test_concurrent_duplicate_cache_miss_and_recovery(client, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    import sqlite3
    assert upload(client,"one.csv","Track Name\nSong\n").status_code==200
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    entered,release=Event(),Event()
    original=main._calculate_stats
    def delayed(year,tz,metric,until,since):
        if year=="2024":
            entered.set()
            assert release.wait(10)
        return original(year,tz,metric,until,since)
    monkeypatch.setattr(main,"_calculate_stats",delayed)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future=pool.submit(client.get,"/api/stats?year=2024")
        try:
            assert entered.wait(10)
            duplicate=client.get("/api/stats?year=2024")
            assert duplicate.status_code==503 and duplicate.headers["retry-after"]=="1"
            assert client.get("/api/stats?year=2025").status_code==200
        finally:
            release.set()
        assert future.result(timeout=10).status_code==200
    assert client.get("/api/stats?year=2024").status_code==200


def test_result_cache_byte_budget_and_failure_not_cached():
    from app.result_cache import bounded_result_cache
    calls=[]
    @bounded_result_cache(maxsize=3,maxbytes=24)
    def compute(key):
        calls.append(key)
        if key=="error":
            raise ValueError("fixture")
        return {"v":key}
    assert compute.peek("a") is None
    assert compute("a")==compute("a")
    assert compute.peek("a")=={"v":"a"}
    assert calls==["a"]
    compute("b");compute("c")
    compute("a")
    assert calls.count("a")==2
    compute("x"*100);compute("x"*100)
    assert calls.count("x"*100)==2
    for _ in range(2):
        with pytest.raises(ValueError):
            compute("error")
    assert calls.count("error")==2


def test_engine_timeout_and_bounded_output(tmp_path, monkeypatch):
    from app import engine
    import subprocess
    from fastapi import HTTPException
    slow=tmp_path/"slow.mjs"
    slow.write_text("setTimeout(()=>{},10000);",encoding="utf-8")
    monkeypatch.setattr(engine,"TIMEOUT_SECONDS",0.15)
    with pytest.raises(subprocess.TimeoutExpired):
        engine.run_analysis(slow,{},[])
    output=tmp_path/"output.mjs"
    output.write_text('process.stdin.resume(); process.stdin.on("end",()=>process.stdout.write("x".repeat(1000)));',encoding="utf-8")
    monkeypatch.setattr(engine,"TIMEOUT_SECONDS",5)
    monkeypatch.setattr(engine,"MAX_RESULT_BYTES",32)
    with pytest.raises(HTTPException) as exc:
        engine.run_analysis(output,{},[])
    assert exc.value.status_code==503


def test_public_privacy_projection_and_error_headers(client, monkeypatch):
    import sqlite3
    sentinels={key:"PRIVATE-FIXTURE-"+key for key in ("ip_addr","username","user_agent","platform","reason_start","reason_end")}
    assert upload(client,"history.json",json.dumps([event("2024-01-01T01:00:00Z",1000,**sentinels)])).status_code==200
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    raw=main.DB.read_bytes()
    for secret in sentinels.values():
        assert secret.encode() not in raw
    monkeypatch.setattr(main,"MODE","prod")
    for path in ("/api/stats","/api/analysis?kind=history","/api/analysis?kind=insights","/api/analysis?kind=search&q=Song"):
        response=client.get(path)
        assert response.status_code==200
        assert all(secret not in response.text for secret in sentinels.values())
    assert client.get("/api/analysis?kind=journal").status_code==400
    assert client.get("/api/analytics-source?history=true").status_code==404
    assert client.get("/api/analysis",params={"kind":"history","id":"x"*33}).status_code==400
    def fail(*args):
        raise RuntimeError("PRIVATE-FIXTURE-error")
    monkeypatch.setattr(main,"_calculate_stats",fail)
    with TestClient(main.app,raise_server_exceptions=False) as quiet:
        response=quiet.get("/api/stats?year=2023")
        assert response.status_code==500
        assert "PRIVATE-FIXTURE-error" not in response.text
        assert response.headers["cache-control"]=="no-store"
        assert response.headers["x-content-type-options"]=="nosniff"


def test_indexed_stats_scopes_match_exhaustive_timezone_boundaries(client):
    from datetime import date, datetime
    from zoneinfo import ZoneInfo
    stamps=["2011-12-30T09:59:59Z","2011-12-30T10:00:00Z","2013-12-31T23:59:59Z","2014-01-01T00:00:00Z","2024-03-10T06:59:59Z","2024-03-10T07:00:00Z","2024-12-31T23:59:59Z","2025-01-01T00:00:00Z"]
    records=[event(ts,1000 if i%2 else 0,title="Song "+str(i),skipped=i%2==0) for i,ts in enumerate(stamps)]
    assert upload(client,"history.json",json.dumps(records)).status_code==200
    for tz in ("UTC","Asia/Tokyo","America/New_York","Pacific/Apia","Asia/Kathmandu","Australia/Lord_Howe"):
        zone=ZoneInfo(tz)
        days=[datetime.fromisoformat(ts.replace("Z","+00:00")).astimezone(zone).date() for ts in stamps]
        years=sorted({str(d.year) for d in days},key=int)
        for year,since,until in (("all","",""),("2014","",""),("2025","",""),("2020","",""),("all","2024-12-31","2025-01-01"),("2024","2025-01-01","2025-01-02")):
            selected=[i for i,d in enumerate(days) if (year=="all" or d.year==int(year)) and (not since or d>=date.fromisoformat(since)) and (not until or d<=date.fromisoformat(until))]
            r=client.get("/api/stats",params=dict(tz=tz,year=year,since=since,until=until))
            assert r.status_code==200
            value=r.json()
            assert value["events"]==len(selected)
            assert value["total_ms"]==sum(records[i]["ms_played"] for i in selected)
            assert value["available_years"]==years
            assert value["history_start"]=="2011-12-30T09:59:59.000Z"
            assert value["history_end"]=="2025-01-01T00:00:00.000Z"


def test_entity_sql_scope_matches_full_shared_engine(client):
    from app.engine import run_analysis
    rows=[
        dict(ts="2024-01-01T00:00:00Z",ms_played=1000,master_metadata_track_name="Été",master_metadata_album_artist_name="A",master_metadata_album_album_name="B",spotify_track_uri="spotify:track:1"),
        dict(ts="2024-01-02T00:00:00Z",ms_played=2000,master_metadata_track_name="Été",master_metadata_album_artist_name="A",master_metadata_album_album_name="B"),
        dict(ts="2024-01-03T00:00:00Z",ms_played=3000,master_metadata_track_name="Été",master_metadata_album_artist_name=None,master_metadata_album_album_name=None),
        dict(ts="2024-01-04T00:00:00Z",ms_played=4000,master_metadata_track_name="Other",master_metadata_album_artist_name="Unknown artist",master_metadata_album_album_name="Unknown album"),
        dict(ts="2024-01-05T00:00:00Z",ms_played=5000,master_metadata_track_name="Literal",master_metadata_album_artist_name="Z",spotify_track_uri='["A","Été"]'),
        dict(ts="2024-01-06T00:00:00Z",ms_played=0,master_metadata_track_name="Été",master_metadata_album_artist_name="A",spotify_track_uri="spotify:track:1"),
    ]
    assert upload(client,"history.json",json.dumps(rows)).status_code==200
    source=main._analytics_source(True)
    for kind,entity in (("artists","A"),("artists","Unknown artist"),("artists","absent"),("albums",'["A","B"]'),("albums",'["Unknown artist","Unknown album"]'),("tracks","spotify:track:1"),("tracks",'["A","Été"]'),("tracks",'["Unknown artist","Été"]')):
        params=dict(kind="entity",type=kind,entity=entity,tz="Asia/Tokyo",year="all",since="2024-01-02",until="2024-01-06")
        expected=run_analysis(main.ROOT/"analysis-cli.mjs",params,[],source["events"])
        response=client.get("/api/analysis",params=params)
        assert response.status_code==200
        assert response.json()==expected


def test_streaming_research_matches_legacy_json_engine():
    import subprocess
    from app.engine import run_analysis
    events=[
        dict(ts="2024-01-01T00:00:00.000Z",title="A",artist="X",uri="spotify:track:a",ms=1000,shuffle=False),
        dict(ts="2024-01-02T00:00:00.000Z",title="B",artist="Y",uri="spotify:track:b",ms=2000),
        dict(ts="2024-01-02T00:00:00.000Z",title="A",artist="X",uri="spotify:track:a",ms=1000),
        dict(ts="2025-01-01T00:00:00.000Z",title="A",artist="X",uri="spotify:track:a",ms=1000),
    ]
    playlists=[dict(id=1,name="Example",tracks=[dict(uri="spotify:track:a",title="A",artist="X",release_date="1999")])]
    script=main.ROOT/"analysis-cli.mjs"
    for params in [dict(kind="quality",tz="Asia/Tokyo"),dict(kind="collection-listening",mode="matched"),dict(kind="archaeology",limit=180),dict(kind="time-machine",start_a="2026-01-01"),dict(kind="musical-profile",mode="eras"),dict(kind="musical-profile",mode="dna"),dict(kind="musical-chaos",mode="listening"),dict(kind="musical-chaos",mode="playlist",id="1"),dict(kind="history",since="2024-01-02"),dict(kind="insights",tz="Asia/Tokyo"),dict(kind="lifecycle",type="cohorts"),dict(kind="concentration",mode="artists",metric="plays",tz="Asia/Tokyo"),dict(kind="entity",type="artists",entity="X"),dict(kind="ranking-comparison",start_a="2024-01-01",end_a="2024-01-01",start_b="2024-01-02",end_b="2024-12-31"),dict(kind="ranking-history",type="tracks",scope="all"),dict(kind="multi-artists",selected='["X","Y"]'),dict(kind="search",q="A"),dict(kind="search",type="playlists",q="Example"),dict(kind="search",q=""),dict(kind="recap",start_a="2024-01-01",end_a="2024-12-31"),dict(kind="decades",start_a="2024-01-01",end_a="2024-12-31")]:
        legacy=json.loads(subprocess.run(["node",str(script)],input=json.dumps(dict(playlists=playlists,events=events,params=params)),capture_output=True,text=True,check=True,timeout=15).stdout)
        assert run_analysis(script,params,playlists,iter(events),ordered=True)==legacy
        columns=("ts","uri","title","artist","album","ms","shuffle","platform")
        packed=(tuple(e.get(k) for k in columns) for e in events)
        # Existing object path can omit optional values; compare against its normalized equivalent.
        normalized=[{k:e.get(k) for k in columns} for e in events]
        assert run_analysis(script,params,playlists,packed,ordered=True,packed=True)==run_analysis(script,params,playlists,normalized,ordered=True)
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        run_analysis(script,dict(kind="archaeology"),[],reversed(events),ordered=True)
    assert exc.value.status_code==400


def test_owner_research_annotations_read_only_and_validated(client, monkeypatch):
    from app.research_notes import empty_notes, validate_notes
    notes=empty_notes()
    notes["eras"]=[dict(tz="Asia/Tokyo",start="2024-01",end="2024-03",label="音楽")]
    notes["reviews"]=[dict(a="spotify:track:b",b="spotify:local:a",status="related-version")]
    assert client.get("/api/research-notes").json()==empty_notes()
    main.store_research_notes(notes)
    expected=validate_notes(notes)
    assert client.get("/api/research-notes").json()==expected
    with pytest.raises(ValueError):
        main.store_research_notes(dict(notes,version=True))
    with pytest.raises(ValueError):
        main.store_research_notes(dict(notes,reviews=notes["reviews"]*2))
    assert client.get("/api/research-notes").json()==expected
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    assert client.get("/api/research-notes").json()==expected
    assert client.post("/api/research-notes",json=empty_notes()).status_code==405


def test_sourced_classification_prod_endpoint_and_validation(client, monkeypatch):
    from app.research_notes import empty_notes, validate_notes
    notes=empty_notes()
    notes["classifications"]=[dict(identity="spotify:track:a",dimension="genre",label="Rock",source="Fixture")]
    main.store_research_notes(notes)
    assert client.get("/api/research-notes").json()==notes
    with pytest.raises(ValueError):
        validate_notes(dict(notes,classifications=notes["classifications"]*2))
    with pytest.raises(ValueError):
        validate_notes(dict(notes,classifications=[dict(notes["classifications"][0],source="")]))
    raw=json.dumps([dict(ts="2024-01-01T00:00:00Z",ms_played=1000,master_metadata_track_name="A",master_metadata_album_artist_name="X",spotify_track_uri="spotify:track:a")])
    assert upload(client,"history.json",raw).status_code==200
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    r=client.get("/api/analysis?kind=classifications&mode=listening&type=genre")
    assert r.status_code==200
    assert r.json()["coverage"]==1
    assert r.json()["rows"][0]["label"]=="Rock"
    assert client.get("/api/analysis?kind=classifications&type=language").json()["coverage"]==0


def test_packed_transport_batch_boundaries_and_bad_rows():
    from app.engine import run_analysis
    from fastapi import HTTPException
    script=main.ROOT/"analysis-cli.mjs"
    row=("2024-01-01T00:00:00.000Z","spotify:track:a","音楽\nquoted \"title\"","Artist",None,1000,False,None)
    params=dict(kind="quality",tz="UTC")
    assert run_analysis(script,params,[],(row for _ in range(513)),ordered=True,packed=True)["history"]["events"]==513
    with pytest.raises(HTTPException) as exc:
        run_analysis(script,params,[],[row[:-1]],ordered=True,packed=True)
    assert exc.value.status_code==400
    with pytest.raises(HTTPException) as exc:
        run_analysis(script,params,[],[row,("2023-01-01T00:00:00.000Z",*row[1:])],ordered=True,packed=True)
    assert exc.value.status_code==400


def test_large_notes_and_public_section_projection(client, monkeypatch):
    from app.research_notes import empty_notes, validate_notes
    notes=empty_notes()
    notes["eras"]=[dict(tz="UTC",start="2024-01",end="2024-01",label="Fixture")]
    notes["classifications"]=[dict(identity=f"spotify:track:{i//3}",dimension=("genre","subgenre","language")[i%3],label="Fixture",source="Synthetic source") for i in range(30000)]
    main.store_research_notes(notes)
    with pytest.raises(ValueError):
        validate_notes(dict(notes,classifications=[notes["classifications"][0]]*60001))
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    r=client.get("/api/research-notes?section=eras")
    assert r.status_code==200
    assert r.json()["eras"]==notes["eras"]
    assert r.json()["classifications"]==[]
    assert r.json()["counts"]["classifications"]==30000
    assert client.get("/api/research-notes?section=invalid").status_code==400


def test_production_research_pagination_reuses_bounded_cache_blocks(client, monkeypatch):
    import sqlite3
    rows=[dict(ts="2024-01-01T00:00:00Z",ms_played=1000,master_metadata_track_name=f"Track {i}",master_metadata_album_artist_name="Artist",spotify_track_uri=f"spotify:track:{i}") for i in range(253)]
    assert upload(client,"history.json",json.dumps(rows)).status_code==200
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    original=main._calculate_analysis
    calls=[]
    def counted(params):
        calls.append((params["offset"],params.get("_page_size")))
        return original(params)
    monkeypatch.setattr(main,"_calculate_analysis",counted)
    def get(offset):
        r=client.get(f"/api/analysis?kind=collection-listening&mode=outside&offset={offset}")
        assert r.status_code==200
        return r.json()
    a,b,c=get(0),get(50),get(150)
    assert calls==[(0,200)]
    assert a["total"]==b["total"]==c["total"]==253
    assert a["page_size"]==b["page_size"]==c["page_size"]==50
    assert len({r["id"] for x in (a,b,c) for r in x["rows"]})==150
    d=get(175)
    assert calls[-1]==(175,50)
    assert d["rows"][:25]==c["rows"][25:]
    assert get(250)["rows"] and len(get(250)["rows"])==3
    assert calls[-1]==(200,200)
    assert get(-1)==a
    assert len(calls)==3


def test_stats_independent_of_storage_order(client):
    import sqlite3
    records=[
        event("2025-01-01T00:00:00Z",1000,title="Z",spotify_track_uri="spotify:track:shared",conn_country="JP",skipped=False),
        event("2024-12-31T23:00:00Z",2000,title="A",spotify_track_uri="spotify:track:shared",conn_country="FR",skipped=True),
        event("2024-03-31T01:30:00Z",0,title="Zero",skipped=False),
    ]
    assert upload(client,"history.json",json.dumps(records)).status_code==200
    params=[dict(tz=tz,metric=metric,year=year) for tz in ("UTC","Asia/Tokyo","Europe/Paris") for metric in ("ms","plays") for year in ("all","2024")]
    expected=[client.get("/api/stats",params=q).json() for q in params]
    with sqlite3.connect(main.DB) as c:
        columns=",".join(row[1] for row in c.execute("PRAGMA table_info(plays)"))
        rows=c.execute(f"SELECT {columns} FROM plays ORDER BY ts DESC").fetchall()
        c.execute("DELETE FROM plays")
        c.executemany(f"INSERT INTO plays ({columns}) VALUES ({','.join('?' for _ in rows[0])})",rows)
    actual=[client.get("/api/stats",params=q).json() for q in params]
    assert actual==expected


def test_concentration_public_endpoint(client, monkeypatch):
    import sqlite3
    rows=[event("2024-01-01T00:00:00Z",8000,title="A",spotify_track_uri="spotify:track:a"),
          event("2024-01-02T00:00:00Z",2000,title="B",spotify_track_uri="spotify:track:b")]
    assert upload(client,"history.json",json.dumps(rows)).status_code==200
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    r=client.get("/api/analysis?kind=concentration&mode=tracks")
    assert r.status_code==200
    assert r.json()["identities"]==2
    assert r.json()["top"][0]["share"]==0.8
    assert r.json()["rows"][0]["year"]=="2024"
    assert r.json()["page_size"]==50


def test_streamed_legacy_analyses_empty_and_invalid():
    from app.engine import run_analysis
    from fastapi import HTTPException
    script=main.ROOT/"analysis-cli.mjs"
    empty=run_analysis(script,dict(kind="search",q=""),[],iter(()),ordered=True,packed=True)
    assert empty==dict(rows=[],total=0,offset=0,page_size=25,detail=None)
    assert run_analysis(script,dict(kind="ranking-history"),[],iter(()),ordered=True,packed=True)["years"]==[]
    with pytest.raises(HTTPException) as exc:
        run_analysis(script,dict(kind="recap",start_a="bad",end_a="2024-01-01"),[],iter(()),ordered=True,packed=True)
    assert exc.value.status_code==400


def test_playlist_diversity_public_endpoint(client, monkeypatch):
    import sqlite3
    assert upload(client,"Mixed.csv","Track URI,Track Name,Artist Name(s)\nspotify:track:a,A,X\nspotify:track:a,A,X\nspotify:track:b,B,Y\n").status_code==200
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    r=client.get("/api/analysis?kind=playlist-diversity")
    assert r.status_code==200
    row=r.json()["rows"][0]
    assert row["entries"]==3 and row["unique"]==2 and row["duplicates"]==1
    assert row["artist_coverage"]==1 and row["artist_credits"]==2
    assert r.json()["page_size"]==50


def test_collection_scope_preserves_exact_ids_and_legacy_fallback(client, monkeypatch):
    from app.collection_scope import collection_scope
    assert collection_scope(dict(kind="library",id="01"))==((),True,True)
    assert collection_scope(dict(kind="compare",a="1",b="9223372036854775808"))==((1,),False,True)
    assert collection_scope(dict(kind="genealogy",id="1"))==(None,False,True)
    assert collection_scope(dict(kind="musical-chaos",mode="listening",id="1"))==(None,False,True)
    for name, uri in [("A","a"),("B","b"),("C","c")]:
        assert upload(client,name+".csv",f"Track URI,Track Name,Artist Name(s)\nspotify:track:{uri},{name},X\n").status_code==200
    all_collections=main._analytics_source()["playlists"]
    a=all_collections[0]["id"]
    b=all_collections[1]["id"]
    assert main._analytics_source(playlist_ids=(a,))["playlists"]==[all_collections[0]]
    assert main._analytics_source(playlist_ids=(),fallback_all=True)["playlists"]==all_collections
    assert main._analytics_source(playlist_ids=())["playlists"]==[]
    assert all(not p["tracks"] for p in main._analytics_source(include_entries=False)["playlists"])
    import sqlite3
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    original=main._analytics_source
    calls=[]
    def observed(*args,**kwargs):
        calls.append(kwargs)
        return original(*args,**kwargs)
    monkeypatch.setattr(main,"_analytics_source",observed)
    def get(**q):
        r=client.get("/api/analysis",params=q)
        assert r.status_code==200
        return r.json()
    assert get(kind="library",id=str(a))["collections"]==1
    assert calls[-1]["playlist_ids"]==(a,)
    assert get(kind="library",id="01")["collections"]==3
    assert calls[-1]["fallback_all"]
    assert get(kind="compare",a=str(a),b=str(b))["shared"]==0
    assert calls[-1]["playlist_ids"]==(a,b)
    assert get(kind="search",type="playlists",q="A")["total"]==1
    assert calls[-1]["include_entries"] is False
    assert get(kind="genealogy",id=str(a))["unique"]==1
    assert calls[-1]["playlist_ids"] is None
    before=len(calls)
    assert get(kind="search",q="")["total"]==0
    assert len(calls)==before


def test_prod_bounded_native_parser_and_legacy_scanner_parity(client, monkeypatch):
    import sqlite3
    from datetime import datetime, timedelta, timezone
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    records = [event((start + timedelta(seconds=i)).isoformat(), i, title="日本語 🎵 "+str(i), platform="windows", extra={"nested":[i,"]"]}) for i in range(2100)]
    raw = json.dumps(records, ensure_ascii=False)
    for data in (raw, raw.encode(), raw.encode("utf-8-sig"), raw.encode("utf-16")):
        assert list(main.iter_history_records(data, native_limit=0)) == records
        assert list(main.iter_history_records(data)) == records
    for data in (raw[:-1]+",]", raw+" null", '{"ts":"x"}', b'[{"ts":"\\xed\\xa0\\x80"}]'):
        # The invalid UTF-8 byte sequence is constructed explicitly below.
        if isinstance(data, bytes):
            data = bytes([91,34,237,160,128,34,93])
        for limit in (0, 8*1024*1024):
            with pytest.raises((ValueError, UnicodeError)):
                list(main.iter_history_records(data, native_limit=limit))
    assert upload(client, "native.json", raw.encode()).json()["plays"] == len(records)
    with sqlite3.connect(main.DB) as c:
        before = c.execute("SELECT id,ts,title,ms,platform FROM plays ORDER BY id").fetchall()
        c.execute("UPDATE plays SET platform=NULL WHERE title=?", (records[0]["master_metadata_track_name"],))
    monkeypatch.setattr(main, "NATIVE_HISTORY_CHARS", 0)
    extra = event("2025-01-01T00:00:00Z", 5, title="New", platform="ios")
    result = upload(client, "scanner.json", json.dumps(records+[extra]).encode()).json()
    assert result["plays"] == 1
    with sqlite3.connect(main.DB) as c:
        after = c.execute("SELECT id,ts,title,ms,platform FROM plays WHERE title!='New' ORDER BY id").fetchall()
    assert before == after


def test_prod_metric_switch_reuses_exact_aggregate(client, monkeypatch):
    import sqlite3
    rows = [event("2024-01-01T00:00:00Z", 12000, title="Long", spotify_track_uri="spotify:track:long")]
    rows += [event(f"2024-01-01T00:00:{i:02}Z", 100, title="Repeated", spotify_track_uri="spotify:track:repeat") for i in range(1, 5)]
    assert upload(client, "history.json", json.dumps(rows)).status_code == 200
    params = dict(year="2024", tz="Asia/Tokyo")
    expected = {metric: client.get("/api/stats", params=dict(params, metric=metric)).json() for metric in ("ms", "plays")}
    assert expected["ms"]["tracks"][0]["name"] == "Long"
    assert expected["plays"]["tracks"][0]["name"] == "Repeated"
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main, "MODE", "prod")
    original, calls = main._calculate_stats, []
    def measured(*args):
        calls.append(args)
        return original(*args)
    monkeypatch.setattr(main, "_calculate_stats", measured)
    for metric in ("plays", "ms", "plays"):
        response = client.get("/api/stats", params=dict(params, metric=metric))
        assert response.status_code == 200 and response.json() == expected[metric]
    assert len(calls) == 1 and calls[0][2] == "both"
    assert client.get("/api/stats?metric=both").status_code == 400
    assert client.get("/api/stats?metric=invalid").status_code == 400
    assert client.get("/api/stats", params=dict(params, metric="ms", until="2024-01-02")).status_code == 200
    assert len(calls) == 2


def test_member_platform_cache_keeps_legacy_fingerprints_and_categories(client):
    import hashlib
    import sqlite3
    from datetime import datetime, timedelta, timezone
    platforms = ["Windows 11 SECRET-DEVICE", "Windows 11 SECRET-DEVICE", "android 14", "android 14", " ", "", None, {}, ["android"], "web player", "Windows " + "x" * 300, "Windows 11 SECRET-DEVICE", "ios", "ios"]
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    records = [event((start + timedelta(seconds=i)).isoformat(), i, platform=raw) for i, raw in enumerate(platforms)]
    expected = {}
    for r in records:
        values = [main.timestamp(r["ts"]), None, r["master_metadata_track_name"], r["master_metadata_album_artist_name"], None, r["ms_played"], None, None, None, r["platform"], None, None]
        key = hashlib.sha256(json.dumps(values, ensure_ascii=False).encode()).hexdigest()
        expected[key] = main.classify_platform(r["platform"])
    assert upload(client, "history.json", json.dumps(records)).json()["plays"] == len(records)
    assert upload(client, "history.json", json.dumps(records)).json()["plays"] == 0
    with sqlite3.connect(main.DB) as c:
        assert dict(c.execute("SELECT id, platform FROM plays")) == expected
    assert b"SECRET-DEVICE" not in main.DB.read_bytes()


def test_library_counts_single_scan_preserves_distinct_and_membership_semantics(client):
    import sqlite3
    uris = [None, "", "spotify:track:", "spotify:track:A", "spotify:track:a", "spotify:local:x", "spotify:local:日本語", "Spotify:track:A", "spotify:episode:x", "spotify:track", "other"]
    # The API initializes an empty ADMIN archive lazily.
    assert client.get("/api/stats").status_code == 200
    with sqlite3.connect(main.DB) as c:
        assert tuple(main.library_counts(c)) == (0, 0, 0)
        c.executemany("INSERT INTO entries(playlist_id,position,uri,title) VALUES(?,?,?,?)", [(p, i, uri, "Song") for p in (1, 2) for i, uri in enumerate(uris)])
        assert tuple(main.library_counts(c)) == (3, 2, 22)
        legacy = tuple(c.execute(sql).fetchone()[0] for sql in (
            "SELECT count(DISTINCT uri) FROM entries WHERE substr(uri,1,14)='spotify:track:'",
            "SELECT count(DISTINCT uri) FROM entries WHERE substr(uri,1,14)='spotify:local:'",
            "SELECT count(*) FROM entries"))
        assert tuple(main.library_counts(c)) == legacy
    data = client.get("/api/stats").json()
    assert (data["library_tracks"], data["local_tracks"], data["library_entries"]) == (3, 2, 22)


def test_projected_core_transport_matches_full_rows_and_endpoint(client):
    from app.engine import run_analysis
    from fastapi import HTTPException
    records = [
        dict(ts="2024-03-30T23:30:00Z",ms_played=1000,master_metadata_track_name="音楽",master_metadata_album_artist_name="A",master_metadata_album_album_name="Album",spotify_track_uri="spotify:track:a",shuffle=True,platform="windows"),
        dict(ts="2024-03-31T01:30:00Z",ms_played=2000,master_metadata_track_name="B",master_metadata_album_artist_name="B",master_metadata_album_album_name="Other",shuffle=False,platform="android"),
        dict(ts="2024-03-31T01:30:00Z",ms_played=0,master_metadata_track_name="Zero",spotify_track_uri="spotify:track:z"),
        dict(ts="2025-01-01T00:00:00Z",ms_played=3000,master_metadata_track_name="音楽",master_metadata_album_artist_name="A",spotify_track_uri="spotify:track:a"),
    ]
    assert upload(client,"history.json",json.dumps(records)).status_code==200
    rows=main._analytics_source(True)["events"]
    script=main.ROOT/"analysis-cli.mjs"
    full=("ts","uri","title","artist","album","ms","shuffle","platform")
    core=("ts","uri","title","artist","ms")
    queries=[dict(kind="archaeology",limit=180),dict(kind="archaeology",type="artists",mode="inactive",limit=90),
             dict(kind="lifecycle",mode="tracks",type="cohorts"),dict(kind="lifecycle",mode="artists"),
             dict(kind="concentration",mode="tracks",metric="ms"),dict(kind="concentration",mode="artists",metric="plays"),
             dict(kind="musical-profile",mode="eras"),dict(kind="musical-profile",mode="eras",type="transitions"),dict(kind="musical-profile",mode="dna",type="persistent"),
             dict(kind="history"),dict(kind="collection-listening",mode="outside"),
             dict(kind="collection-listening",mode="matched"),dict(kind="time-machine",start_a="2024-03-31"),
             dict(kind="musical-chaos",mode="listening"),dict(kind="classifications",mode="listening",type="genre"),
             dict(kind="decades",start_a="2024-01-01",end_a="2025-12-31"),
             dict(kind="entity",type="artists",entity="A"),dict(kind="entity",type="tracks",entity="spotify:track:a"),
             dict(kind="ranking-history",type="artists"),dict(kind="ranking-history",type="tracks",scope="all"),
             dict(kind="ranking-comparison",type="tracks",start_a="2024-01-01",end_a="2024-12-31",start_b="2025-01-01",end_b="2025-12-31",limit=10),
             dict(kind="multi-artists",selected='["A","B"]')]
    for tz in ("UTC","Asia/Tokyo","Europe/Paris"):
        for p in queries:
            params=dict(p,tz=tz)
            expected=run_analysis(script,params,[],(tuple(e.get(k) for k in full) for e in rows),ordered=True,packed=True)
            actual=run_analysis(script,params,[],(tuple(e.get(k) for k in core) for e in rows),ordered=True,packed="core")
            assert actual==expected
            response=client.get("/api/analysis",params=params)
            assert response.status_code==200
            assert response.json()==expected
    with pytest.raises(HTTPException) as exc:
        run_analysis(script,dict(kind="concentration"),[],[tuple(rows[0].get(k) for k in full)],ordered=True,packed="core")
    assert exc.value.status_code==400


def test_prod_hour_projection_exact_and_fallback():
    from app.query_scope import local_hour_projection
    from datetime import datetime, timedelta, timezone
    from zoneinfo import ZoneInfo
    samples = []
    for year in (1970, 1976, 1980, 1995, 2011, 2024, 2026):
        for month in (1, 3, 4, 9, 10, 12):
            for day in (1, 25, 26, 27, 28, 29, 30, 31):
                try:
                    start=datetime(year,month,day,tzinfo=timezone.utc)
                except ValueError:
                    continue
                for hour in (0,1,2,3,14,15,22,23):
                    for seconds in (0,1,1800,3599.999999):
                        samples.append((start+timedelta(hours=hour,seconds=seconds)).isoformat())
    samples += ["1969-12-31T23:59:59+00:00","2027-01-01T00:00:00+00:00","2024-01-01T00:00:00+09:00","2024-01-01T00:00:00Z"]
    for name in ("Asia/Tokyo","Europe/Paris","Asia/Kathmandu","America/St_Johns","UTC"):
        for rows in (samples,list(reversed(samples)),samples[::7]):
            zone=ZoneInfo(name)
            before,after=local_hour_projection(zone,False),local_hour_projection(zone)
            assert [after(ts) for ts in rows]==[before(ts) for ts in rows]
    with pytest.raises(ValueError):
        local_hour_projection(ZoneInfo("Europe/Paris"))("bad")


def test_prod_stats_hour_projection_endpoint_parity(client, monkeypatch):
    from app.query_scope import local_hour_projection
    from datetime import datetime, timedelta, timezone
    start=datetime(2024,3,30,tzinfo=timezone.utc)
    rows=[dict(ts=(start+timedelta(minutes=i*15)).isoformat(),ms_played=i%13*1000,master_metadata_track_name=f"Track {i%11}",master_metadata_album_artist_name=f"Artist {i%7}",skipped=i%3==0) for i in range(400)]
    assert upload(client,"history.json",json.dumps(rows)).status_code==200
    for tz in ("Asia/Tokyo","Europe/Paris","Asia/Kathmandu"):
        for year,since,until in (("all","",""),("2024","2024-03-31","2024-04-01"),("2023","","")):
            args=(year,tz,"both",until,since)
            expected=main._calculate_stats(*args)
            with monkeypatch.context() as m:
                m.setattr(main,"local_hour_projection",lambda zone:local_hour_projection(zone,False))
                assert main._calculate_stats(*args)==expected


def test_semantic_production_cache_reuses_equivalent_requests(client, monkeypatch):
    import sqlite3
    from app.analysis_key import semantic_analysis_params
    rows=[dict(ts=f"2024-01-{i%28+1:02}T00:00:00Z",ms_played=i*1000,master_metadata_track_name=f"Track {i}",master_metadata_album_artist_name="Artist",spotify_track_uri=f"spotify:track:{i}") for i in range(1,80)]
    assert upload(client,"history.json",json.dumps(rows)).status_code==200
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    original=main._calculate_analysis
    calls=[]
    def counted(params):
        calls.append(dict(params))
        return original(params)
    monkeypatch.setattr(main,"_calculate_analysis",counted)
    def get(**params):
        r=client.get("/api/analysis",params=params)
        assert r.status_code==200,r.text
        return r.json()
    irrelevant=dict(q="ignored",year="2025",since="2025-01-01",id="987",selected="different")
    for kind,defaults in (("quality",{}),("concentration",{"mode":"tracks","metric":"ms"}),("lifecycle",{"mode":"tracks"}),("musical-profile",{"mode":"eras"})):
        n=len(calls)
        a=get(kind=kind,tz="UTC")
        b=get(kind=kind,tz="UTC",**defaults,**irrelevant)
        assert a==b
        assert len(calls)==n+1
        assert get(kind=kind,tz="Asia/Tokyo") is not None
        assert len(calls)==n+2
    n=len(calls)
    a=get(kind="archaeology",limit=180)
    b=get(kind="archaeology",limit=180,mode="rediscovered",tz="unused",year="2024",id="11")
    assert a==b and len(calls)==n+1
    get(kind="archaeology",limit=90)
    assert len(calls)==n+2
    n=len(calls)
    get(kind="concentration",mode="artists")
    get(kind="concentration",mode="artists",metric="plays")
    assert len(calls)==n+2
    assert client.get("/api/analysis?kind=concentration&mode=invalid").status_code==400
    assert client.get("/api/analysis?kind=quality&tz=Invalid/Zone").status_code==400
    unknown={"kind":"not-audited","q":"keep","year":"2024"}
    assert semantic_analysis_params(unknown)==unknown


def test_history_only_loads_selected_playlist(client, monkeypatch):
    from app.engine import run_analysis
    for name, uri in [("A","a"),("B","b"),("C","c")]:
        assert upload(client,name+".csv",f"Track URI,Track Name,Artist Name(s)\nspotify:track:{uri},{name},X\n").status_code==200
    assert upload(client,"history.json",json.dumps([dict(ts="2024-01-01T00:00:00Z",ms_played=1000,master_metadata_track_name="A",master_metadata_album_artist_name="X",spotify_track_uri="spotify:track:a")])).status_code==200
    source=main._analytics_source(True)
    original=main._analytics_source
    calls=[]
    def observed(*args,**kwargs):
        calls.append(kwargs)
        return original(*args,**kwargs)
    monkeypatch.setattr(main,"_analytics_source",observed)
    selected=str(source["playlists"][0]["id"])
    for ident in ("",selected,"0"+selected,"999999"):
        params=dict(kind="history",id=ident,tz="UTC")
        expected=run_analysis(main.ROOT/"analysis-cli.mjs",params,source["playlists"],source["events"],ordered=True)
        before=len(calls)
        response=client.get("/api/analysis",params=params)
        assert response.status_code==200
        assert response.json()==expected
        if not ident:assert len(calls)==before
        else:
            assert len(calls)==before+1
            assert calls[-1]["playlist_ids"]==((int(selected),) if ident==selected else (999999,) if ident=="999999" else ())


def test_production_calendar_counter_references_match_original(client):
    from datetime import datetime, timedelta, timezone
    start=datetime(2023,12,29,tzinfo=timezone.utc)
    rows=[dict(ts=(start+timedelta(hours=i*3)).isoformat(),ms_played=(2**53-1 if i%29==0 else 0 if i%13==0 else i%101+1),master_metadata_track_name=f"Track {i%23}",master_metadata_album_artist_name=f"Artist {i%7}" if i%17 else None,master_metadata_album_album_name=f"Album {i%11}" if i%13 else None,skipped=i%3==0,conn_country="JP" if i%5 else None) for i in range(1200)]
    # Deliberately import out of chronological order.
    assert upload(client,"history.json",json.dumps(rows[::2]+rows[1::2])).status_code==200
    for tz in ("UTC","Asia/Tokyo","Europe/Paris","Asia/Kathmandu","America/St_Johns"):
        for year,since,until in (("all","",""),("2024","2024-03-30","2024-04-02"),("2025","",""),("2023","","2024-01-01")):
            args=(year,tz,"both",until,since)
            expected=main._calculate_stats(*args,calendar_refs=False)
            assert main._calculate_stats(*args,calendar_rollup=False)==expected
            assert main._calculate_stats(*args)==expected


def test_offline_dashboard_snapshots_bypass_cold_calculation_and_reject_stale_files(client, monkeypatch):
    import os
    import sqlite3
    from app.dashboard_snapshot import prepare_snapshots, load_snapshot, snapshot_path, ZONES, MAX_BYTES
    rows=[dict(ts="2024-03-31T00:30:00Z",ms_played=1234,master_metadata_track_name="音楽",master_metadata_album_artist_name="X"),
          dict(ts="2024-12-31T23:30:00Z",ms_played=5678,master_metadata_track_name="Other",master_metadata_album_artist_name="Y")]
    assert upload(client,"history.json",json.dumps(rows)).status_code==200
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    original=main._calculate_stats
    version=main.app.version
    expected={tz:original("all",tz,"both","","") for tz in ZONES}
    paths=prepare_snapshots(main.DB,version,original)
    assert snapshot_path(main.DB,"UTC") in paths
    for path in paths:
        assert path.stat().st_size<=MAX_BYTES
    calls=[]
    def counted(*args,**kwargs):
        calls.append(args)
        return original(*args,**kwargs)
    monkeypatch.setattr(main,"_calculate_stats",counted)
    revision=main._db_revision()
    for tz in ZONES:
        if snapshot_path(main.DB,tz) not in paths:
            continue
        assert load_snapshot(main.DB,tz,version,revision)==expected[tz]
        assert load_snapshot(main.DB,tz,"different-version",revision) is None
        for metric in ("ms","plays"):
            response=client.get("/api/stats",params=dict(tz=tz,metric=metric))
            assert response.status_code==200
            assert response.json()=={**expected[tz]["common"],**expected[tz][metric]}
    assert calls==[]
    assert client.get("/api/stats",params=dict(tz="UTC",year="2024")).status_code==200
    assert len(calls)==1
    path=snapshot_path(main.DB,"UTC")
    raw=path.read_bytes()
    path.write_bytes(b"{broken")
    assert load_snapshot(main.DB,"UTC",version,revision) is None
    path.write_bytes(b"x"*(MAX_BYTES+1))
    assert load_snapshot(main.DB,"UTC",version,revision) is None
    path.write_bytes(raw)
    s=main.DB.stat()
    os.utime(main.DB,ns=(s.st_atime_ns,s.st_mtime_ns+1000000))
    assert load_snapshot(main.DB,"UTC",version,main._db_revision()) is None
    assert client.get("/api/stats",params=dict(tz="UTC")).status_code==200
    assert len(calls)==2


def test_offline_dashboard_admin_cli_creates_readable_results(tmp_path):
    import subprocess
    import sys
    from app.dashboard_snapshot import snapshot_path, load_snapshot
    db=tmp_path/"archive.sqlite3"
    history=tmp_path/"history.json"
    history.write_text(json.dumps([dict(ts="2024-01-01T00:00:00Z",ms_played=1000,master_metadata_track_name="A")]))
    proc=subprocess.run([sys.executable,"-m","app.admin","--db",str(db),str(history),"--precompute-stats"],capture_output=True,text=True,timeout=30)
    assert proc.returncode==0,proc.stderr
    assert snapshot_path(db,"UTC").is_file()
    s=db.stat()
    revision=(str(db.resolve()),s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
    result=load_snapshot(db,"UTC",main.app.version,revision)
    assert result is not None and result["common"]["total_ms"]==1000


def test_public_timestamp_fast_format_exact_parity():
    from datetime import datetime, timedelta, timezone
    values = [None, "", "0001-01-01T00:00:00+00:00",
              "9999-12-31T23:59:59.999999+00:00",
              "2024-02-29T23:59:59.000001+00:00",
              "2024-02-29T23:59:59.999999+00:00",
              "2024-01-01 00:00:00+00:00", "2024-01-01T00:00:00Z",
              "20240101T000000+0000", "2024-01-01T00:00:00.1+00:00",
              "2024-01-01T00:00:00,123456+00:00",
              "2024-01-01T00:00:00-00:00", "2024-01-01T00:00:00+09:00",
              "2024-01-01T00:00:00", "2024-01-01"]
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    values += [(start + timedelta(seconds=i*137, microseconds=i*311 % 1000000)).isoformat() for i in range(10000)]
    for value in values:
        assert main.public_timestamp(value) == main.public_timestamp(value, fast=False)
    for value in ("not a timestamp", "2024-02-30T00:00:00+00:00", "2024-01-01T25:00:00+00:00"):
        with pytest.raises(ValueError):
            main.public_timestamp(value)


def test_compact_stats_identities_preserve_rankings_and_metadata(client):
    from datetime import datetime, timedelta, timezone
    start = datetime(2023, 12, 31, 12, tzinfo=timezone.utc)
    names = ["Z", "A", "日本語", "😀", "\ue000", 'Quoted "name"', "é", "e\u0301"]
    rows = []
    for i in range(1200):
        rows.append(dict(ts=(start + timedelta(hours=i*3)).isoformat(), ms_played=(i%7)*1000,
                         master_metadata_track_name=names[i%len(names)] + str(i%123),
                         spotify_track_uri=None if i%9==0 else f"spotify:track:{i%149}",
                         master_metadata_album_artist_name=names[i%len(names)] if i%11 else None,
                         master_metadata_album_album_name=names[(i//3)%len(names)] if i%13 else None,
                         skipped=i%3==0, conn_country="JP" if i%2 else "FR"))
    assert upload(client,"history.json",json.dumps(rows)).status_code == 200
    for tz in ("UTC","Asia/Tokyo","Europe/Paris"):
        for year, until, since in (("all","",""),("2024","2024-03-31","2024-01-01"),("1999","","")):
            for metric in ("ms","plays","both"):
                args=(year,tz,metric,until,since)
                expected = main._calculate_stats(*args,compact_identities=False)
                assert main._calculate_stats(*args,compact_identities=True,fixed_identity_metadata=False) == expected
                assert main._calculate_stats(*args,compact_identities=True,fixed_identity_metadata=True) == expected


def test_history_projection_keeps_required_fields():
    for kind in ("entity", "ranking-history", "ranking-comparison"):
        assert not main._uses_core_history(dict(kind=kind,type="albums"))
        assert main._uses_core_history(dict(kind=kind,type="artists"))
        assert main._uses_core_history(dict(kind=kind,type="tracks"))
    for kind in ("quality","insights","search","recap"):
        assert not main._uses_core_history(dict(kind=kind,type="tracks"))


def test_import_timestamp_fast_preserves_fingerprints():
    from datetime import datetime, timedelta, timezone
    samples = [None, 123, [], {}, "", "2024-01-01",
               "2024-01-01T00:00:00.000000+00:00", "2024-01-01T00:00:00.000000Z",
               "2024-01-01T00:00:00,123456+00:00", "2024-01-01T00:00:00-00:00",
               "2024-02-30T00:00:00+00:00", "2024-01-01 00:00:00+00:00",
               "2024-01-01T00:00:00+09:00", "2024-01-01T00:00:00",
               "0001-01-01T00:00:00+09:00", "9999-12-31T23:59:59-09:00",
               "2024-01-01T00:00:00.1Z", "2024-01-01T00:00:00.123456789Z",
               "2024-01-01T12:00+00:00", "2024-01-01T00:00:00+00:00:00",
               "2024-01-01T00:00:00+0000", "2024-01-01T000000+00:00"]
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    for i in range(5000):
        value = (start + timedelta(seconds=i*137, microseconds=i*311%1000000)).isoformat()
        samples.extend((value, value.replace("+00:00","Z")))
    for value in samples:
        assert main.timestamp(value) == main.timestamp(value, fast=False)


def test_prod_snapshot_cache_blocks_match_uncached_pages(client, monkeypatch):
    import sqlite3
    def csv(ids):
        return "Track URI,Track Name,Artist Name(s)\n"+"\n".join(f"spotify:track:{i},Track {i},Artist" for i in ids)+"\n"
    assert upload(client,"many.csv",csv(range(650))).status_code==200
    assert upload(client,"many.csv",csv(range(1,651))).status_code==200
    path="/api/playlists/1/snapshots"
    queries=[dict(mode=mode,offset=offset,q="Track") for mode,offsets in (
        ("shared",[0,100,300,350,400,600,-1]),("retained",[0,50,150,175,200,600,-1])
    ) for offset in offsets]
    expected=[client.get(path,params=p).json() for p in queries]
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    original=main._calculate_playlist_snapshots
    calls=[]
    def counted(pid,params):
        calls.append((pid,params["mode"],params["offset"],params.get("_page_size")))
        return original(pid,params)
    monkeypatch.setattr(main,"_calculate_playlist_snapshots",counted)
    actual=[]
    for p in queries:
        response=client.get(path,params=p)
        assert response.status_code==200,response.text
        actual.append(response.json())
    assert actual==expected
    assert calls==[(1,"shared",0,400),(1,"shared",350,100),(1,"shared",400,400),
                   (1,"retained",0,200),(1,"retained",175,50),(1,"retained",200,200),(1,"retained",600,200)]
    # Same revision and page block must be served without a computation slot.
    assert main.ANALYSIS_SLOTS.acquire(blocking=False)
    assert main.ANALYSIS_SLOTS.acquire(blocking=False)
    try:
        assert client.get(path,params=queries[0]).json()==expected[0]
        assert client.get(path,params=dict(mode="removed",q="new")).status_code==503
    finally:
        main.ANALYSIS_SLOTS.release()
        main.ANALYSIS_SLOTS.release()
    assert client.get("/api/playlists/999/snapshots").status_code==404
    import os
    st=main.DB.stat()
    os.utime(main.DB,ns=(st.st_atime_ns,st.st_mtime_ns+1000000))
    assert client.get(path,params=queries[0]).json()==expected[0]
    assert calls[-1]==(1,"shared",0,400)


def test_playlist_content_groups_exact_order_and_empty(client, monkeypatch):
    with main.connect() as c:
        c.executemany("INSERT INTO playlists(id,name) VALUES (?,?)",
                      [(1,"z"),(2,"a"),(3,"m"),(4,"empty-a"),(5,"empty-b"),(6,"different"),(7,"liked")])
        entries = [(1,0,"spotify:track:1","One","A"),(1,1,None,"日本語","B"),
                   (1,2,"spotify:track:1","Alias","Other"),
                   (2,0,"","日本語","B"),(2,1,"spotify:track:1","Different title","C"),
                   (3,0,"spotify:track:1","One","A"),(3,1,None,"日本語","B"),
                   (6,0,"spotify:track:1","One","A"),(6,1,None,"日本語","C"),
                   (7,0,"spotify:track:1","One","A"),(7,1,None,"日本語","B")]
        c.executemany("INSERT INTO entries(playlist_id,position,uri,title,artist) VALUES (?,?,?,?,?)", entries)
    expected = {"z":["a","liked","m"],"a":["z","liked","m"],"liked":["z","a","m"],
                "m":["z","a","liked"],"different":[],"empty-a":[],"empty-b":[]}
    for mode in ("admin","prod"):
        monkeypatch.setattr(main,"MODE",mode)
        response = client.get("/api/playlists")
        assert response.status_code == 200
        rows = response.json()
        assert [r["name"] for r in rows] == ["z","a","different","liked","m","empty-a","empty-b"]
        assert {r["name"]:r["same_content"] for r in rows} == expected
        assert next(r for r in rows if r["name"]=="liked")["kind"] == "liked"


def test_compact_top_rows_numeric_cutoff_preserves_utf16_and_stability():
    import heapq
    import random
    rng = random.Random(192)
    names = ["A", "日本語", "😀", "\ue000", "\ud800", "é", "e\u0301", ""]
    for count in (0, 99, 100, 101, 4095, 4096, 10000):
        for profile in ("mixed", "all-tie", "late-tie", "sparse-high", "ascending", "descending"):
            rows = []
            for i in range(count):
                score = (1 if profile == "all-tie" else
                         100 if profile == "late-tie" and i >= 256 else
                         (100 if i % 1000 == 0 else 1) if profile == "sparse-high" else
                         i if profile == "ascending" else count-i if profile == "descending" else
                         rng.randrange(30))
                rows.append([rng.choice(names)+str(i%47), rng.choice(names),
                             i, score, score if i%3 else 1])
            if profile == "mixed":
                rng.shuffle(rows)
            for index in (3,4):
                expected = heapq.nsmallest(100, rows, key=lambda row:(-row[index],main.utf16(row[1]),main.utf16(row[0])))
                assert main.compact_top_rows(dict(enumerate(rows)).values(), index) == expected


def test_high_cardinality_compact_dashboard_ranking_parity(client):
    from datetime import datetime, timedelta, timezone
    start = datetime(2024,1,1,tzinfo=timezone.utc)
    events = [event((start+timedelta(minutes=i)).isoformat(), (i%43+1)*1000,
                    f"曲名{i}", spotify_track_uri=f"spotify:track:{i}") for i in range(5000)]
    assert upload(client,"history.json",json.dumps(events)).json()["plays"] == 5000
    args = ("all","UTC","both","","")
    assert main._calculate_stats(*args,compact_identities=True) == main._calculate_stats(*args,compact_identities=False)


def test_album_transport_full_parity_and_endpoint(client, monkeypatch):
    from app.engine import run_analysis
    from fastapi import HTTPException
    from datetime import datetime, timedelta, timezone
    start = datetime(2024,3,30,23,30,tzinfo=timezone.utc)
    records = [
        dict(ts=(start+timedelta(hours=i)).isoformat(), ms_played=(i%5)*1000,
             master_metadata_track_name=["音楽","Other","A"][i%3],
             master_metadata_album_artist_name=None if i%7==0 else "A",
             master_metadata_album_album_name=None if i%4==0 else ["Album","別のアルバム"][i%2],
             spotify_track_uri=None if i%11==0 else f"spotify:track:{i%13}",
             shuffle=i%2==0, platform="windows" if i%2 else "android")
        for i in range(520)]
    assert upload(client,"history.json",json.dumps(records)).json()["plays"]==len(records)
    assert upload(client,"library.csv","Track URI,Track Name,Artist Name(s),Album Name\nspotify:track:1,音楽,A,Album\n").status_code==200
    source=main._analytics_source(True)
    rows,collections=source["events"],source["playlists"]
    full=("ts","uri","title","artist","album","ms","shuffle","platform")
    album=full[:6]
    script=main.ROOT/"analysis-cli.mjs"
    queries=[
        dict(kind="search",type="all",q="a"),
        dict(kind="search",type="artists",q="a",entity=json.dumps(["albums",json.dumps(["A","Album"],separators=(",",":"))],separators=(",",":"))),
        dict(kind="search",type="albums",q="アルバム"),
        dict(kind="recap",start_a="2024-03-01",end_a="2024-12-31"),
        dict(kind="entity",type="albums",entity=json.dumps(["A","Album"],separators=(",",":"))),
        dict(kind="ranking-history",type="albums",scope="all"),
        dict(kind="ranking-comparison",type="albums",start_a="2024-03-01",end_a="2024-03-31",start_b="2024-04-01",end_b="2024-12-31",limit=10),
    ]
    for tz in ("UTC","Asia/Tokyo","Europe/Paris"):
        for query in queries:
            params=dict(query,tz=tz)
            assert main._uses_album_history(params) and not main._uses_core_history(params)
            expected=run_analysis(script,params,collections,(tuple(e.get(k) for k in full) for e in rows),ordered=True,packed=True)
            actual=run_analysis(script,params,collections,(tuple(e.get(k) for k in album) for e in rows),ordered=True,packed="album")
            assert actual==expected
            response=client.get("/api/analysis",params=params)
            assert response.status_code==200
            assert response.json()==expected
    for kind in ("quality","insights"):
        assert not main._uses_album_history(dict(kind=kind))
    for bad in (full,album[:-1]):
        with pytest.raises(HTTPException) as exc:
            run_analysis(script,dict(kind="recap",start_a="2024-01-01",end_a="2024-12-31"),[],[tuple(rows[0].get(k) for k in bad)],ordered=True,packed="album")
        assert exc.value.status_code==400


def test_playlist_summary_cache_exact_pages_and_revision(client, monkeypatch):
    import os
    import sqlite3
    raw = ("Track URI,Track Name,Artist Name(s),Added At\n"
           "spotify:track:1,Été,Artist,2024-01-01T00:00:00Z\n"
           "spotify:track:2,Other,Artist,2024-02-01T00:00:00Z\n"
           "spotify:track:3,ÉTÉ,Artist,1970-01-01T00:00:00Z\n"
           "spotify:track:4,Unknown,Artist,\n")
    assert upload(client,"list.csv",raw).status_code==200
    with main.connect() as c:
        c.execute("INSERT INTO playlists(name) VALUES (?)",("empty",))
        empty_pid=c.execute("SELECT id FROM playlists WHERE name='empty'").fetchone()[0]
    pid=client.get("/api/playlists").json()[0]["id"]
    path=f"/api/playlists/{pid}"
    queries=[{"limit":1,"offset":0},{"limit":1,"offset":1},
             {"limit":1,"offset":999},{"q":"ÉTÉ","limit":1},
             {"q":"absent"},{"q":"ÉTÉ","offset":1}]
    expected=[client.get(path,params=q).json() for q in queries]
    assert expected[0]["total"]==4
    assert expected[3]["total"]==2
    assert expected[4]["total"]==0
    assert expected[0]["growth"]==[{"month":"2024-01","count":1},{"month":"2024-02","count":1}]
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    calls=[]
    original=main._playlist_summary
    def counted(c,pid):
        calls.append(pid)
        return original(c,pid)
    monkeypatch.setattr(main,"_playlist_summary",counted)
    monkeypatch.setattr(main,"MODE","prod")
    for q,want in zip(queries,expected):
        response=client.get(path,params=q)
        assert response.status_code==200
        assert response.json()==want
    assert calls==[pid]
    empty=client.get(f"/api/playlists/{empty_pid}").json()
    assert empty["total"]==0 and empty["growth"]==[] and empty["tracks"]==[]
    assert client.get(f"/api/playlists/{empty_pid}",params={"q":"x"}).json()==empty
    assert calls==[pid,empty_pid]
    assert client.get("/api/playlists/999999").status_code==404
    assert calls==[pid,empty_pid]
    with sqlite3.connect(main.DB) as c:
        c.execute("UPDATE entries SET added=? WHERE playlist_id=? AND position=(SELECT min(position) FROM entries WHERE playlist_id=?)",
                  ("2025-03-01T00:00:00Z",pid,pid))
    st=main.DB.stat()
    os.utime(main.DB,ns=(st.st_atime_ns,st.st_mtime_ns+1000000))
    result=client.get(path).json()
    assert result["growth"]==[{"month":"2024-02","count":1},{"month":"2025-03","count":1}]
    assert calls==[pid,empty_pid,pid]



def test_production_calendar_rollup_positive_local_days_and_iso_boundaries(client):
    rows = [event(ts, ms, "Track") for ts, ms in (
        ("2020-12-31T23:30:00Z", 10), ("2021-01-01T00:30:00Z", 20),
        ("2021-01-03T23:30:00Z", 30), ("2021-01-04T00:30:00Z", 40),
        ("2021-02-01T00:00:00Z", 0), ("2021-03-28T01:30:00Z", 50),
    )]
    assert upload(client,"history.json",json.dumps(rows[::-1])).json()["plays"]==len(rows)
    for tz in ("UTC","Asia/Tokyo","Europe/Paris","America/St_Johns"):
        for year, until, since in (("all","",""),("2021","2021-01-03","2021-01-01"),("2021","2021-02-01","2021-02-01"),("1999","","")):
            args=(year,tz,"both",until,since)
            expected=main._calculate_stats(*args,calendar_refs=False)
            assert main._calculate_stats(*args,calendar_rollup=False)==expected
            assert main._calculate_stats(*args)==expected
    common=main._calculate_stats("all","UTC","both","","")["common"]
    assert common["records"]["week"]=={"label":"2020-W53","ms":60}
    assert common["months"]==[{"label":"2020-12","ms":10},{"label":"2021-01","ms":90},{"label":"2021-03","ms":50}]


def test_projected_collection_analytics_preserve_full_source_and_results(client, monkeypatch):
    import sqlite3
    from app.engine import run_analysis
    csv = ("Track URI,Track Name,Artist Name(s),Album Name,Album Release Date,Added At,Album Image URL\n"
           "spotify:track:one,Été,A,Album,1999,2024-01-01T00:00:00Z,https://i.scdn.co/image/abc\n"
           "spotify:track:two,Other,A,Album,2001,2024-02-01T00:00:00Z,\n"
           ",Local,未知,,1970,,\n"
           "spotify:local:x,Local,A,,2000,,\n")
    assert upload(client,"one.csv",csv).status_code==200
    assert upload(client,"two.csv",csv.replace(",1999,",",2010,")).status_code==200
    records=[event("2024-01-01T00:00:00Z",1000,"Été",spotify_track_uri="spotify:track:one"),
             event("2024-01-02T00:00:00Z",3000,"Other",spotify_track_uri="spotify:track:two")]
    assert upload(client,"history.json",json.dumps(records)).json()["plays"]==2
    full=main._analytics_source(True)
    assert "added" in full["playlists"][0]["tracks"][0]
    for kind,fields in (("search",{"uri","title","artist","album","artwork"}),("decades",{"uri","release_date"})):
        projected=main._analytics_source(entry_projection=kind)["playlists"]
        expected=[{**p,"tracks":[{k:r[k] for k in fields} for r in p["tracks"]]} for p in full["playlists"]]
        assert projected==expected
    script=main.ROOT/"analysis-cli.mjs"
    queries=[dict(kind="search",q="été",type="all"),dict(kind="search",q="a",type="artists"),
             dict(kind="search",q="album",type="albums"),dict(kind="search",q="local",type="tracks"),
             dict(kind="search",q="absent",type="playlists",entity=json.dumps(["tracks","spotify:track:one"],separators=(",",":"))),
             dict(kind="search",q="one",type="playlists"),
             dict(kind="decades",start_a="2024-01-01",end_a="2024-12-31")]
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    for tz in ("UTC","Asia/Tokyo"):
        for q in queries:
            params=dict(q,tz=tz)
            expected=run_analysis(script,params,full["playlists"],iter(full["events"]),ordered=True)
            response=client.get("/api/analysis",params=params)
            assert response.status_code==200
            assert response.json()==expected
    # Legacy read-only databases without artwork must not be migrated.
    with sqlite3.connect(main.DB) as c:
        c.execute("ALTER TABLE entries DROP COLUMN artwork")
    projected=main._analytics_source(entry_projection="search")["playlists"]
    assert all(r["artwork"] is None for p in projected for r in p["tracks"])
    with sqlite3.connect(main.DB) as c:
        assert "artwork" not in {r[1] for r in c.execute("PRAGMA table_info(entries)")}


def test_prod_coverage_scoped_periods_match_full_history(client, monkeypatch):
    import sqlite3
    from datetime import datetime, timedelta, timezone
    from app.query_scope import coverage_scoped_ranges
    start = datetime(2019,12,28,23,30,tzinfo=timezone.utc)
    events = [event((start+timedelta(hours=i*13)).isoformat(),0 if i%19==0 else i%301+1,
                    "Track "+str(i%23),spotify_track_uri=None if i%7==0 else "spotify:track:"+str(i%53),
                    master_metadata_album_album_name="Album "+str(i%13)) for i in range(800)]
    events.extend([event("2019-12-01T23:30:00Z",0),event("2025-01-01T00:30:00Z",0)])
    assert upload(client,"history.json",json.dumps(events[::-1])).json()["plays"]==len(events)
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
        narrow=dict(kind="ranking-comparison",tz="UTC",start_a="2020-02-01",end_a="2020-02-05",
                    start_b="2020-04-01",end_b="2020-04-05")
        ranges=coverage_scoped_ranges(c,narrow)
        assert len(ranges)==4
        assert all(a<=b for a,b in ranges)
        assert all(ranges[i][1]<ranges[i+1][0] for i in range(len(ranges)-1))
        assert coverage_scoped_ranges(c,dict(narrow,start_a="2010-01-01",end_a="2030-01-01")) is None
    monkeypatch.setattr(main,"MODE","prod")
    for tz in ("UTC","Asia/Tokyo","Europe/Paris","America/St_Johns","Pacific/Apia","Pacific/Kiritimati"):
        for dates in [
            ("2020-02-01","2020-02-05","2020-04-01","2020-04-05"),
            ("2020-03-28","2020-04-05","2020-03-29","2020-04-01"),
            ("2030-01-01","2030-01-02","2031-01-01","2031-01-02"),
            ("2019-12-01","2019-12-02","2024-12-31","2025-01-02"),
        ]:
            start_a,end_a,start_b,end_b=dates
            for kind,type_ in (("recap",""),("ranking-comparison","artists"),("ranking-comparison","tracks"),("ranking-comparison","albums")):
                params=dict(kind=kind,type=type_,tz=tz,start_a=start_a,end_a=end_a,start_b=start_b,end_b=end_b,
                            limit=5 if kind=="recap" else 10,metric="ms",id="",mode="",q="",entity="")
                actual=main._calculate_analysis(params)
                with monkeypatch.context() as patch:
                    patch.setattr(main,"coverage_scoped_queries",lambda c,p,clause,args:[(clause,args)])
                    expected=main._calculate_analysis(params)
                assert actual==expected
    assert client.get("/api/analysis",params=dict(kind="recap",start_a="2024-02-30",end_a="2024-03-01")).status_code==400


def test_coverage_scoped_empty_history_and_boundary_days(client, monkeypatch):
    import sqlite3
    from app.query_scope import coverage_scoped_ranges
    with main.connect() as c:
        p=dict(kind="recap",tz="UTC",start_a="2024-01-01",end_a="2024-01-01")
        assert coverage_scoped_ranges(c,p)==[]
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    r=client.get("/api/analysis",params=p)
    assert r.status_code==200
    assert r.json()["coverage_start"] is None and r.json()["coverage_end"] is None


def test_audited_history_layouts_and_positive_filters_match_previous_engine(client, monkeypatch):
    import sqlite3
    from datetime import datetime, timedelta, timezone
    from app.engine import run_analysis
    from fastapi import HTTPException
    start=datetime(2023,12,28,23,30,tzinfo=timezone.utc)
    rows=[]
    for i in range(420):
        rows.append(dict(ts=(start+timedelta(hours=i*7)).isoformat(),ms_played=0 if i%4==0 else i%211+1,
                         master_metadata_track_name="曲名 "+str(i%37),master_metadata_album_artist_name=None if i%9==0 else "Artist "+str(i%13),
                         master_metadata_album_album_name=None if i%11==0 else "Album "+str(i%19),
                         spotify_track_uri=None if i%7==0 else "spotify:episode:"+str(i%3) if i%17==0 else "spotify:track:"+str(i%41),
                         shuffle=None if i%5==0 else bool(i%2),platform="android" if i%2 else "windows"))
    # Keep a zero-only month: it matters to quality, profile and coverage.
    rows.append(event("2025-01-01T00:00:00Z",0))
    assert upload(client,"history.json",json.dumps(rows[::-1])).json()["plays"]==len(rows)
    assert upload(client,"list.csv","Track URI,Track Name,Artist Name(s),Album Release Date\nspotify:track:1,曲名 1,Artist 1,2000\n").status_code==200
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    variants=[
        (dict(kind="decades"),"date-uri"),
        (dict(kind="ranking-history",type="artists"),"date-artist"),
        (dict(kind="ranking-comparison",type="artists"),"date-artist"),
        (dict(kind="multi-artists",selected='["Artist 1"]'),"date-artist"),
        (dict(kind="concentration",mode="artists"),"artist-music"),
        (dict(kind="concentration",mode="tracks"),"core"),
        (dict(kind="concentration",mode="tracks",metric="plays"),"core"),
        (dict(kind="concentration"),"core"),
        (dict(kind="lifecycle",mode="artists"),"artist-music"),
        (dict(kind="archaeology",type="artists",limit=180),"artist-music"),
        (dict(kind="musical-profile",mode="dna"),"artist-music"),
        (dict(kind="musical-profile",mode="eras",type="transitions"),"artist-music"),
        (dict(kind="musical-profile",mode="eras",type="drift"),"artist-music"),
        (dict(kind="quality"),"quality"),
        (dict(kind="insights"),"insights"),
        (dict(kind="history"),"core"),
        (dict(kind="search",type="all",q="Artist"),"album"),
        (dict(kind="collection-listening",mode="matched"),"core"),
        (dict(kind="musical-chaos",mode="listening"),"core"),
        (dict(kind="classifications",mode="listening",type="genre"),"core"),
        (dict(kind="time-machine",start_a="2024-01-01"),"core"),
        (dict(kind="recap",limit=5),"album"),
        (dict(kind="ranking-comparison",type="albums"),"album"),
    ]
    for tz in ("UTC","Asia/Tokyo","Europe/Paris"):
        for variant,encoding in variants:
            params=dict(type="",mode="",id="",entity="",q="",year="all",since="",until="",metric="ms",limit=10,
                        start_a="2023-12-01",end_a="2024-02-01",start_b="2024-01-01",end_b="2025-01-01",tz=tz)
            params.update(variant)
            with main.connect() as c:
                assert main._history_row_layout(c,params)[1]==encoding
            assert main._calculate_analysis(params)==main._calculate_analysis(params,narrow_history=False)
    script=main.ROOT/"analysis-cli.mjs"
    params=dict(kind="decades",start_a="2024-01-01",end_a="2024-12-31")
    for encoding in ("date-uri","date-artist","artist-music","quality","insights"):
        with pytest.raises(HTTPException) as exc:
            run_analysis(script,params,[],[("2024-01-01T00:00:00.000Z",)],ordered=True,packed=encoding)
        assert exc.value.status_code==400


def test_deferred_initial_history_indexes_preserve_import_and_rollback(client, monkeypatch):
    monkeypatch.setattr(main, "DEFER_HISTORY_INDEX_BYTES", 0)
    original = main._defer_empty_history_indexes
    deferred = []

    def track(c):
        result = original(c)
        deferred.append(result)
        return result

    monkeypatch.setattr(main, "_defer_empty_history_indexes", track)
    first = event("2024-01-01T00:00:00Z", 1, spotify_track_uri="spotify:track:a")
    second = event("2024-01-02T00:00:00Z", 2, spotify_track_uri="spotify:track:b")
    # Force streaming and a flushed 2048-row batch before the malformed tail.
    monkeypatch.setattr(main, "NATIVE_HISTORY_CHARS", 0)
    invalid_rows = [dict(first, spotify_track_uri=f"spotify:track:bad{i}") for i in range(2050)]
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("bad.json", json.dumps(invalid_rows)[:-1] + ",")
        z.writestr("good.json", json.dumps([second, second]))
    result = upload(client, "initial.zip", archive.getvalue()).json()
    assert result["plays"] == 1 and len(result["warnings"]) == 1
    assert deferred == [tuple(main._HISTORY_SECONDARY_INDEXES.values())]
    with main.connect() as c:
        assert c.execute("SELECT uri,ms FROM plays").fetchall()[0][:] == ("spotify:track:b", 2)
        definitions = dict(c.execute("SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='plays'"))
        assert all(definitions[name] == sql for name, sql in main._HISTORY_SECONDARY_INDEXES.items())
        assert c.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert upload(client, "again.json", json.dumps([second, first])).json()["plays"] == 1
    assert deferred[-1] == ()


def test_deferred_indexes_rollback_when_no_member_accepted(client, monkeypatch):
    monkeypatch.setattr(main, "DEFER_HISTORY_INDEX_BYTES", 0)
    assert upload(client, "invalid.json", "{}").status_code == 400
    with main.connect() as c:
        assert c.execute("SELECT count(*) FROM plays").fetchone()[0] == 0
        definitions = dict(c.execute("SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='plays'"))
        assert all(definitions[name] == sql for name, sql in main._HISTORY_SECONDARY_INDEXES.items())
        c.execute("DROP INDEX plays_uri")
        c.execute("CREATE UNIQUE INDEX plays_uri ON plays(uri)")
        assert main._defer_empty_history_indexes(c) == ()
        assert c.execute("SELECT sql FROM sqlite_master WHERE name='plays_uri'").fetchone()[0].startswith("CREATE UNIQUE")


def test_import_request_bytearray_and_index_deferral_parity(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "MODE", "admin")
    rows = [event("2024-01-01T00:00:00Z", i, spotify_track_uri=f"spotify:track:{i}") for i in range(2200)]
    raw = bytearray(json.dumps(rows + rows[::19]).encode())
    outputs = []
    for enabled in (False, True):
        monkeypatch.setattr(main, "DB", tmp_path / f"{enabled}.sqlite3")
        monkeypatch.setattr(main, "DEFER_HISTORY_INDEX_BYTES", 0 if enabled else main.MAX_BYTES + 1)
        result = main.import_archive(raw, "history.json")
        assert result["plays"] == len(rows)
        assert main.import_archive(raw, "history.json")["plays"] == 0
        with main.connect() as c:
            outputs.append((result, [tuple(r) for r in c.execute("SELECT * FROM plays ORDER BY id")]))
    assert outputs[0] == outputs[1]


def test_shared_offline_dashboard_stats_exact_parity(client, monkeypatch):
    import sqlite3
    from app.dashboard_snapshot import ZONES, prepare_snapshots, load_snapshot, snapshot_path
    # Include zero-only local years, DST transitions, missing identities,
    # equal ranking ties, non-BMP metadata, and out-of-order import.
    times = ("1960-12-31T23:30:00Z", "2023-12-31T23:30:00Z",
             "2024-03-31T00:59:59.999999Z", "2024-03-31T01:00:00Z",
             "2024-10-27T00:59:59Z", "2024-10-27T01:00:00Z",
             "2024-12-31T23:59:00Z", "2035-01-01T00:30:00Z")
    rows = [dict(ts=ts, ms_played=0 if i in (0, 7) else 1200,
                 master_metadata_track_name=("🎵" if i % 2 else "曲"),
                 master_metadata_album_artist_name=None if i%3==0 else "Artist",
                 master_metadata_album_album_name=None if i%2 else "Album",
                 spotify_track_uri=None if i%3==0 else "spotify:track:shared",
                 skipped=None if i%2 else False) for i, ts in enumerate(times)]
    assert upload(client, "history.json", json.dumps(rows[::-1])).json()["plays"] == len(rows)
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main, "MODE", "prod")
    expected = {zone: main._calculate_stats("all", zone, "both", "", "") for zone in ZONES}
    assert main._calculate_dashboard_stats(ZONES) == expected
    assert main._calculate_dashboard_stats(("Asia/Tokyo",)) == {"Asia/Tokyo": expected["Asia/Tokyo"]}
    assert main._calculate_dashboard_stats(("UTC",)) == {"UTC": expected["UTC"]}
    assert main._calculate_dashboard_stats(()) == {}
    def forbidden(*args):
        raise AssertionError("independent scan should not run")
    paths = prepare_snapshots(main.DB, main.app.version, forbidden,
                              calculate_many=main._calculate_dashboard_stats)
    assert snapshot_path(main.DB, "UTC") in paths
    for zone in ZONES:
        if snapshot_path(main.DB, zone) in paths:
            assert load_snapshot(main.DB, zone, main.app.version, main._db_revision()) == expected[zone]


def test_shared_offline_dashboard_empty_archive(client, monkeypatch):
    import sqlite3
    from app.dashboard_snapshot import ZONES
    with main.connect():
        pass
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main, "MODE", "prod")
    assert main._calculate_dashboard_stats(ZONES) == {
        zone: main._calculate_stats("all", zone, "both", "", "") for zone in ZONES
    }


def test_prod_bridge_validated_clock_matches_general_clock(client, monkeypatch):
    import sqlite3
    times = ("1960-12-31T23:30:00Z", "2024-03-31T00:40:00Z",
             "2024-03-31T00:59:59.999999Z", "2024-03-31T01:00:00Z",
             "2024-03-31T01:30:00Z", "2024-10-27T00:30:00Z",
             "2024-10-27T00:59:59Z", "2024-10-27T01:00:00Z",
             "2024-10-27T01:30:00Z", "2024-12-31T23:59:00Z",
             "2035-01-01T00:30:00Z")
    rows = [event(ts, 0 if i%5==0 else 1200, "Track", spotify_track_uri="spotify:track:1")
            for i, ts in enumerate(times)]
    assert upload(client, "history.json", json.dumps(rows)).json()["plays"] == len(rows)
    # A legacy SQLite row can retain an explicit offset. The bridge must not
    # treat its wall-clock hour as UTC; public_timestamp validates the value.
    with main.connect() as c:
        c.execute("UPDATE plays SET ts=? WHERE ts LIKE '2024-10-27T01:30:%'",
                  ("2024-10-27T01:30:00+09:00",))
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main, "MODE", "prod")
    variants = (dict(kind="history"), dict(kind="insights"), dict(kind="quality"),
                dict(kind="entity", type="artists", entity="Example Artist"),
                dict(kind="ranking-history", type="artists"),
                dict(kind="ranking-comparison", type="artists"), dict(kind="multi-artists"),
                dict(kind="recap", limit=5), dict(kind="decades"),
                dict(kind="lifecycle", mode="tracks"), dict(kind="concentration", mode="artists"),
                dict(kind="musical-profile", mode="eras", type="transitions"),
                dict(kind="time-machine", start_a="2024-03-31"),
                dict(kind="classifications", mode="listening", type="genre"))
    for tz in ("Asia/Tokyo", "Europe/Paris"):
        for variant in variants:
            params = dict(type="", mode="", id="", entity="", q="", year="all", since="", until="",
                          metric="ms", limit=10, start_a="2024-01-01", end_a="2024-12-31",
                          start_b="2023-01-01", end_b="2023-12-31", tz=tz, selected='["Example Artist"]')
            params.update(variant)
            assert main._calculate_analysis(params) == main._calculate_analysis(params, normalized_clock=False)


def test_offline_analysis_snapshots_exact_keys_and_fallback(client, monkeypatch):
    import os
    import sqlite3
    from app import analysis_snapshot as snapshots
    from app.analysis_key import analysis_params, planned_analysis_key
    from app.research_paging import project_page

    rows = [event("2023-12-31T23:30:00Z", 1200, "曲", spotify_track_uri="spotify:track:a"),
            event("2024-03-31T00:59:59Z", 0, "Zero"),
            event("2024-03-31T01:00:00Z", 5000, "Other", spotify_track_uri="spotify:track:b")]
    assert upload(client, "history.json", json.dumps(rows)).json()["plays"] == len(rows)
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main, "MODE", "prod")
    revision = main._db_revision()
    version = main.app.version
    quality_key, _ = planned_analysis_key(analysis_params("quality"))
    def forbidden_runtime():
        raise AssertionError("Missing file must not start a runtime fingerprint process")
    with monkeypatch.context() as patch:
        patch.setattr(snapshots, "runtime_signature", forbidden_runtime)
        assert snapshots.load_analysis_snapshot(main.DB, version, revision, quality_key) is None
    expected = {}
    original = main._calculate_analysis
    def calculate(params):
        result = original(params)
        expected[tuple(sorted(params.items()))] = result
        return result
    paths = snapshots.prepare_analysis_snapshots(main.DB, version, calculate)
    assert len(paths) == len(snapshots.KEYS) == 21
    for key in snapshots.KEYS:
        assert snapshots.load_analysis_snapshot(main.DB, version, revision, key) == expected[key]
    calls = []
    def counted(params):
        calls.append(params)
        return original(params)
    monkeypatch.setattr(main, "_calculate_analysis", counted)
    for zone in ("UTC", "Asia/Tokyo", "Europe/Paris"):
        for kind, options in (("quality", {}), ("history", {}), ("insights", {}),
                              ("concentration", {"mode":"tracks", "metric":"ms", "offset":50}),
                              ("lifecycle", {"mode":"tracks", "type":"years"}),
                              ("musical-profile", {"mode":"eras", "type":"eras", "offset":50}),
                              ("musical-profile", {"mode":"dna", "type":"years"})):
            params = dict(kind=kind, tz=zone, **options)
            key, plan = planned_analysis_key(analysis_params(**params))
            response = client.get("/api/analysis", params=params)
            assert response.status_code == 200
            assert response.json() == (project_page(expected[key], plan) if plan else expected[key])
    assert calls == []
    # A different date scope, deep page or request family cannot use the sidecar.
    for params in (dict(kind="insights", year="2024"),
                   dict(kind="concentration", offset=180),
                   dict(kind="entity", type="artists", entity="Example Artist")):
        assert client.get("/api/analysis", params=params).status_code == 200
    assert len(calls) == 3
    path = snapshots.snapshot_path(main.DB, quality_key)
    raw = path.read_bytes()
    assert path.stat().st_mode & 0o777 == 0o600
    assert snapshots.load_analysis_snapshot(main.DB, "wrong", revision, quality_key) is None
    with monkeypatch.context() as patch:
        patch.setattr(snapshots, "runtime_signature", lambda: "wrong")
        assert snapshots.load_analysis_snapshot(main.DB, version, revision, quality_key) is None
    for damaged in (b"{", b"x"*(snapshots.MAX_BYTES+1), b"[]"):
        path.write_bytes(damaged)
        assert snapshots.load_analysis_snapshot(main.DB, version, revision, quality_key) is None
    data = json.loads(raw)
    data["result"] = {}
    path.write_text(json.dumps(data))
    assert snapshots.load_analysis_snapshot(main.DB, version, revision, quality_key) is None
    path.write_bytes(raw)
    st = main.DB.stat()
    os.utime(main.DB, ns=(st.st_atime_ns, st.st_mtime_ns+1000000))
    assert snapshots.load_analysis_snapshot(main.DB, version, main._db_revision(), quality_key) is None
    assert client.get("/api/analysis?kind=quality").status_code == 200
    assert len(calls) == 4


def test_offline_analysis_snapshot_rejects_database_mutation(client, monkeypatch):
    import sqlite3
    from app.analysis_snapshot import prepare_analysis_snapshots
    with main.connect():
        pass
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main, "MODE", "prod")
    def mutate(params):
        result = main._calculate_analysis(params)
        with sqlite3.connect(main.DB) as c:
            c.execute("INSERT INTO wrapped VALUES (?,?)", (2024, 100))
        return result
    with pytest.raises(ValueError, match="Database changed"):
        prepare_analysis_snapshots(main.DB, main.app.version, mutate)
    assert not list(main.DB.parent.glob(main.DB.name+".analysis-*.json"))


def test_reused_import_metadata_preserves_all_rows_and_legacy_hashes(tmp_path, monkeypatch):
    import hashlib
    from datetime import datetime, timedelta, timezone
    monkeypatch.setattr(main, "MODE", "admin")
    platform_values = ["Windows 11 SECRET-DEVICE", "android 13", "ios", "", " ", None,
                       {"nested":["🎵", True]}, ["android"], "x"*257,
                       *["Android device "+str(i) for i in range(160)]]
    origin = datetime(2024, 1, 1, tzinfo=timezone.utc)
    rows, expected = [], {}
    for i in range(2500):
        platform = platform_values[i%len(platform_values)]
        row = event((origin+timedelta(seconds=i)).isoformat(), i%10000, '曲 🎵 "\\',
                    spotify_track_uri="spotify:track:"+str(i%113), platform=platform,
                    reason_start={"a":[i%3, False, None]}, reason_end=["trackdone", i%5])
        rows.append(row)
        values = [main.timestamp(row["ts"]), row["spotify_track_uri"], row["master_metadata_track_name"],
                  row["master_metadata_album_artist_name"], None, row["ms_played"], None, None, None,
                  platform, row["reason_start"], row["reason_end"]]
        digest = hashlib.sha256(json.dumps(values, ensure_ascii=False).encode()).hexdigest()
        expected[digest] = main.classify_platform(platform)
    raw = bytearray(json.dumps(rows+rows[::17], ensure_ascii=False).encode())
    outputs = []
    for enabled in (False, True):
        monkeypatch.setattr(main, "DB", tmp_path / f"metadata-{enabled}.sqlite3")
        with main.connect() as c:
            assert main.import_json(c, raw, reuse_metadata=enabled) == (len(rows), 0)
            assert main.import_json(c, raw, reuse_metadata=enabled) == (0, 0)
            assert dict(c.execute("SELECT id,platform FROM plays")) == expected
            outputs.append([tuple(row) for row in c.execute("SELECT * FROM plays ORDER BY id")])
        assert b"SECRET-DEVICE" not in main.DB.read_bytes()
    assert outputs[0] == outputs[1]


def test_profile_stream_bounds_and_reference(client, monkeypatch):
    from app.analysis_key import analysis_params
    from datetime import datetime, timezone, timedelta
    start = datetime(2020, 1, 1, tzinfo=timezone.utc)
    rows = [event((start + timedelta(days=i*3)).isoformat(), i%13*1000, "Track "+str(i%37), spotify_track_uri="spotify:track:"+str(i%37)) for i in range(600)]
    assert upload(client, "history.json", json.dumps(rows)).status_code == 200
    original = main.run_analysis
    calls = []
    def capture(*args, **kwargs):
        calls.append(kwargs.get("profile_stream_safe", False))
        return original(*args, **kwargs)
    monkeypatch.setattr(main, "run_analysis", capture)
    for zone in ("UTC", "Asia/Tokyo", "Europe/Paris"):
        for mode, types in (("eras", ("eras", "transitions", "drift")), ("dna", ("years", "persistent", "movement"))):
            for type_ in types:
                params = analysis_params("musical-profile", mode=mode, type=type_, tz=zone)
                assert main._calculate_analysis(params) == main._calculate_analysis(params, stream_profiles=False)
                assert calls[-2:] == [True, False]
    assert upload(client, "extreme.json", json.dumps([event("9999-12-30T00:00:00Z", 1000)])).status_code == 200
    params = analysis_params("musical-profile", mode="eras", type="transitions")
    assert main._calculate_analysis(params) == main._calculate_analysis(params, stream_profiles=False)
    assert calls[-2:] == [False, False]


def test_native_utc_quality_matches_shared_bridge(client, monkeypatch):
    from app.analysis_key import analysis_params
    from app.quality_history import quality_history_utc
    from datetime import datetime, timedelta, timezone
    import subprocess
    start = datetime(2000, 1, 1, tzinfo=timezone.utc)
    rows = []
    for i in range(140):
        rows.append(event((start + timedelta(days=62*i)).isoformat(), i%3*1000, "曲 "+str(i),
                          spotify_track_uri=(None,"","spotify:track:a","spotify:local:x","spotify:episode:x","Spotify:track:x")[i%6],
                          master_metadata_album_album_name="" if i%5==0 else "Album",
                          shuffle=None if i%4==0 else bool(i%2), platform=None if i%7==0 else "Android"))
    assert upload(client, "history.json", json.dumps(rows)).status_code == 200
    assert upload(client, "collection.csv", b"Track URI,Track Name,Artist Name(s),Album Name\nspotify:track:a,Song,Artist,Album\n").status_code == 200
    params = analysis_params("quality")
    assert main._calculate_analysis(params) == main._calculate_analysis(params, quality_native=False)
    assert main._calculate_analysis(params, narrow_history=False) == main._calculate_analysis(params)
    # Legacy offsets retain the shared UTC slicing semantics and zero-only months.
    with main.connect() as c:
        c.execute("INSERT INTO plays(id,ts,uri,title,artist,album,ms,shuffle,platform) VALUES(?,?,?,?,?,?,?,?,?)",
                  ("legacy-test","2025-12-31T23:59:59-05:00",None,"Legacy",None,"",0,0,None))
    assert main._calculate_analysis(params) == main._calculate_analysis(params, quality_native=False)
    assert main._calculate_analysis(analysis_params("quality", tz="Asia/Tokyo")) == main._calculate_analysis(analysis_params("quality", tz="Asia/Tokyo"), quality_native=False)
    assert quality_history_utc([("2024-01-01T00:00:00Z", None, None, None, 1.5, None, None)], main.public_timestamp) is None
    with pytest.raises(subprocess.TimeoutExpired):
        quality_history_utc([], main.public_timestamp, timeout=0)


def test_sealed_ranking_bounds_and_fallback(client, monkeypatch):
    from app.analysis_key import analysis_params
    from datetime import datetime, timedelta, timezone
    start = datetime(1970, 1, 1, tzinfo=timezone.utc)
    rows = [event((start + timedelta(days=i*10)).isoformat(), i%13*1000, "Track "+str(i%37), spotify_track_uri="spotify:track:"+str(i%37)) for i in range(600)]
    assert upload(client, "history.json", json.dumps(rows)).status_code == 200
    original = main.run_analysis
    calls = []
    def capture(*args, **kwargs):
        calls.append(kwargs.get("ranking_stream_safe", False))
        return original(*args, **kwargs)
    monkeypatch.setattr(main, "run_analysis", capture)
    for zone in ("UTC", "Asia/Tokyo", "Europe/Paris"):
        for options in (dict(type="tracks"), dict(type="artists"), dict(type="albums"), dict(type="tracks",scope="all"), dict(type="tracks",q="Track")):
            params = analysis_params("ranking-history", tz=zone, **options)
            assert main._calculate_analysis(params) == main._calculate_analysis(params, seal_rankings=False)
            assert calls[-2:] == [options.get("scope","top")=="top" and not options.get("q"), False]
        params = analysis_params("multi-artists", tz=zone, selected='["Example Artist"]')
        assert main._calculate_analysis(params) == main._calculate_analysis(params, seal_rankings=False)
        assert calls[-2:] == [True, False]
    assert upload(client, "extreme.json", json.dumps([event("1969-12-30T00:00:00Z", 1000)])).status_code == 200
    params = analysis_params("ranking-history", type="tracks")
    assert main._calculate_analysis(params) == main._calculate_analysis(params, seal_rankings=False)
    assert calls[-2:] == [False, False]


def test_cached_full_dashboard_reuses_only_zone_independent_fields(client, monkeypatch):
    import os
    import sqlite3
    from app.dashboard_snapshot import ZONES
    rows = [event(ts, 0 if i % 4 == 0 else 1000+i, "Track "+str(i%3),
                  spotify_track_uri="spotify:track:"+str(i%3))
            for i, ts in enumerate(("1960-12-31T23:30:00Z","2023-12-31T23:30:00Z",
                                   "2024-03-31T00:59:59Z","2024-03-31T01:00:00Z",
                                   "2024-10-27T00:59:59Z","2024-10-27T01:00:00Z",
                                   "2024-12-31T23:30:00Z","2035-01-01T00:30:00Z"))]
    assert upload(client,"history.json",json.dumps(rows)).status_code==200
    with main.connect() as c:
        c.execute("INSERT INTO plays(id,ts,title,ms) VALUES(?,?,?,?)",
                  ("legacy-zone","2024-12-31T23:59:00-05:00","Legacy",0))
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    original = main._calculate_stats
    expected = {zone:original("all",zone,"both","","") for zone in ZONES}
    revision = main._db_revision()
    for source in ZONES:
        for target in ZONES:
            assert main._calculate_dashboard_zone_from_cached(revision,target,expected[source]) == expected[target]
    calls = []
    def counted(*args,**kwargs):
        calls.append(args)
        return original(*args,**kwargs)
    monkeypatch.setattr(main,"_calculate_stats",counted)
    for zone in ("Asia/Tokyo","UTC","Europe/Paris"):
        for metric in ("ms","plays"):
            response=client.get("/api/stats",params=dict(tz=zone,metric=metric))
            assert response.status_code==200
            assert response.json()=={**expected[zone]["common"],**expected[zone][metric]}
    assert len(calls)==1
    assert client.get("/api/stats",params=dict(tz="UTC",year="2024")).status_code==200
    assert len(calls)==2
    st=main.DB.stat()
    os.utime(main.DB,ns=(st.st_atime_ns,st.st_mtime_ns+1000000))
    assert main._calculate_dashboard_zone_from_cached(revision,"UTC",expected["UTC"]) is None
    assert client.get("/api/stats",params=dict(tz="UTC")).status_code==200
    assert len(calls)==3


def test_audited_collection_projections_preserve_exact_reducers(client, monkeypatch):
    import sqlite3
    from app.collection_scope import ENTRY_PROJECTIONS, entry_projection_for
    from app.analysis_key import analysis_params
    csv = ("Track URI,Track Name,Artist Name(s),Album Name,Duration (ms),Added At,Album Release Date,ISRC,Album Image URL\n"
           "spotify:track:a,曲 🎵,Artist A,Album,180000,2024-01-01T00:00:00Z,2001,USABC1234567,https://i.scdn.co/image/abc\n"
           "spotify:track:b,曲 🎵 (Live),Artist A,Album,200000,2024-02-01T00:00:00Z,1999,USABC1234567,\n"
           "spotify:local:x,曲 🎵,Artist A,,0,,1970,,\n"
           ",Unknown,,,,,2024-02-30,,\n"
           "spotify:episode:x,Episode,Host,,,,,,\n")
    assert upload(client,"one.csv",csv).status_code==200
    assert upload(client,"two.csv",csv.replace(",2001,",",2010,")).status_code==200
    rows = [event("2024-01-01T00:00:00Z",1000,"曲 🎵",spotify_track_uri="spotify:track:a"),
            event("2024-01-02T00:00:00Z",3000,"曲 🎵 (Live)",spotify_track_uri="spotify:track:b"),
            event("2024-01-03T00:00:00Z",0,"Unknown")]
    assert upload(client,"history.json",json.dumps(rows)).status_code==200
    full = main._analytics_source()["playlists"]
    for projection, fields in ENTRY_PROJECTIONS.items():
        projected = main._analytics_source(entry_projection=projection)["playlists"]
        assert projected == [{**p,"tracks":[{k:r[k] for k in fields} for r in p["tracks"]]} for p in full]
    assert entry_projection_for(dict(kind="library")) == "library"
    assert entry_projection_for(dict(kind="classifications",mode="listening")) is None
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    options = [("library",{}),("library",dict(id="1")),("library",dict(id="01")),
               ("compare",dict(a="1",b="2")),("compare",dict(a="1",b="2",mode="only_b")),
               ("similar",dict(id="1")),("history",dict(id="1")),("history",dict(id="01")),
               ("quality",{}),("collection-listening",dict(mode="matched",id="1")),
               ("collection-listening",dict(mode="unobserved")),
               ("collection-listening",dict(mode="outside")),("genealogy",dict(id="1")),
               ("track-candidates",dict(mode="all")),("track-candidates",dict(mode="local",id="1")),
               ("musical-chaos",dict(mode="playlist",id="1")),("musical-chaos",dict(mode="listening")),
               ("classifications",dict(mode="playlist",id="1",type="genre")),
               ("playlist-diversity",dict(mode="effective")),("playlist-diversity",dict(mode="duplicates",q="one")),
               ("search",dict(q="曲",type="all")),("decades",dict(start_a="2024-01-01",end_a="2024-12-31"))]
    for zone in ("UTC","Asia/Tokyo"):
        for kind, kwargs in options:
            params=analysis_params(kind,tz=zone,**kwargs)
            assert main._calculate_analysis(params)==main._calculate_analysis(params,narrow_collections=False)
    with sqlite3.connect(main.DB) as c:
        c.execute("ALTER TABLE entries DROP COLUMN isrc")
        c.execute("ALTER TABLE entries DROP COLUMN album_uri")
    for projection in ("quality","track-candidates","library","compare"):
        assert all(row["isrc"] is None for p in main._analytics_source(entry_projection=projection)["playlists"] for row in p["tracks"])
    assert all(row["album_uri"] is None for p in main._analytics_source(entry_projection="library")["playlists"] for row in p["tracks"])
    with sqlite3.connect(main.DB) as c:
        assert "isrc" not in {r[1] for r in c.execute("PRAGMA table_info(entries)")}


def test_core_analysis_semantic_keys_preserve_validated_fields(client, monkeypatch):
    import sqlite3
    from app.analysis_key import analysis_params, planned_analysis_key
    from app.research_paging import project_page
    rows = [event(f"2024-01-{i%28+1:02}T00:00:00Z", i*1000, "Track "+str(i%7),
                  spotify_track_uri="spotify:track:"+str(i%7), master_metadata_album_album_name="Album")
            for i in range(1,80)]
    assert upload(client,"history.json",json.dumps(rows)).status_code==200
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    original = main._calculate_analysis
    cases = [
        ("history", {}, dict(q="ignored",metric="plays",offset=7)),
        ("insights", {}, dict(id="ignored",type="tracks",offset=7)),
        ("entity", dict(type="artists",entity="Example Artist"), dict(q="ignored",mode="other",limit=7)),
        ("search", dict(q="Track"), dict(year="2020",tz="Unused/Zone",metric="plays")),
        ("ranking-history", dict(type="tracks"), dict(year="2020",id="ignored",since="bad")),
        ("multi-artists", dict(selected='["Example Artist"]'), dict(type="albums",year="2020",id="ignored")),
        ("ranking-comparison", dict(type="artists",start_a="2024-01-01",end_a="2024-01-14",start_b="2024-01-15",end_b="2024-01-31"), dict(q="ignored",offset=70,year="2020")),
        ("recap", dict(start_a="2024-01-01",end_a="2024-01-31"), dict(q="ignored",id="ignored",offset=70)),
        ("decades", dict(start_a="2024-01-01",end_a="2024-01-31"), dict(q="ignored",metric="plays",limit=999)),
    ]
    for kind, required, ignored in cases:
        a = analysis_params(kind, **required)
        b = {**a, **ignored}
        ka, pa = planned_analysis_key(a)
        kb, pb = planned_analysis_key(b)
        assert ka == kb and pa == pb
        internal = original(dict(ka))
        public = project_page(internal, pa) if pa else internal
        assert original(a) == original(b) == public
    calls = []
    def counted(params):
        calls.append(params)
        return original(params)
    monkeypatch.setattr(main,"_calculate_analysis",counted)
    for kind, required, ignored in cases:
        n = len(calls)
        a = client.get("/api/analysis", params=dict(kind=kind, **required))
        b = client.get("/api/analysis", params=dict(kind=kind, **required, **ignored))
        assert a.status_code == b.status_code == 200
        assert a.json() == b.json()
        assert len(calls) == n+1
    for kind, required, field, value in (
        ("history", {}, "year", "2023"), ("insights", {}, "since", "2024-01-15"),
        ("entity", dict(type="artists",entity="Example Artist"), "entity", "Missing"),
        ("search", dict(q="Track"), "q", "Absent"),
        ("ranking-history", dict(type="tracks"), "metric", "plays"),
        ("multi-artists", dict(selected='["Example Artist"]'), "selected", '[]'),
        ("recap", dict(start_a="2024-01-01",end_a="2024-01-31"), "limit", 10),
        ("decades", dict(start_a="2024-01-01",end_a="2024-01-31"), "end_a", "2024-01-15"),
    ):
        a=analysis_params(kind,**required)
        assert planned_analysis_key(a)[0] != planned_analysis_key({**a,field:value})[0]
    assert client.get("/api/analysis",params=dict(kind="history",tz="")).status_code==400
    assert client.get("/api/analysis",params=dict(kind="ranking-history",type="tracks",tz="")).status_code==400


def test_musical_profile_dev_prod_parity_for_unordered_history(client, monkeypatch):
    import subprocess
    from datetime import datetime, timezone, timedelta
    from pathlib import Path
    from urllib.parse import urlencode
    import sqlite3
    rows = []
    for i in range(120):
        ts = datetime(2024, 1+i//60, 1+(i%60)//20, tzinfo=timezone.utc)+timedelta(minutes=i%20)
        rows.append(dict(ts=ts.isoformat(), spotify_track_uri=f"spotify:track:{i%6}",
                         master_metadata_track_name=("Old " if i<30 else "New ")+str(i%6),
                         master_metadata_album_artist_name=f"Artist {i%5}", ms_played=1001+i*37))
    raw=json.dumps(rows[::-1])
    paths=["analysis?"+urlencode(dict(kind="musical-profile", mode=mode, type=type_, tz=zone))
           for zone in ("UTC","Asia/Tokyo","Europe/Paris")
           for mode,type_ in (("eras","eras"),("eras","transitions"),("eras","drift"),("dna","years"),("dna","persistent"),("dna","movement"))]
    fixture=dict(files=[dict(name="history.json",text=raw)],wrapped={},paths=paths)
    dev=json.loads(subprocess.run(["node",str(Path(__file__).with_name("dev-parity.mjs"))],
                                  input=json.dumps(fixture),capture_output=True,text=True,check=True,timeout=60).stdout)
    assert upload(client,"history.json",raw).json()["plays"]==len(rows)
    with sqlite3.connect(main.DB) as conn:
        conn.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    for path,expected in zip(paths,dev["results"]):
        response=client.get("/api/"+path)
        assert response.status_code==200
        assert response.json()==expected,path


def test_collection_cache_semantics_and_shared_slot(client, monkeypatch):
    import sqlite3
    from threading import BoundedSemaphore
    for name, tracks in [("A", "spotify:track:1,One,X\nspotify:track:2,Two,X\n"), ("B", "spotify:track:1,One,X\n")]:
        assert upload(client,name+".csv","Track URI,Track Name,Artist Name(s)\n"+tracks).status_code==200
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    monkeypatch.setattr(main,"ANALYSIS_SLOTS",BoundedSemaphore(1))
    original=main._calculate_analysis
    calls=[]
    def counted(params):
        calls.append(params)
        return original(params)
    monkeypatch.setattr(main,"_calculate_analysis",counted)
    cases=[dict(kind="library",id="1"),dict(kind="similar",id="1"),dict(kind="compare",a="1",b="2")]
    variants=[dict(tz="Asia/Tokyo",year="2025",q="ignored"),dict(tz="Europe/Paris",mode="ignored",offset=99),dict(tz="Asia/Tokyo",mode="fallback",offset=-1)]
    def get(params):
        return client.get("/api/analysis",params=params)
    for case, variant in zip(cases,variants):
        first=get(case);assert first.status_code==200
        assert main.ANALYSIS_SLOTS.acquire(blocking=False)
        try:
            hit=get(dict(case,**variant));assert hit.status_code==200;assert hit.json()==first.json()
            miss=get(dict(case,id="2")) if case["kind"]!="compare" else get(dict(case,mode="only_a"))
            assert miss.status_code==503 and miss.headers["retry-after"]=="1"
        finally:
            main.ANALYSIS_SLOTS.release()
    assert len(calls)==6 # three actual computations and three rejected cold misses
    assert get(dict(cases[-1],mode="only_a")).status_code==200
    assert get(dict(cases[-1],q="Two")).json()["results"]==0


def test_collection_research_reuses_pages_and_ignores_unrelated_filters(client, monkeypatch):
    import sqlite3
    from app.analysis_key import analysis_params
    rows = [(f"spotify:track:{i}", f"Track {i//2}", "Artist") for i in range(520)]
    raw = "Track URI,Track Name,Artist Name(s)\n" + "\n".join(",".join(row) for row in rows)
    for name in ("A.csv", "B.csv"):
        assert upload(client,name,raw).status_code == 200
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main,"MODE","prod")
    original=main._calculate_analysis
    calls=[]
    def counted(params):
        calls.append((params["kind"],params["offset"],params.get("_page_size")))
        return original(params)
    monkeypatch.setattr(main,"_calculate_analysis",counted)
    for kind, mode in (("genealogy","shared"),("track-candidates","all"),("collection-listening","unobserved")):
        case=dict(kind=kind,id="1")
        n=len(calls)
        for offset in (0,50,150,175,200,-1):
            query=dict(case,offset=offset,tz="Asia/Tokyo",year="2025",metric="plays")
            if offset!=0: query["mode"]=mode
            response=client.get("/api/analysis",params=query)
            assert response.status_code==200
            assert response.json()==original(analysis_params(**query))
        assert calls[n:]==[(kind,0,200),(kind,175,50),(kind,200,200)]
        assert client.get("/api/analysis",params=dict(case,mode=mode,q="missing")).json()["total"]==0
        assert len(calls)==n+4
