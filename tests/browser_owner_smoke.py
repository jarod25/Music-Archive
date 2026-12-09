"""Real browser owner workflow against loopback-only synthetic HTTP services."""
import hashlib
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

import httpx
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
TOKEN = "A" * 43  # Synthetic credential only.


@contextmanager
def server(db, mode, digest=None, public=None):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen(128)
        origin = f"http://127.0.0.1:{sock.getsockname()[1]}"
        env = dict(os.environ, MUSIC_ARCHIVE_MODE=mode, MUSIC_ARCHIVE_DB=str(db))
        if mode == "admin":
            env.update(MUSIC_ARCHIVE_ADMIN_ORIGIN=origin, MUSIC_ARCHIVE_ADMIN_HASH_FILE=str(digest),
                       MUSIC_ARCHIVE_PUBLICATION_DB=str(public))
        with subprocess.Popen([sys.executable, "-m", "uvicorn", "app.main:app", "--fd", str(sock.fileno()),
                               "--no-access-log", "--no-server-header"], cwd=ROOT, env=env,
                              pass_fds=(sock.fileno(),), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as proc:
            try:
                for _ in range(100):
                    if proc.poll() is not None:
                        raise RuntimeError("Synthetic server failed to start")
                    try:
                        if httpx.get(origin + "/", timeout=.5).status_code in (200, 303):
                            break
                    except httpx.RequestError:
                        pass
                    time.sleep(.1)
                else:
                    raise RuntimeError("Synthetic server startup timed out")
                yield origin
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


def main():
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        working, public = root / "work" / "archive.sqlite3", root / "public" / "archive.sqlite3"
        public.parent.mkdir()
        digest = root / "owner.hash"
        digest.write_text(hashlib.sha256(TOKEN.encode()).hexdigest())
        with server(working, "admin", digest, public) as admin, server(public, "prod") as prod, sync_playwright() as p:
            chrome = shutil.which("google-chrome") or shutil.which("chromium")
            browser = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"] if chrome else [])
            context = browser.new_context(locale="en-US")
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.add_init_script("window.__violations=[];document.addEventListener('securitypolicyviolation',e=>window.__violations.push(e.violatedDirective))")
            page.goto(admin)
            expect(page.get_by_role("heading", name="Private administration")).to_be_visible()
            page.get_by_label("Password").fill("wrong")
            page.get_by_role("button", name="Sign in").click()
            expect(page.get_by_role("alert")).to_contain_text("Invalid credentials")
            page.get_by_label("Password").fill(TOKEN)
            page.get_by_role("button", name="Sign in").click()
            expect(page.locator("html")).to_have_attribute("data-mode", "admin")
            expect(page.get_by_role("button", name="Sign out")).to_be_visible()
            page.goto(admin + "/#imports")
            history = json.dumps([dict(ts="2024-01-01T00:00:00Z", ms_played=1000,
                                       master_metadata_track_name="Synthetic", spotify_track_uri="spotify:track:test")]).encode()
            page.locator("#files").set_input_files({"name": "history.json", "mimeType": "application/json", "buffer": history})
            page.get_by_role("button", name="Import selected files").click()
            expect(page.locator("#status")).to_contain_text("1 new events", timeout=20000)
            page.on("dialog", lambda d: d.accept())
            page.get_by_role("button", name="Publish public archive").click()
            expect(page.locator("#publication-status")).to_contain_text("Archive published: 1 events", timeout=20000)
            assert httpx.get(prod + "/api/stats").json()["events"] == 1
            other = context.new_page()
            other.goto(prod)
            expect(other.locator("html")).to_have_attribute("data-mode", "prod")
            assert other.get_by_role("button", name="Sign out").count() == 0
            assert other.get_by_role("button", name="Publish public archive").count() == 0
            assert other.get_by_role("link", name="Import data").count() == 0
            assert httpx.get(prod + "/login").status_code == 404
            assert httpx.post(prod + "/api/publication", json={"confirm": True}).status_code == 405
            token = next(c["value"] for c in context.cookies(admin) if c["name"] == "music-owner-local")
            assert not page.evaluate("document.cookie.includes('music-owner-local')")
            assert page.evaluate("window.__violations") == []
            page.get_by_role("button", name="Sign out").click()
            expect(page.get_by_role("heading", name="Private administration")).to_be_visible()
            assert httpx.get(admin + "/api/stats", headers={"Cookie": "music-owner-local=" + token}).status_code == 401
            page.go_back()
            expect(page.get_by_role("heading", name="Private administration")).to_be_visible()
            assert not errors, errors
            browser.close()
    print("Owner browser smoke passed")


if __name__ == "__main__":
    main()
