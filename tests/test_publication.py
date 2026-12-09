import hashlib
import json
import sqlite3
from contextlib import closing

import pytest
from fastapi.testclient import TestClient

from app import main, publication
from app.owner_auth import load_owner_auth

ORIGIN = "https://admin.example.test"
AUTH = ("owner", "A" * 43)


@pytest.fixture
def owner(tmp_path, monkeypatch):
    source = tmp_path / "work" / "archive.sqlite3"
    public = tmp_path / "public" / "archive.sqlite3"
    public.parent.mkdir()
    digest = tmp_path / "digest"
    digest.write_text(hashlib.sha256(AUTH[1].encode()).hexdigest())
    monkeypatch.setattr(main, "OWNER_AUTH", load_owner_auth(ORIGIN, digest))
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", source)
    monkeypatch.setattr(main, "PUBLICATION_TARGET", str(public))
    with TestClient(main.app, base_url=ORIGIN) as client:
        response = client.post("/login", data={"username": AUTH[0], "password": AUTH[1]},
                               headers={"Origin": ORIGIN}, follow_redirects=False)
        assert response.status_code == 303
        client.owner_headers = {"Cookie": "__Host-music-owner=" + client.cookies["__Host-music-owner"]}
        client.cookies.clear()
        yield client, source, public


def add(client, n):
    data = [dict(ts="2024-01-01T00:00:00Z", ms_played=1000,
                 master_metadata_track_name="Synthetic", spotify_track_uri=f"spotify:track:{n}")]
    assert client.post("/api/import?filename=history.json", headers={**client.owner_headers, "Origin": ORIGIN}, content=json.dumps(data)).status_code == 200


def publish(client):
    return client.post("/api/publication", headers={**client.owner_headers, "Origin": ORIGIN}, json={"confirm": True})


def count(path):
    with closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro", uri=True)) as conn:
        assert conn.execute("PRAGMA journal_mode").fetchone()[0] == "delete"
        return conn.execute("SELECT count(*) FROM plays").fetchone()[0]


def test_authenticated_publication_preserves_live_and_previous(owner, monkeypatch):
    client, source, public = owner
    assert client.get("/api/publication").status_code == 401
    assert client.get("/api/publication", headers=client.owner_headers).json() == {"enabled": True, "published": False, "previous_available": False}
    assert publish(client).status_code == 409
    add(client, 1)
    assert client.post("/api/publication", headers=client.owner_headers, json={"confirm": True}).status_code == 403
    assert client.post("/api/publication", headers={**client.owner_headers, "Origin": ORIGIN}, json={}).status_code == 400
    assert not public.exists()
    with closing(sqlite3.connect(source)) as working:
        working.execute("PRAGMA journal_mode=WAL")
        first = publish(client)
        assert first.status_code == 200 and first.json()["events"] == 1
        add(client, 2)
        assert count(public) == 1
        # Existing public reader remains on the complete previous generation.
        with closing(sqlite3.connect(public.as_uri()+"?mode=ro", uri=True)) as old:
            old.execute("BEGIN")
            assert old.execute("SELECT count(*) FROM plays").fetchone()[0] == 1
            second = publish(client)
            assert second.status_code == 200 and second.json()["previous_available"]
            assert old.execute("SELECT count(*) FROM plays").fetchone()[0] == 1
    assert count(public) == 2 and count(public.with_name(public.name+".previous")) == 1
    assert not list(public.parent.glob(".archive-publication-*"))
    monkeypatch.setattr(main, "OWNER_AUTH", None)
    monkeypatch.setattr(main, "MODE", "prod")
    monkeypatch.setattr(main, "DB", public)
    assert client.get("/api/stats").json()["events"] == 2
    assert client.get("/api/publication").status_code == 404
    assert publish(client).status_code == 405


def test_publication_failure_never_replaces_live(owner, monkeypatch):
    client, source, public = owner
    add(client, 1)
    assert publish(client).status_code == 200
    original = public.read_bytes()
    add(client, 2)
    replace = publication.os.replace
    def fail_activation(a, b):
        if b == public:
            raise OSError("synthetic failure")
        replace(a, b)
    monkeypatch.setattr(publication.os, "replace", fail_activation)
    assert publish(client).status_code == 409
    assert public.read_bytes() == original
    assert not list(public.parent.glob(".archive-publication-*"))
    monkeypatch.setattr(publication.os, "replace", replace)
    monkeypatch.setattr(main, "PUBLICATION_TARGET", str(source))
    assert publish(client).status_code == 409
    monkeypatch.setattr(main, "PUBLICATION_TARGET", str(public))
    sidecar = public.with_name(public.name+"-wal")
    sidecar.touch()
    assert publish(client).status_code == 409
    assert public.read_bytes() == original


