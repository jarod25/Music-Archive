import base64
import hashlib
import json
import os
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient

from app import main
from app.owner_auth import load_owner_auth

ORIGIN = "https://admin.example.test"
TOKEN = "A" * 43  # Synthetic test only; production credentials must be generated.


@pytest.fixture
def owner(tmp_path, monkeypatch):
    digest = tmp_path / "digest"
    digest.write_text(hashlib.sha256(TOKEN.encode()).hexdigest())
    monkeypatch.setattr(main, "OWNER_AUTH", load_owner_auth(ORIGIN, digest))
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "archive.sqlite3")
    with TestClient(main.app, base_url=ORIGIN) as client:
        yield client


def test_admin_auth_every_route_before_db_access(owner):
    for path in ("/", "/assets/app.js", "/api/stats", "/api/analytics-source", "/docs", "/openapi.json"):
        response = owner.get(path)
        assert response.status_code == 401
        assert response.headers["www-authenticate"].startswith("Basic ")
        assert response.headers["cache-control"] == "no-store"
    assert owner.post("/api/import?filename=history.json", content=b"[]").status_code == 401
    assert not main.DB.exists()
    for auth in ("Basic !", "Bearer " + TOKEN, "Basic " + base64.b64encode(b"owner:wrong").decode()):
        assert owner.get("/", headers={"Authorization": auth}).status_code == 401
    assert owner.get("/", auth=("other", TOKEN)).status_code == 401
    assert owner.get("/", auth=("owner", TOKEN), headers={"Host": "public.example.test"}).status_code == 404


def test_owner_write_requires_exact_origin_and_public_remains_read_only(owner, monkeypatch):
    auth = ("owner", TOKEN)
    page = owner.get("/", auth=auth)
    assert page.status_code == 200 and 'data-mode="admin"' in page.text
    assert page.headers["x-robots-tag"] == "noindex, nofollow"
    data = json.dumps([{"ts": "2024-01-01T00:00:00Z", "ms_played": 1000,
                        "master_metadata_track_name": "Synthetic", "spotify_track_uri": "spotify:track:test"}])
    url = "/api/import?filename=history.json"
    for headers in ({}, {"Origin": "https://other.example.test"}, {"Origin": ORIGIN, "Sec-Fetch-Site": "cross-site"}):
        assert owner.post(url, auth=auth, headers=headers, content=data).status_code == 403
    assert not main.DB.exists()
    response = owner.post(url, auth=auth, headers={"Origin": ORIGIN}, content=data)
    assert response.status_code == 200 and response.json()["plays"] == 1
    assert owner.get("/api/stats", auth=auth).json()["events"] == 1
    monkeypatch.setattr(main, "OWNER_AUTH", None)
    monkeypatch.setattr(main, "MODE", "prod")
    assert owner.get("/").status_code == 200
    assert 'data-mode="prod"' in owner.get("/").text
    assert owner.post(url, auth=auth, headers={"Origin": ORIGIN}, content=data).status_code == 405
    assert owner.get("/api/analytics-source", auth=auth).status_code == 404


def test_admin_startup_fails_closed(tmp_path):
    env = dict(os.environ, MUSIC_ARCHIVE_MODE="admin", MUSIC_ARCHIVE_ADMIN_ORIGIN=ORIGIN,
               MUSIC_ARCHIVE_ADMIN_HASH_FILE=str(tmp_path / "missing"))
    result = subprocess.run([sys.executable, "-c", "import app.main"], env=env, capture_output=True, timeout=20)
    assert result.returncode != 0 and b"Invalid owner authentication configuration" in result.stderr
    with pytest.raises(RuntimeError):
        load_owner_auth("http://admin.example.test", tmp_path / "missing")


def test_generated_credential_and_configured_startup(tmp_path):
    path = tmp_path / "owner.hash"
    cmd = [sys.executable, "-m", "app.owner_auth", str(path)]
    result = subprocess.run(cmd, capture_output=True, text=True, check=True, timeout=20)
    token = result.stdout.splitlines()[-1].split(": ", 1)[1]
    config = load_owner_auth(ORIGIN, path)
    encoded = base64.b64encode(("owner:" + token).encode()).decode()
    assert config.accepts("Basic " + encoded)
    assert not config.accepts("Basic " + base64.b64encode(b"owner:incorrect").decode())
    assert path.stat().st_mode & 0o077 == 0
    original = path.read_bytes()
    assert subprocess.run(cmd, capture_output=True, timeout=20).returncode != 0
    assert path.read_bytes() == original
    env = dict(os.environ, MUSIC_ARCHIVE_MODE="admin", MUSIC_ARCHIVE_ADMIN_ORIGIN=ORIGIN,
               MUSIC_ARCHIVE_ADMIN_HASH_FILE=str(path))
    assert subprocess.run([sys.executable, "-c", "from app.main import OWNER_AUTH; assert OWNER_AUTH is not None"], env=env, capture_output=True, timeout=20).returncode == 0
    for invalid in ("http://admin.example.test", ORIGIN+"/", ORIGIN+"?x=1", "https://user@admin.example.test"):
        with pytest.raises(RuntimeError):
            load_owner_auth(invalid, path)
