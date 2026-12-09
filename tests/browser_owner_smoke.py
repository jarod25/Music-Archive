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
            for width in (320, 390):
                page.set_viewport_size({"width": width, "height": 844})
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Owner login overflow"
            page.get_by_label("Password").focus()
            expect(page.get_by_label("Password")).to_be_focused()
            page.keyboard.press("Tab")
            expect(page.get_by_role("button", name="Sign in")).to_be_focused()
            page.get_by_label("Password").fill("wrong")
            with page.expect_response(lambda r: r.url == admin + "/login" and r.request.method == "POST") as denied:
                page.get_by_role("button", name="Sign in").click()
            assert denied.value.status == 401, f"Invalid login returned {denied.value.status}"
            assert denied.value.request.header_value("origin") == admin
            expect(page.get_by_role("alert")).to_contain_text("Invalid credentials")
            page.get_by_label("Password").fill(TOKEN)
            with page.expect_response(lambda r: r.url == admin + "/login" and r.request.method == "POST") as accepted:
                page.get_by_role("button", name="Sign in").click()
            assert accepted.value.status == 303, f"Valid login returned {accepted.value.status}"
            assert accepted.value.request.header_value("origin") == admin
            expect(page.locator("html")).to_have_attribute("data-mode", "admin")
            expect(page.get_by_role("button", name="Sign out")).to_be_visible()
            # An unavailable status endpoint must fail closed and allow an explicit retry.
            def unavailable(route):
                route.fulfill(status=503, json={"detail": "Synthetic unavailable"})
            page.route(admin + "/api/publication", unavailable)
            page.goto(admin + "/#imports")
            expect(page.locator("#publication-controls-status")).to_contain_text("Publication status unavailable.")
            for label in ("Publish public archive", "Restore previous public archive", "Refresh public statistics"):
                expect(page.get_by_role("button", name=label)).to_be_disabled()
            page.unroute(admin + "/api/publication", unavailable)
            page.get_by_role("button", name="Retry publication status").click()
            expect(page.get_by_role("button", name="Publish public archive")).to_be_enabled()
            expect(page.get_by_role("button", name="Retry publication status")).to_be_hidden()
            expect(page.locator("#publication-controls-status")).to_be_empty()
            for width in (320, 390):
                page.set_viewport_size({"width": width, "height": 844})
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Owner import overflow"
            page.set_viewport_size({"width": 1280, "height": 900})
            history = json.dumps([dict(ts="2024-01-01T00:00:00Z", ms_played=1000,
                                       master_metadata_track_name="Synthetic", spotify_track_uri="spotify:track:test")]).encode()
            page.locator("#files").set_input_files({"name": "history.json", "mimeType": "application/json", "buffer": history})
            page.get_by_role("button", name="Import selected files").click()
            expect(page.locator("#status")).to_contain_text("1 new events", timeout=20000)
            publish = page.get_by_role("button", name="Publish public archive")
            restore = page.get_by_role("button", name="Restore previous public archive")
            refresh = page.get_by_role("button", name="Refresh public statistics")
            publication_status = page.locator("#publication-status")
            expect(publish).to_be_enabled()
            expect(restore).to_be_disabled()
            expect(refresh).to_be_disabled()
            assert httpx.get(prod + "/api/stats").status_code == 503

            page.once("dialog", lambda d: d.dismiss())
            publish.click()
            assert httpx.get(prod + "/api/stats").status_code == 503
            expect(publication_status).to_be_empty()

            page.once("dialog", lambda d: d.accept())
            publish.click()
            expect(publication_status).to_contain_text("Archive published: 1 events", timeout=20000)
            assert httpx.get(prod + "/api/stats").json()["events"] == 1
            expect(restore).to_be_disabled()
            expect(refresh).to_be_enabled()

            # A subsequent import must not mutate the public generation.
            updated = json.loads(history)
            updated[0]["ts"] = "2024-01-02T00:00:00Z"
            page.locator("#files").set_input_files({"name": "second.json", "mimeType": "application/json",
                                                   "buffer": json.dumps(updated).encode()})
            page.get_by_role("button", name="Import selected files").click()
            expect(page.locator("#status")).to_contain_text("second.json:", timeout=20000)
            expect(page.locator("#status")).to_contain_text("1 new events")
            assert context.request.get(admin + "/api/stats").json()["events"] == 2
            assert httpx.get(prod + "/api/stats").json()["events"] == 1

            page.once("dialog", lambda d: d.accept())
            publish.click()
            expect(publication_status).to_contain_text("Archive published: 2 events", timeout=20000)
            assert httpx.get(prod + "/api/stats").json()["events"] == 2
            expect(restore).to_be_enabled()

            page.once("dialog", lambda d: d.dismiss())
            restore.click()
            assert httpx.get(prod + "/api/stats").json()["events"] == 2
            page.once("dialog", lambda d: d.accept())
            restore.click()
            expect(publication_status).to_contain_text("Public archive restored: 1 events", timeout=20000)
            assert httpx.get(prod + "/api/stats").json()["events"] == 1
            assert context.request.get(admin + "/api/stats").json()["events"] == 2

            # Refresh precomputations on the restored public generation only.
            expect(refresh).to_be_enabled()
            page.once("dialog", lambda d: d.accept())
            refresh.click()
            expect(publication_status).to_contain_text("Statistics prepared:", timeout=120000)
            assert httpx.get(prod + "/api/stats").json()["events"] == 1
            assert context.request.get(admin + "/api/stats").json()["events"] == 2
            # Cookies are scoped to host, not TCP port. Keep the synthetic
            # public visitor in a separate context on this loopback host.
            visitor_context = browser.new_context(locale="en-US")
            other = visitor_context.new_page()
            other.goto(prod)
            expect(other.locator("html")).to_have_attribute("data-mode", "prod")
            expect(other.get_by_role("button", name="Sign out")).to_have_count(0)
            expect(other.get_by_role("button", name="Publish public archive")).to_have_count(0)
            expect(other.get_by_role("link", name="Import data")).to_have_count(0)
            expect(other.get_by_role("link", name="Security sessions")).to_have_count(0)
            visitor_context.close()
            assert httpx.get(prod + "/login").status_code == 404
            assert httpx.post(prod + "/api/publication", json={"confirm": True}).status_code == 405
            token = next(c["value"] for c in context.cookies(admin) if c["name"] == "music-owner-local")
            assert not page.evaluate("document.cookie.includes('music-owner-local')")
            assert page.evaluate("window.__violations") == []
            second_context = browser.new_context(locale="en-US")
            second = second_context.new_page()
            second.goto(admin)
            second.get_by_label("Password").fill(TOKEN)
            second.get_by_role("button", name="Sign in").click()
            expect(second.locator("html")).to_have_attribute("data-mode", "admin")
            second_token = next(c["value"] for c in second_context.cookies(admin) if c["name"] == "music-owner-local")
            page.get_by_role("link", name="Security sessions").click()
            expect(page.get_by_text("Active sessions: 2")).to_be_visible()
            page.set_viewport_size({"width": 320, "height": 844})
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Owner sessions overflow"
            page.get_by_role("button", name="Sign out other sessions").focus()
            expect(page.get_by_role("button", name="Sign out other sessions")).to_be_focused()
            with page.expect_response(lambda r: r.url == admin + "/sessions/revoke-others" and r.request.method == "POST") as rotated:
                page.get_by_role("button", name="Sign out other sessions").click()
            assert rotated.value.status == 303 and rotated.value.request.header_value("origin") == admin
            expect(page.get_by_text("Active sessions: 1")).to_be_visible()
            for revoked in (token, second_token):
                assert httpx.get(admin + "/api/stats", headers={"Cookie": "music-owner-local=" + revoked}).status_code == 401
            token = next(c["value"] for c in context.cookies(admin) if c["name"] == "music-owner-local")
            second.reload()
            expect(second.get_by_role("heading", name="Private administration")).to_be_visible()
            second_context.close()
            page.get_by_role("link", name="Back to administration").click()
            with page.expect_response(lambda r: r.url == admin + "/logout" and r.request.method == "POST") as logged_out:
                page.get_by_role("button", name="Sign out").click()
            assert logged_out.value.status == 303 and logged_out.value.request.header_value("origin") == admin
            expect(page.get_by_role("heading", name="Private administration")).to_be_visible()
            assert httpx.get(admin + "/api/stats", headers={"Cookie": "music-owner-local=" + token}).status_code == 401
            page.go_back()
            expect(page.get_by_role("heading", name="Private administration")).to_be_visible()
            assert not errors, errors
            browser.close()
    print("Owner browser smoke passed")


if __name__ == "__main__":
    main()
