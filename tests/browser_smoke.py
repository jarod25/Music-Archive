"""One real-browser smoke test for the public edition, using synthetic exports."""
import functools
import http.server
import io
import json
from pathlib import Path
import threading
import zipfile
import shutil
import struct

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
        z.writestr("Other.csv", csv.replace("spotify:track:demo", "spotify:track:other"))
    history = json.dumps([{"ts":"2036-01-01T01:00:00Z","ms_played":120000,"master_metadata_track_name":"Example Song","master_metadata_album_artist_name":"Example Artist","spotify_track_uri":"spotify:track:demo","skipped":False,"ip_addr":"private-fixture"}]).encode()
    try:
        with sync_playwright() as p:
            chrome = shutil.which("google-chrome") or shutil.which("chromium")
            browser = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"] if chrome else [])
            context = browser.new_context()
            page = context.new_page()
            errors, unexpected = [], []
            page.add_init_script("window.__cspViolations=[];document.addEventListener('securitypolicyviolation',e=>window.__cspViolations.push(e.violatedDirective))")
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("request", lambda r: unexpected.append(r.url) if not r.url.startswith(base) or "/api/" in r.url else None)
            page.goto(base + "/#imports")
            expect(page.get_by_role("button", name="Import selected files")).to_be_visible()
            language = page.locator("#language")
            expect(language).to_have_value("en")
            language.select_option("fr")
            expect(page.get_by_role("heading", name="Importer des données", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Importer les fichiers sélectionnés")).to_be_visible()
            page.reload()
            expect(language).to_have_value("fr")
            language.select_option("en")
            expect(page.get_by_role("button", name="Import selected files")).to_be_visible()
            theme = page.locator("#theme")
            expect(theme).to_have_value("mint")
            accent = lambda: page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().toLowerCase()")
            assert accent() == "#42d9a0"
            # Contrast of shared text and control tokens, in both accents.
            for palette in ("mint","copper"):
                theme.select_option(palette)
                assert page.evaluate("""() => {const css=getComputedStyle(document.documentElement);const rgb=n=>css.getPropertyValue(n).trim().match(/[0-9a-f]{2}/gi).map(x=>parseInt(x,16)/255);const L=n=>rgb(n).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((a,x,i)=>a+x*[.2126,.7152,.0722][i],0);const ratio=(a,b)=>(Math.max(L(a),L(b))+.05)/(Math.min(L(a),L(b))+.05);return ["--bg","--panel","--raised","--sidebar"].every(bg=>ratio("--text",bg)>=4.5&&ratio("--muted",bg)>=4.5&&ratio("--control-line",bg)>=3)&&ratio("--on-accent","--"+document.documentElement.dataset.theme)>=4.5}""")
            theme.select_option("mint")
            page.locator(".skip-link").focus()
            page.keyboard.press("Enter")
            expect(page.locator("#content")).to_be_focused()
            assert page.evaluate("location.hash") == "#imports"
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
            expect(page.locator("#status")).to_contain_text("1 duplicate events")
            expect(page.locator("#import-progress")).to_be_hidden()
            expect(page.locator("#loading-indicator")).to_be_hidden()
            assert page.evaluate("window.__cspViolations") == []
            page.get_by_role("link", name="Search archive", exact=True).click()
            page.locator("#archive-search [name=q]").fill("Example Song")
            page.locator("#archive-search button").click()
            expect(page.get_by_role("button", name="Example Song", exact=True)).to_have_count(2)
            page.locator('[data-search-key*="spotify:track:demo"]').click()
            expect(page.locator("#search-result")).to_contain_text("Collections containing this item")
            page.get_by_role("link", name="Music recap", exact=True).click()
            expect(page.locator("#recap-canvas")).to_be_visible()
            expect(page.locator("#recap-canvas")).to_have_attribute("width", "1080")
            expect(page.locator("#recap-canvas")).to_have_attribute("height", "1920")
            page.locator("#recap-form [name=format]").select_option("square")
            page.get_by_role("button", name="Generate recap").click()
            expect(page.locator("#recap-canvas")).to_be_visible()
            expect(page.locator("#recap-canvas")).to_have_attribute("width", "1080")
            expect(page.locator("#recap-canvas")).to_have_attribute("height", "1080")
            with page.expect_download() as png:
                page.get_by_role("button", name="Download PNG").click()
            png_bytes = Path(png.value.path()).read_bytes()
            assert png_bytes.startswith(b"\x89PNG\r\n\x1a\n")
            assert struct.unpack(">II", png_bytes[16:24]) == (1080,1080)
            page.locator("#recap-form [name=format]").select_option("landscape")
            page.get_by_role("button", name="Generate recap").click()
            expect(page.locator("#recap-canvas")).to_have_attribute("width", "1920")
            expect(page.locator("#recap-canvas")).to_have_attribute("height", "1080")
            with page.expect_download() as landscape:
                page.get_by_role("button", name="Download PNG").click()
            assert struct.unpack(">II", Path(landscape.value.path()).read_bytes()[16:24]) == (1920,1080)
            with page.expect_download() as csv_export:
                page.get_by_role("button", name="Download CSV").click()
            assert "Listening milliseconds" in Path(csv_export.value.path()).read_text(encoding="utf-8-sig")
            page.goto(base + "/#tracks")
            expect(page.locator("#ranking")).to_contain_text("Example Song")
            page.locator("#ranking").get_by_role("button", name="Example Song").click()
            expect(page.locator("#rank-detail")).to_contain_text("First known listen (UTC)")
            page.get_by_role("button", name="Close details").click()
            page.get_by_role("link", name="Ranking changes").click()
            expect(page.locator("#movement-form")).to_be_visible()
            page.locator("[name=start_a]").fill("2036-01-01")
            page.locator("[name=end_a]").fill("2036-01-01")
            page.locator("[name=start_b]").fill("2036-01-01")
            page.locator("[name=end_b]").fill("2036-01-01")
            page.locator("[name=limit]").select_option("10")
            page.get_by_role("button", name="Compare rankings").click()
            expect(page.locator("#movement-table")).to_contain_text("Example Artist")
            expect(page.locator("#movement-table")).to_contain_text("Unchanged")
            page.get_by_role("link", name="Ranking history", exact=True).click()
            expect(page.get_by_role("button", name="Example Artist", exact=True)).to_be_visible()
            page.get_by_role("button", name="Example Artist", exact=True).click()
            expect(page.get_by_role("heading", name="Annual detail")).to_be_visible()
            expect(page.locator("#evolution-chart")).to_be_visible()
            expect(page.locator("#evolution-result")).to_contain_text("First observed top entry")
            page.locator("#evolution-chart-mode").select_option("share")
            expect(page.locator("#evolution-chart svg")).to_have_attribute("aria-label","Annual listening share chart")
            page.locator("#language").select_option("fr")
            expect(page.get_by_role("heading", name="Détail annuel")).to_be_visible()
            page.locator("#language").select_option("en")
            expect(page.get_by_role("heading", name="Annual detail")).to_be_visible()
            page.get_by_role("button", name="Close details").click()
            expect(page.get_by_role("heading", name="Annual detail")).to_have_count(0)
            page.get_by_role("link", name="Tracks", exact=True).click()
            page.get_by_role("link", name="Albums", exact=True).click()
            expect(page.locator("#ranking")).to_contain_text("Unknown album")
            page.get_by_role("link", name="Tracks", exact=True).click()
            page.reload()
            expect(page.locator("#ranking")).to_contain_text("No data")
            page.goto(base + "/#imports")
            upload()
            expect(page.locator("#status")).to_contain_text("1 new events", timeout=20000)
            page.goto(base + "/#tracks")
            expect(page.locator("#ranking")).to_contain_text("Example Song")
            page.goto(base + "/#records")
            expect(page.locator(".calendar-day")).to_have_count(366)
            page.locator(".calendar-day[data-day='2036-01-01']").click()
            expect(page.locator("#calendar-value")).to_contain_text("2036-01-01")
            expect(page.locator(".calendar-day[tabindex='0']")).to_have_count(1)
            page.locator(".calendar-day[data-day='2036-01-01']").focus()
            page.keyboard.press("ArrowRight")
            expect(page.locator("#calendar-value")).to_contain_text("2036-01-08")
            expect(page.locator(".calendar-day[data-day='2036-01-08']")).to_be_focused()
            page.get_by_role("button", name="Personal records", exact=True).click()
            expect(page.get_by_role("heading", name="Most active day")).to_be_visible()
            page.get_by_role("button", name="Sessions & discovery").click()
            expect(page.get_by_role("heading", name="Listening sessions")).to_be_visible()
            page.get_by_role("button", name="Compare years").click()
            expect(page.locator("#content")).to_contain_text("2036")
            page.goto(base + "/#playlists")
            page.get_by_role("button", name="Demo").click()
            expect(page.locator("table")).to_contain_text("Example Song")
            page.locator("#playlist-label [name=label]").fill("my _ demo 🎵")
            page.get_by_role("button", name="Save name", exact=True).click()
            expect(page.get_by_role("heading", name="my _ demo 🎵", exact=True)).to_be_visible()
            page.get_by_role("button", name="Example Song", exact=True).click()
            expect(page.locator("#search-result")).to_contain_text("my _ demo 🎵")
            page.locator("[data-search-pid]").filter(has_text="my _ demo").click()
            expect(page.get_by_role("heading", name="my _ demo 🎵", exact=True)).to_be_visible()
            page.get_by_role("button", name="Reset name", exact=True).click()
            expect(page.get_by_role("heading", name="Demo", exact=True)).to_be_visible()
            page.get_by_role("button", name="Compare this playlist").click()
            expect(page.locator("#compare-a")).to_be_visible()
            expect(page.locator("#content")).to_contain_text("Track-set similarity")
            page.get_by_role("button", name="Library statistics").click()
            expect(page.get_by_role("heading", name="Library statistics")).to_be_visible()
            page.get_by_role("button", name="Recording versions").click()
            expect(page.get_by_role("heading", name="Recording versions")).to_be_visible()
            page.goto(base + "/#imports")
            page.on("dialog", lambda d: d.accept())
            with page.expect_download() as download:
                page.get_by_role("button", name="Download backup").click()
            backup_file = download.value.path()
            page.get_by_role("button", name="Delete local data").click()
            expect(page.locator("#status")).to_contain_text("Local data deleted.")
            page.goto(base + "/#tracks")
            expect(page.locator("#ranking")).to_contain_text("No data")
            page.goto(base + "/#imports")
            page.locator("#restore-file").set_input_files(backup_file)
            expect(page.locator("#status")).to_contain_text("Backup restored.")
            page.goto(base + "/#tracks")
            expect(page.locator("#ranking")).to_contain_text("Example Song")
            page.set_viewport_size({"width":390,"height":844})
            page.goto(base + "/#overview")
            expect(page.get_by_role("heading", name="Overview", exact=True)).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Mobile horizontal overflow"
            page.goto(base + "/#recap")
            expect(page.locator("#recap-canvas")).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Recap mobile overflow"
            for route, selector in [("search","#archive-search"),("artists","#ranking"),("movements","#movement-form"),("evolution","#evolution-form"),("playlists","#librarytabs"),("records","#activitytabs")]:
                page.goto(base + "/#" + route)
                expect(page.locator(selector)).to_be_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"Mobile overflow: {route}"
            page.goto(base + "/#recap")
            expect(page.locator("#recap-canvas")).to_be_visible()
            page.locator("#language").select_option("fr")
            expect(page.get_by_role("button", name="Télécharger le PNG")).to_be_visible()
            page.locator("#language").select_option("en")
            assert page.evaluate("window.__cspViolations") == []
            assert not errors, errors
            assert not unexpected, unexpected
            assert page.evaluate("indexedDB.databases().then(dbs => dbs.length)") == 0
            assert page.evaluate("Object.keys(localStorage).sort()") == ["music-archive-language", "music-archive-theme"]
            assert not page.evaluate("document.cookie")
            page.goto(base + "/#records")
            page.get_by_role("button", name="Listening insights", exact=True).click()
            expect(page.get_by_role("heading", name="Listening diversity")).to_be_visible()
            page.get_by_role("button", name="Listening journal", exact=True).click()
            expect(page.locator("#content")).to_contain_text("Example Song")
            page.locator("#since").fill("2036-01-02")
            page.locator("#since").dispatch_event("change")
            expect(page.locator("#content")).to_contain_text("0 / 0")
            page.locator("#clearfilters").click()
            expect(page.locator("#content")).to_contain_text("Example Song")
            page.goto(base + "/#imports")
            page.get_by_role("button", name="Delete local data").click()
            expect(page.locator("#status")).to_contain_text("Local data deleted.")
            page.get_by_role("button", name="Load fictional demo").click()
            expect(page.locator("#demo-banner")).to_be_visible()
            expect(page.get_by_role("heading", name="Overview", exact=True)).to_be_visible()
            page.goto(base + "/#playlists")
            page.get_by_role("button", name="Collections", exact=True).click()
            page.locator("#playlistgrid [data-pid]").filter(has_text="Demo collection").click()
            page.get_by_role("button", name="Playlist history").click()
            expect(page.locator("#snapshot-form")).to_be_visible()
            expect(page.locator("#snapshot-content")).to_contain_text("Added occurrences")
            page.locator("#snapshot-form [name=a]").select_option("2")
            page.locator("#snapshot-form [name=b]").select_option("1")
            page.locator("#snapshot-form [name=mode]").select_option("removed")
            page.locator("#snapshot-form button").click()
            expect(page.locator("#snapshot-content")).to_contain_text("Demo song 19")
            assert not errors, errors
            assert not unexpected, unexpected
            assert page.evaluate("window.__cspViolations") == []
            context.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print("Browser smoke passed")

if __name__ == "__main__":
    main()
