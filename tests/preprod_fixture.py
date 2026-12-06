"""Synthetic-only owner preparation and read-only HTTP release rehearsal."""
import argparse
import hashlib
import json
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

PRIVATE = "private-preprod-fixture-marker"


def prepare(root):
    data, fixtures = root / "data", root / "fixtures"
    data.mkdir()
    fixtures.mkdir()
    db = data / "archive.sqlite3"
    csv = fixtures / "Collection.csv"
    history = fixtures / "history.json"
    albums = fixtures / "saved_albums.csv"
    labels = fixtures / "labels.json"
    details = fixtures / "details.json"
    notes = fixtures / "notes.json"
    header = "Track URI,Track Name,Artist Name(s),Duration (ms),Added At\n"
    csv.write_text(header + "spotify:track:a,Fixture A,Fixture Artist,120000,2024-01-01T00:00:00Z\n", encoding="utf-8")
    event = dict(ts="2023-12-31T16:00:00Z", ms_played=120000,
                 master_metadata_track_name="Fixture A", master_metadata_album_artist_name="Fixture Artist",
                 spotify_track_uri="spotify:track:a", platform="windows " + PRIVATE, ip_addr=PRIVATE)
    history.write_text(json.dumps([event]), encoding="utf-8")
    albums.write_text("Album URI,Album Name\nspotify:album:a,Fixture Album\n", encoding="utf-8")
    labels.write_text(json.dumps({"Collection": "Fixture collection"}), encoding="utf-8")
    details.write_text(json.dumps([{"year":2024,"artists":[{"name":"Fixture Artist"}]}]), encoding="utf-8")
    notes.write_text(json.dumps({"format":"music-archive-research-notes","version":1,
        "eras":[{"tz":"UTC","start":"2024-01","end":"2024-12","label":"Fixture era"}],
        "reviews":[],"classifications":[]}), encoding="utf-8")

    def owner(*args):
        subprocess.run([sys.executable, "-m", "app.admin", "--db", str(db), *map(str,args)], check=True)

    owner(csv, history, albums, "--wrapped", "2024=1234", "--playlist-labels", labels,
          "--wrapped-details", details, "--research-notes", notes)
    # Simulate a legacy schema missing platform, then rerun the real owner CLI
    # against the existing DB. The first event must be enriched, not duplicated.
    with closing(sqlite3.connect(db)) as c, c:
        c.execute("ALTER TABLE plays DROP COLUMN platform")
    csv.write_text(csv.read_text(encoding="utf-8") +
        "spotify:track:b,Fixture B,Fixture Artist,60000,2024-01-02T00:00:00Z\n", encoding="utf-8")
    history.write_text(json.dumps([event, dict(event, ts="2024-01-01T00:00:00Z",
        ms_played=60000, master_metadata_track_name="Fixture B", spotify_track_uri="spotify:track:b",
        platform="android")]), encoding="utf-8")
    owner(csv, history)
    with closing(sqlite3.connect(db.resolve().as_uri()+"?mode=ro", uri=True)) as c:
        assert c.execute("PRAGMA quick_check").fetchone() == ("ok",)
        assert c.execute("PRAGMA journal_mode").fetchone() == ("delete",)
        assert c.execute("SELECT count(*),sum(ms) FROM plays").fetchone() == (2,180000)
        assert set(c.execute("SELECT platform FROM plays")) == {("windows",),("android",)}
        assert c.execute("SELECT count(*) FROM playlist_snapshots").fetchone() == (2,)
    assert PRIVATE.encode() not in db.read_bytes()
    assert sorted(p.name for p in data.iterdir()) == ["archive.sqlite3"]
    db.chmod(0o644)
    data.chmod(0o755)
    root.chmod(0o755)
    (root / "database.sha256").write_text(hashlib.sha256(db.read_bytes()).hexdigest(), encoding="ascii")


