"""Synthetic Account Data regression; never use owner exports in CI."""
import io
import json
import zipfile
import pytest
from fastapi.testclient import TestClient
from app import main

TRACK = "spotify:track:" + "A"*22
ALBUM = "spotify:album:" + "B"*22
ARTIST = "spotify:artist:" + "C"*22

def account(time, ms, title="Name"):
    return dict(endTime=time, msPlayed=ms, trackName=title, artistName="Artist")

def extended(time, ms):
    return dict(ts=time, ms_played=ms, master_metadata_track_name="Real name",
                master_metadata_album_artist_name="Artist", spotify_track_uri=TRACK, skipped=False)

def load(name, content):
    return main.import_archive(json.dumps(content).encode(),name)

@pytest.fixture
def db(tmp_path,monkeypatch):
    monkeypatch.setattr(main,"MODE","admin")
    monkeypatch.setattr(main,"DB",tmp_path/"account.sqlite")

@pytest.mark.parametrize("account_first",[True,False])
def test_order_replace_and_duplicates(db,account_first):
    a=[account("2026-01-01 00:00",200),account("2026-01-01 00:01",100),
       account("2026-01-01 00:01",100),account("2026-01-01 00:02",300)]
    e=[extended("2026-01-01T00:00:42Z",250)]
    if account_first:
        assert load("StreamingHistory_music_0.json",a)["plays"]==4
        assert load("history.json",e)["account_replaced"]==1
    else:
        load("history.json",e)
        assert load("StreamingHistory_music_0.json",a)["account_overlap"]==1
    assert load("StreamingHistory_music_0.json",a)["plays"]==0
    d=main.stats()
    assert d["total_ms"]==750 and d["positive_events"]==4
    assert main.account_summary()["supplemental_events"]==3
    with main.connect() as c:
        assert c.execute("SELECT count(*) FROM plays WHERE uri IS NULL AND skipped IS NULL AND shuffle IS NULL AND country IS NULL").fetchone()[0]==3
    r=load("history.json",[extended("2026-01-01T00:02:01Z",600)])
    assert r["account_replaced"]==3
    assert main.stats()["total_ms"]==850
    assert main.account_summary()["supplemental_events"]==0

def test_account_zip_native_projections_and_public_read_only(db,monkeypatch):
    item={"track":{"trackUri":TRACK,"trackName":"Song","artistName":"Artist","albumName":"Album"},"addedDate":"2026-01-01"}
    item2={"track":{**item["track"],"trackUri":"spotify:track:"+"D"*22,"trackName":"Other"},"addedDate":"2026-01-02"}
    history=[{"timestamp":"2026-01-02T00:00Z","author":"PRIVATE_AUTHOR","operations":[
        {"kind":"add","items":[item,item2]},{"kind":"remove","items":[item2]},
        {"kind":"update_list_attributes","changedAttributes":["name","PRIVATE_ATTRIBUTE"]}]}]
    files={
        "Playlist1.json":{"playlists":[{"name":"Homonym","items":[item],"history":history},{"name":"Homonym","items":[item2]}]},
        "YourLibrary.json":{"tracks":[{"uri":TRACK,"track":"Song","artist":"Artist","album":"Album"}],"albums":[{"uri":ALBUM,"album":"Album","artist":"Artist"}],"artists":[{"uri":ARTIST,"name":"Artist"}]},
        "Wrapped2025.json":{"yearlyMetrics":{"totalMsListened":90001},"topArtists":{"topArtistUris":[ARTIST],"numUniqueArtists":3},"topTracks":{"topTracks":[{"trackUri":TRACK,"count":2,"msPlayed":1000}]}},
        "YourSoundCapsule.json":{"stats":[{"date":"2026-01-01","streamCount":3,"secondsPlayed":100,"topTracks":[{"name":"Song","streamCount":3,"secondsPlayed":100}]}]},
        "SearchQueries.json":[{"searchTime":"2026-01-01T00:00:00.123Z[UTC]","searchQuery":"PRIVATE_QUERY"}],
        "UserAddress.json":"PRIVATE_ADDRESS",
        "StreamingHistory_podcast_0.json":[{"endTime":"2026-01-02 10:00","msPlayed":1000,"podcastName":"Not music"}]
    }
    io_zip=io.BytesIO()
    with zipfile.ZipFile(io_zip,"w") as z:
        for name,data in files.items():
            z.writestr("Spotify Account Data/"+name,json.dumps(data))
    for _ in range(2):
        result=main.import_archive(io_zip.getvalue(),"account.zip")
        assert result["warnings"]==[] and result["account_ignored"]==2
    with main.connect() as c:
        rows=c.execute("SELECT id,name,display_name FROM playlists ORDER BY id").fetchall()
        assert len(rows)==3 and rows[0]["name"]!=rows[1]["name"]
        assert rows[0]["display_name"]==rows[1]["display_name"]=="Homonym"
        assert c.execute("SELECT count(*) FROM playlist_snapshots").fetchone()[0]==3
        assert c.execute("SELECT count(*) FROM saved_albums").fetchone()[0]==1
    pid=rows[0]["id"]
    with TestClient(main.app) as client:
        d=client.get(f"/api/playlists/{pid}/operations").json()
        assert d["counts"]=={"add":2,"remove":1,"update_list_attributes":1}
        assert d["total"]==4
        assert client.get("/api/wrapped").json()==[{"year":2025,"minutes":2}]
        response=client.get("/api/account-data").json()
        assert response["wrapped"][0]["ms"]==90001 and response["capsule"][0]["top_tracks"][0]["name"]=="Song"
        assert response["search"]==[{"month":"2026-01","count":1}]
        assert response["artists"][0]["uri"]==ARTIST
        monkeypatch.setattr(main,"MODE","prod")
        assert client.get("/api/account-data").status_code==200
        assert client.get(f"/api/playlists/{pid}/operations").status_code==200
        assert client.post("/api/account-data",json={}).status_code==405
    assert not any(s in main.DB.read_bytes() for s in [b"PRIVATE_AUTHOR",b"PRIVATE_ATTRIBUTE",b"PRIVATE_ADDRESS",b"PRIVATE_QUERY"])