def test_revision_change_returns_retry(owner, monkeypatch):
    client, source, public = owner
    add(client, 1)
    assert publish(client).status_code == 200
    monkeypatch.setattr(main, "OWNER_AUTH", None)
    monkeypatch.setattr(main, "MODE", "prod")
    monkeypatch.setattr(main, "DB", public)
    original = main._publication_revision
    values = iter([original(), ("changed",)])
    monkeypatch.setattr(main, "_publication_revision", lambda: next(values))
    response = client.get("/api/stats")
    assert response.status_code == 503 and response.headers["retry-after"] == "1"


def action(client, name, payload=None):
    return client.post("/api/publication/" + name, headers={**client.owner_headers, "Origin": ORIGIN},
                       json={"confirm": True} if payload is None else payload)


def test_restore_retains_working_and_backup_and_rejects_invalid(owner, monkeypatch):
    client, source, public = owner
    assert action(client, "restore").status_code == 409
    add(client, 1)
    assert publish(client).status_code == 200
    add(client, 2)
    assert publish(client).status_code == 200
    previous = public.with_name(public.name + ".previous")
    prior = previous.read_bytes()
    assert client.get("/api/publication", headers=client.owner_headers).json()["previous_available"]
    assert client.post("/api/publication/restore", headers={"Origin": ORIGIN}, json={"confirm": True}).status_code == 401
    assert action(client, "restore", {"confirm": 1}).status_code == 400
    assert client.post("/api/publication/restore", headers=client.owner_headers, json={"confirm": True}).status_code == 403
    with closing(sqlite3.connect(public.as_uri()+"?mode=ro", uri=True)) as old:
        old.execute("BEGIN")
        assert old.execute("SELECT count(*) FROM plays").fetchone()[0] == 2
        result = action(client, "restore")
        assert result.status_code == 200 and result.json()["events"] == 1
        assert old.execute("SELECT count(*) FROM plays").fetchone()[0] == 2
    assert previous.read_bytes() == prior and count(public) == 1
    with closing(sqlite3.connect(source)) as working:
        assert working.execute("SELECT count(*) FROM plays").fetchone()[0] == 2
    assert publish(client).status_code == 200 and count(public) == 2
    original = public.read_bytes()
    previous.write_bytes(b"invalid backup")
    assert action(client, "restore").status_code == 409
    assert public.read_bytes() == original
    monkeypatch.setattr(main, "OWNER_AUTH", None)
    monkeypatch.setattr(main, "MODE", "prod")
    monkeypatch.setattr(main, "DB", public)
    assert action(client, "restore").status_code == 405
    assert action(client, "precompute").status_code == 405


def test_precompute_reads_public_only_and_invalidates_after_publish(owner):
    from app.dashboard_snapshot import ZONES, load_snapshot
    from app.analysis_snapshot import KEYS, load_analysis_snapshot
    client, source, public = owner
    add(client, 1)
    assert publish(client).status_code == 200
    add(client, 2)
    assert client.post("/api/publication/precompute", headers={"Origin": ORIGIN}, json={"confirm": True}).status_code == 401
    assert action(client, "precompute", {"confirm": 1}).status_code == 400
    original = public.read_bytes()
    result = action(client, "precompute")
    assert result.status_code == 200, result.text
    assert result.json() == {"dashboard": 3, "analysis": 21}
    assert public.read_bytes() == original and main.DB == source and main.MODE == "admin"
    def revision():
        stat = public.stat()
        return (str(public.resolve()), stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
    for zone in ZONES:
        assert load_snapshot(public, zone, main.app.version, revision())["common"]["events"] == 1
    assert all(load_analysis_snapshot(public, main.app.version, revision(), key) is not None for key in KEYS)
    assert publish(client).status_code == 200
    assert all(load_snapshot(public, zone, main.app.version, revision()) is None for zone in ZONES)
    assert all(load_analysis_snapshot(public, main.app.version, revision(), key) is None for key in KEYS)


def test_failed_third_publication_retains_previous_generation(owner, monkeypatch):
    client, source, public = owner
    add(client, 1)
    assert publish(client).status_code == 200
    add(client, 2)
    assert publish(client).status_code == 200
    previous = public.with_name(public.name + ".previous")
    before, prior = public.read_bytes(), previous.read_bytes()
    add(client, 3)
    replace = publication.os.replace
    def fail_activation(a, b):
        if b == public:
            raise OSError("synthetic failure")
        replace(a, b)
    monkeypatch.setattr(publication.os, "replace", fail_activation)
    assert publish(client).status_code == 409
    assert public.read_bytes() == before and previous.read_bytes() == prior
    assert not list(public.parent.glob(".archive-publication-*"))