def request(base, path, status=200, method="GET"):
    try:
        response = urlopen(Request(base+path, method=method), timeout=30)
    except HTTPError as exc:
        response = exc
    with response:
        body = response.read()
        assert response.status == status, (path, response.status, body[:300])
        assert PRIVATE.encode() not in body, path
        assert response.headers.get("X-Content-Type-Options") == "nosniff", path
        assert response.headers.get("X-Frame-Options") == "DENY", path
        assert response.headers.get("Server") is None, path
        if path.startswith("/api/"):
            assert response.headers.get("Cache-Control") == "no-store", path
        return body, response.headers


def probe(root, base, missing=False):
    if missing:
        request(base, "/api/stats", 503)
        return
    html, headers = request(base, "/")
    assert b'data-mode="prod"' in html
    assert "frame-ancestors 'none'" in headers["Content-Security-Policy"]
    for asset in ("app.js","style.css","favicon.svg"):
        request(base, "/assets/"+asset)
    def get(path):
        return json.loads(request(base,path)[0])
    stats = get("/api/stats")
    assert (stats["events"], stats["total_ms"], stats["library_tracks"], stats["saved_albums"]) == (2,180000,2,1)
    tokyo = get("/api/stats?year=2024&tz=Asia%2FTokyo")
    assert tokyo["events"] == 2 and tokyo["total_ms"] == 180000
    assert get("/api/stats?year=2024")["events"] == 1
    assert get("/api/stats?year=2024&tz=Asia%2FTokyo&metric=plays")["events"] == 2
    playlists = get("/api/playlists")
    assert len(playlists) == 1 and playlists[0]["display_name"] == "Fixture collection"
    pid = str(playlists[0]["id"])
    detail = get("/api/playlists/"+pid)
    assert [r["title"] for r in detail["tracks"]] == ["Fixture A","Fixture B"]
    snapshots = get("/api/playlists/"+pid+"/snapshots")
    assert len(snapshots["versions"]) == 2
    wrapped = get("/api/wrapped")
    assert wrapped == [{"year":2024,"minutes":1234}]
    wrapped_details = get("/api/wrapped-details")
    assert wrapped_details[0]["artists"][0]["name"] == "Fixture Artist"
    research = get("/api/research-notes")
    assert research["eras"][0]["label"] == "Fixture era"
    insights = get("/api/analysis?kind=insights")
    assert insights["plays"] == 2
    assert {r["platform"] for r in insights["platforms"]} == {"windows","android"}
    journal = get("/api/analysis?kind=journal")
    assert journal["total"] == 2 and journal["rows"][0]["title"] == "Fixture B"
    library = get("/api/analysis?kind=library")
    for path in ("/api/import","/api/wrapped","/api/wrapped-details","/api/research-notes","/api/playlists/"+pid+"/label","/api/restore"):
        request(base,path,405,"POST")
    for path in ("/api/analytics-source?history=true","/api/backup","/docs","/redoc","/openapi.json","/data/archive.sqlite3","/fixtures/history.json"):
        request(base,path,404)
    # Compare full public payloads before/after replacing the container.
    results = dict(stats=stats,tokyo=tokyo,playlists=playlists,detail=detail,snapshots=snapshots,
                   wrapped=wrapped,wrapped_details=wrapped_details,research=research,insights=insights,journal=journal,library=library)
    expected = root / "expected.json"
    if expected.exists():
        assert json.loads(expected.read_text(encoding="utf-8")) == results
    else:
        expected.write_text(json.dumps(results,ensure_ascii=False),encoding="utf-8")
    print("Prepared archive HTTP assertions passed")


def verify(root):
    db = root / "data/archive.sqlite3"
    assert hashlib.sha256(db.read_bytes()).hexdigest() == (root/"database.sha256").read_text(encoding="ascii")
    assert sorted(p.name for p in db.parent.iterdir()) == ["archive.sqlite3"]
    print("Database bytes and absence of journal sidecars verified")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare","probe","missing","verify"))
    parser.add_argument("root", type=Path)
    parser.add_argument("base", nargs="?")
    args = parser.parse_args()
    if args.action == "prepare":
        prepare(args.root)
    elif args.action == "verify":
        verify(args.root)
    else:
        probe(args.root,args.base,args.action == "missing")
