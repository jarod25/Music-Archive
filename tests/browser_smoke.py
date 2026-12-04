"""One real-browser smoke test for the public edition, using synthetic exports."""
import functools
import http.server
import io
import json
from pathlib import Path
import threading
import zipfile
import shutil

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
def main():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT / "dist"))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_port}"
    csv = "Track URI,Track Name,Artist Name(s),Duration (ms),Added At\nspotify:track:demo,Example Song,Example Artist,120000,2036-01-01T00:00:00Z\n"
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("Demo.csv", csv)
    history = json.dumps([{"ts":"2036-01-01T01:00:00Z","ms_played":120000,"master_metadata_track_name":"Example Song","master_metadata_album_artist_name":"Example Artist","spotify_track_uri":"spotify:track:demo","skipped":False,"ip_addr":"private-fixture"}]).encode()
    try:
        with sync_playwright() as p:
            chrome = shutil.which("google-chrome") or shutil.which("chromium")
            browser = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"] if chrome else [])
            context = browser.new_context()
            page = context.new_page()
            errors, unexpected = [], []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("request", lambda r: unexpected.append(r.url) if not r.url.startswith(base) or "/api/" in r.url else None)
            page.goto(base + "/#imports")
            expect(page.locator("#files")).to_be_visible()
            theme = page.locator("#theme")
            expect(theme).to_have_value("mint")
            accent = lambda: page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().toLowerCase()")
            assert accent() == "#42d9a0"
            theme.select_option("copper")
            assert accent() == "#e9a064"
            page.reload()
            expect(theme).to_have_value("copper")
            assert accent() == "#e9a064"
            theme.select_option("mint")
            assert accent() == "#42d9a0"
            def upload():
                page.locator("#files").set_input_files([
                    {"name":"demo.zip","mimeType":"application/zip","buffer":archive.getvalue()},
                    {"name":"history.json","mimeType":"application/json","buffer":history}
                ])
                page.get_by_role("button", name="Import selected files").click()
            upload()
            expect(page.locator("#status")).to_contain_text("1 new events", timeout=20000)
            upload()
            expect(page.locator("#status")).to_contain_text("history.json: 0 entries, 0 new events", timeout=20000)
            page.goto(base + "/#tracks")
            expect(page.locator("#ranking")).to_contain_text("Example Song")
            page.reload()
            expect(page.locator("#ranking")).to_contain_text("Example Song")
            page.goto(base + "/#playlists")
            page.get_by_role("button", name="Demo").click()
            expect(page.locator("table")).to_contain_text("Example Song")
            page.goto(base + "/#imports")
            page.on("dialog", lambda d: d.accept())
            page.get_by_role("button", name="Delete local data").click()
            expect(page.locator("#status")).to_contain_text("Local data deleted.")
            page.goto(base + "/#tracks")
            expect(page.locator("#ranking")).to_contain_text("No data")
            assert not errors, errors
            assert not unexpected, unexpected
            context.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print("Browser smoke passed")

if __name__ == "__main__":
    main()
