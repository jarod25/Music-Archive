import hashlib
import json
import os
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient

from app import main
from app.owner_auth import load_owner_auth
from app.owner_sessions import OwnerSessions, IDLE_SECONDS, MAX_SECONDS, MAX_SESSIONS, cookie_name

ORIGIN = "https://admin.example.test"
TOKEN = "A" * 43  # Synthetic test only; production credentials must be generated.
COOKIE = "__Host-music-owner"
DIGEST = hashlib.sha256(TOKEN.encode()).digest()


@pytest.fixture
def owner(tmp_path, monkeypatch):
    digest = tmp_path / "digest"
    digest.write_text(DIGEST.hex())
    monkeypatch.setattr(main, "OWNER_AUTH", load_owner_auth(ORIGIN, digest))
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "archive.sqlite3")
    with TestClient(main.app, base_url=ORIGIN, follow_redirects=False) as client:
        yield client


def login(client, password=TOKEN, username="owner", origin=ORIGIN):
    return client.post("/login", data=dict(username=username, password=password), headers={"Origin": origin})


def test_admin_auth_every_route_before_db_access(owner):
    assert owner.get("/").status_code == 303
    assert owner.get("/").headers["location"] == "/login"
    form = owner.get("/login", headers={"Accept-Language": "fr-FR"})
    assert form.status_code == 200 and "Se connecter" in form.text
    assert 'autocomplete="current-password"' in form.text
    assert form.headers["cache-control"] == "no-store"
    assert form.headers["referrer-policy"] == "same-origin"
    for path in ("/assets/app.js", "/api/stats", "/api/analytics-source", "/docs", "/openapi.json", "/api/session"):
        response = owner.get(path)
        assert response.status_code == 401
        assert "www-authenticate" not in response.headers
        assert response.headers["cache-control"] == "no-store"
    assert owner.post("/api/import?filename=history.json", headers={"Origin": ORIGIN}, content=b"[]").status_code == 401
    assert not main.DB.exists()
    assert owner.get("/api/stats", auth=("owner", TOKEN)).status_code == 401
    assert owner.get("/login", headers={"Host": "public.example.test"}).status_code == 404
    assert login(owner, origin="https://other.example.test").status_code == 403
    assert login(owner, origin="null").status_code == 403
    # HTTPX rejects oversized URLs before sending them. Exercise the actual
    # middleware directly with an ASGI scope, without weakening the limit.
    import asyncio
    from starlette.requests import Request
    async def unexpected_next(request):
        pytest.fail("Oversized query reached the application")
    for path in ("/login", "/api/stats"):
        request = Request({"type": "http", "method": "GET", "path": path,
                           "query_string": b"q" * 65537, "headers": [],
                           "scheme": "https", "server": ("admin.example.test", 443)})
        rejected = asyncio.run(main.reject_cross_site(request, unexpected_next))
        assert rejected.status_code == 414
        assert rejected.headers["cache-control"] == "no-store"
    assert login(owner, password="wrong").status_code == 401
    assert login(owner, username="other").status_code == 401
    assert owner.post("/login", headers={"Origin": ORIGIN, "Content-Type": "application/x-www-form-urlencoded"}, content=b"x" * 2049).status_code == 413
    assert not main.DB.exists()


def test_owner_write_requires_exact_origin_and_public_remains_read_only(owner, monkeypatch):
    response = login(owner)
    assert response.status_code == 303 and response.headers["location"] == "/"
    cookie = response.headers["set-cookie"]
    assert all(value in cookie for value in (COOKIE+"=", "HttpOnly", "Secure", "SameSite=strict", "Path=/", "Max-Age=28800"))
    assert "Domain=" not in cookie and TOKEN not in cookie
    page = owner.get("/")
    assert page.status_code == 200 and 'data-mode="admin"' in page.text
    assert 'action="/logout"' in page.text
    assert page.headers["x-robots-tag"] == "noindex, nofollow"
    assert page.headers["referrer-policy"] == "same-origin"
    assert '<meta name="referrer" content="same-origin">' in page.text
    assert '<meta name="referrer" content="no-referrer">' not in page.text
    assert owner.get("/api/session").status_code == 204
    data = json.dumps([{"ts": "2024-01-01T00:00:00Z", "ms_played": 1000,
                        "master_metadata_track_name": "Synthetic", "spotify_track_uri": "spotify:track:test"}])
    url = "/api/import?filename=history.json"
    for headers in ({}, {"Origin": "https://other.example.test"}, {"Origin": ORIGIN, "Sec-Fetch-Site": "cross-site"}):
        assert owner.post(url, headers=headers, content=data).status_code == 403
    assert not main.DB.exists()
    response = owner.post(url, headers={"Origin": ORIGIN}, content=data)
    assert response.status_code == 200 and response.json()["plays"] == 1
    assert owner.get("/api/stats").json()["events"] == 1
    monkeypatch.setattr(main, "OWNER_AUTH", None)
    monkeypatch.setattr(main, "MODE", "prod")
    page = owner.get("/")
    assert page.status_code == 200 and 'data-mode="prod"' in page.text and 'action="/logout"' not in page.text
    assert page.headers["referrer-policy"] == "no-referrer"
    assert '<meta name="referrer" content="no-referrer">' in page.text
    assert owner.post(url, headers={"Origin": ORIGIN}, content=data).status_code == 405
    assert owner.get("/api/analytics-source").status_code == 404
    assert owner.get("/login").status_code == 404
    assert owner.post("/logout", headers={"Origin": ORIGIN}).status_code == 405


def test_logout_rotation_and_idle_expiry(owner, monkeypatch):
    now = [100.0]
    sessions = main.OWNER_AUTH.sessions
    monkeypatch.setattr(sessions, "clock", lambda: now[0])
    assert login(owner).status_code == 303
    old = owner.cookies[COOKIE]
    assert login(owner).status_code == 303
    current = owner.cookies[COOKIE]
    assert old != current and not sessions.valid(old, touch=False)
    assert owner.get("/logout").status_code == 405
    assert owner.post("/logout", headers={"Origin": "https://other.example.test"}).status_code == 403
    assert owner.post("/logout", headers={"Origin": "null"}).status_code == 403
    assert sessions.valid(current, touch=False)
    response = owner.post("/logout", headers={"Origin": ORIGIN})
    assert response.status_code == 303 and "Max-Age=0" in response.headers["set-cookie"]
    assert not sessions.valid(current, touch=False)
    assert owner.get("/api/stats", headers={"Cookie": f"{COOKIE}={current}"}).status_code == 401
    assert login(owner).status_code == 303
    now[0] += IDLE_SECONDS - 1
    assert owner.get("/api/session").status_code == 204
    assert owner.get("/assets/app.js").status_code == 200
    now[0] += 1
    assert owner.get("/api/session").status_code == 401
    assert owner.get("/").status_code == 303
    assert not main.DB.exists()


def test_session_bounds_absolute_expiry_and_restart():
    now = [0.0]
    sessions = OwnerSessions(lambda: now[0])
    first, _ = sessions.login("owner", TOKEN, DIGEST)
    assert not OwnerSessions().valid(first)
    for seconds in range(IDLE_SECONDS - 1, MAX_SECONDS, IDLE_SECONDS - 1):
        now[0] = seconds
        assert sessions.valid(first)
    now[0] = MAX_SECONDS
    assert not sessions.valid(first)
    tokens = [sessions.login("owner", TOKEN, DIGEST)[0] for _ in range(MAX_SESSIONS + 1)]
    assert not sessions.valid(tokens[0])
    assert all(sessions.valid(token) for token in tokens[1:])
    assert all(isinstance(key, bytes) and len(key) == 32 for key in sessions._sessions)


def test_login_rate_limit(owner, monkeypatch):
    now = [0.0]
    monkeypatch.setattr(main.OWNER_AUTH.sessions, "clock", lambda: now[0])
    for _ in range(5):
        assert login(owner, password="wrong").status_code == 401
    blocked = login(owner)
    assert blocked.status_code == 429 and blocked.headers["retry-after"] == "60"
    now[0] += 60
    assert login(owner).status_code == 303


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
    session, _ = config.sessions.login("owner", token, config.digest)
    assert config.sessions.valid(session)
    assert config.sessions.login("owner", "incorrect", config.digest)[0] is None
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
    local = load_owner_auth("http://127.0.0.1:8001", path)
    assert cookie_name(local) == "music-owner-local"


def test_revoke_other_sessions_rotates_current_without_extending(owner, monkeypatch):
    now = [0.0]
    sessions = main.OWNER_AUTH.sessions
    monkeypatch.setattr(sessions, "clock", lambda: now[0])
    assert owner.get("/sessions").status_code == 303
    assert owner.post("/sessions/revoke-others", headers={"Origin": ORIGIN}).status_code == 401
    assert login(owner).status_code == 303
    old = owner.cookies[COOKIE]
    with TestClient(main.app, base_url=ORIGIN, follow_redirects=False) as other:
        assert login(other).status_code == 303
        second = other.cookies[COOKIE]
        assert "Active sessions: 2" in owner.get("/sessions").text
        assert owner.get("/sessions/revoke-others").status_code == 405
        for headers in ({}, {"Origin": "https://other.example.test"},
                        {"Origin": ORIGIN, "Sec-Fetch-Site": "cross-site"}):
            assert owner.post("/sessions/revoke-others", headers=headers).status_code == 403
        assert other.get("/api/session").status_code == 204
        now[0] = 120
        response = owner.post("/sessions/revoke-others", headers={"Origin": ORIGIN})
        assert response.status_code == 303 and response.headers["location"] == "/sessions"
        assert "Max-Age=28680" in response.headers["set-cookie"]
        current = owner.cookies[COOKIE]
        assert current != old
        page = owner.get("/sessions", headers={"Accept-Language": "fr-FR"})
        assert "Sessions actives : 1" in page.text
        assert "Durée maximale restante : 478 min" in page.text
        assert all(value not in page.text for value in (old, second, current, TOKEN))
        assert owner.get("/api/session").status_code == 204
        assert other.get("/api/session").status_code == 401
        assert owner.get("/api/session", headers={"Cookie": f"{COOKIE}={old}"}).status_code == 401
        assert other.post("/sessions/revoke-others", headers={"Origin": ORIGIN}).status_code == 401
        assert not main.DB.exists()
    monkeypatch.setattr(main, "OWNER_AUTH", None)
    monkeypatch.setattr(main, "MODE", "prod")
    assert owner.get("/sessions").status_code == 404
    assert owner.post("/sessions/revoke-others", headers={"Origin": ORIGIN}).status_code == 405
    assert 'href="/sessions"' not in owner.get("/").text


def test_revoke_others_preserves_absolute_expiry_and_is_atomic():
    from concurrent.futures import ThreadPoolExecutor
    now = [0.0]
    sessions = OwnerSessions(lambda: now[0])
    old, _ = sessions.login("owner", TOKEN, DIGEST)
    for seconds in range(IDLE_SECONDS - 1, MAX_SECONDS, IDLE_SECONDS - 1):
        now[0] = seconds
        assert sessions.valid(old)
    now[0] = MAX_SECONDS - 1
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: sessions.revoke_others(old), range(20)))
    success = [result for result in results if result is not None]
    assert len(success) == 1
    new, remaining = success[0]
    assert remaining == 1 and sessions.valid(new)
    now[0] = MAX_SECONDS
    assert not sessions.valid(new) and sessions.revoke_others(new) is None


def test_session_summary_does_not_extend_idle_timeout(owner, monkeypatch):
    now = [0.0]
    monkeypatch.setattr(main.OWNER_AUTH.sessions, "clock", lambda: now[0])
    assert login(owner).status_code == 303
    now[0] = IDLE_SECONDS - 1
    assert owner.get("/sessions").status_code == 200
    now[0] += 1
    assert owner.get("/sessions").status_code == 303
    assert owner.post("/sessions/revoke-others", headers={"Origin": ORIGIN}).status_code == 401


def test_artist_aliases_require_owner_and_preserve_other_notes(owner):
    url = "/api/artist-aliases"
    aliases = [{"id": "spotify:artist:" + "A" * 22, "name": "リンキン・パーク"}]
    payload = {"artist_aliases": aliases}
    assert owner.post(url, json=payload, headers={"Origin": ORIGIN}).status_code == 401
    assert login(owner).status_code == 303
    assert owner.post(url, json=payload, headers={"Origin": "https://other.example.test"}).status_code == 403
    notes = {**main.empty_notes(), "eras": [{"tz": "UTC", "start": "2026-01", "end": "2026-02", "label": "Era"}]}
    main.store_research_notes(notes)
    assert owner.post(url, json=payload, headers={"Origin": ORIGIN}).status_code == 200
    assert owner.get("/api/research-notes").json() == {**notes, **payload}
    assert owner.post(url, json={"artist_aliases": aliases * 2}, headers={"Origin": ORIGIN}).status_code == 400
    assert owner.get("/api/research-notes").json() == {**notes, **payload}
    assert owner.post(url, json={"artist_aliases": []}, headers={"Origin": ORIGIN}).status_code == 200
    assert owner.get("/api/research-notes").json() == notes
