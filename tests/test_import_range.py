"""Private archive import ranges: only synthetic data, no user exports."""
import io
import json
import sqlite3
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from contextlib import closing
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main, publication

FIXTURE = Path(__file__).parent / "fixtures/mvp0/history-import-range.json"
RAW = FIXTURE.read_bytes()


class TestListeningImportRange(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "MODE", "admin"))
        self.enterContext(patch.object(main, "DB", self.tmp / "work/archive.sqlite3"))
        self.client = self.enterContext(TestClient(main.app))

    def upload(self, raw=RAW, filename="history.json", **params):
        response = self.client.post("/api/import", params={"filename": filename, **params}, content=raw)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_inclusive_range_overlap_and_publication(self):
        scope = dict(since="2026-12-31", until="2026-12-31", tz="Asia/Tokyo")
        result = self.upload(**scope)
        self.assertEqual((result["plays"], result["outside_range"], result["duplicates"]), (2, 4, 0))
        self.assertEqual(self.client.get("/api/stats").json()["total_ms"], 5000)
        self.assertEqual(self.client.get("/api/stats").json()["events"], 2)
        # Repeating the same bytes and local day preserves exact fingerprints.
        result = self.upload(**scope)
        self.assertEqual((result["plays"], result["outside_range"], result["duplicates"]), (0, 4, 2))
        result = self.upload(until="2026-12-31", tz="UTC")
        self.assertEqual((result["plays"], result["outside_range"], result["duplicates"]), (3, 1, 2))
        self.assertEqual(self.client.get("/api/stats").json()["total_ms"], 10000)
        self.assertEqual(self.client.get("/api/stats").json()["events"], 5)
        # An entirely empty date range never deletes data.
        self.assertEqual(self.upload(since="2025-01-01", until="2025-01-01")["outside_range"], 6)
        self.assertEqual(self.client.get("/api/stats").json()["events"], 5)

        public = self.tmp / "public/archive.sqlite3"
        public.parent.mkdir()
        self.assertEqual(publication.publish_archive(main.DB, public)["events"], 5)
        result = self.upload(since="2026-12-31", tz="UTC")
        self.assertEqual((result["plays"], result["outside_range"], result["duplicates"]), (1, 2, 3))
        self.assertEqual(self.client.get("/api/stats").json()["total_ms"], 15000)
        with closing(sqlite3.connect(public)) as c:
            self.assertEqual(c.execute("SELECT count(*) FROM plays").fetchone()[0], 5)
        with patch.object(main, "MODE", "prod"), patch.object(main, "DB", public):
            stats = self.client.get("/api/stats").json()
            self.assertEqual(stats["total_ms"], 10000)
            self.assertEqual(stats["available_years"], ["2026"])
            search = self.client.get("/api/analysis", params={"kind": "search", "q": "January"})
            self.assertEqual(search.status_code, 200, search.text)
            self.assertNotIn("January", search.text)
            self.assertEqual(self.client.post("/api/import?until=2026-12-31", content=RAW).status_code, 405)

    def test_zip_and_account_history_ranges(self):
        account = [
            {"endTime": "2027-01-02 14:59", "trackName": "Account included", "artistName": "A", "msPlayed": 1200},
            {"endTime": "2027-01-02 15:00", "trackName": "Account excluded", "artistName": "A", "msPlayed": 1500},
        ]
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as z:
            z.writestr("history.json", RAW)
            z.writestr("Spotify Account Data/StreamingHistory_music_0.json", json.dumps(account))
            z.writestr("Collection.csv", "Track URI,Track Name,Artist Name(s),Added At\nspotify:track:current,Current,A,2027-01-03T00:00:00Z\n")
        result = self.upload(stream.getvalue(), "all.zip", since="2026-12-31", until="2027-01-02", tz="Asia/Tokyo")
        self.assertEqual((result["plays"], result["outside_range"], result["entries"]), (6, 2, 1))
        self.assertEqual(self.client.get("/api/account-data").json()["supplemental_events"], 1)
        self.assertEqual(self.client.get("/api/stats").json()["total_ms"], 15200)
        result = self.upload(json.dumps(account).encode(), "StreamingHistory_music_0.json", since="2027-01-02", tz="Asia/Tokyo")
        self.assertEqual((result["plays"], result["duplicates"]), (1, 1))

    def test_dev_owner_prod_import_range_parity(self):
        # Compare complete response dictionaries, including zero duplicate counts,
        # rather than masking differences between browser DEV and owner.
        history = RAW.decode("utf-8")
        account = json.dumps([
            {"endTime": "2027-01-02 14:59", "trackName": "Account included", "artistName": "A", "msPlayed": 1200},
            {"endTime": "2027-01-02 15:00", "trackName": "Account excluded", "artistName": "A", "msPlayed": 1500},
        ])
        scope = dict(since="2026-12-31", until="2026-12-31", tz="Asia/Tokyo")
        historical = dict(name="history.json", text=history, params=scope)
        collection = dict(name="Current.csv", text="Track URI,Track Name,Artist Name(s),Added At\nspotify:track:current,Current,A,2027-01-03T00:00:00Z\n")
        files = [
            historical,
            historical,
            dict(historical, params=dict(until="2026-12-31", tz="UTC")),
            collection,
            dict(collection, params=scope),
            dict(name="StreamingHistory_music_0.json", text=account, params=dict(until="2027-01-02", tz="Asia/Tokyo")),
            dict(name="StreamingHistory_music_0.json", text=account, params=dict(since="2027-01-02", tz="Asia/Tokyo")),
            dict(historical, params=dict(since="2026-12-31", tz="UTC")),
            dict(historical, params={}),
        ]
        paths = ["stats", "stats?tz=Asia%2FTokyo&year=2026", "stats?tz=UTC&year=2027"]
        script = Path(__file__).with_name("dev-parity.mjs")
        dev = json.loads(subprocess.run(
            ["node", str(script)], input=json.dumps(dict(files=files, wrapped={}, paths=paths)),
            capture_output=True, text=True, encoding="utf-8", check=True, timeout=60,
        ).stdout)
        for f, expected in zip(files, dev["imports"], strict=True):
            with self.subTest(file=f["name"], params=f.get("params", {})):
                self.assertEqual(self.upload(f["text"].encode(), f["name"], **f.get("params", {})), expected)
        self.assertEqual([r["duplicates"] for r in dev["imports"]], [0, 2, 2, 0, 0, 0, 1, 3, 6])
        self.assertEqual(self.client.get("/api/stats").json()["total_ms"], 17700)
        public = self.tmp / "public/archive.sqlite3"
        public.parent.mkdir()
        publication.publish_archive(main.DB, public)
        with patch.object(main, "MODE", "prod"), patch.object(main, "DB", public):
            for path, expected in zip(paths, dev["results"], strict=True):
                self.assertEqual(self.client.get("/api/" + path).json(), expected, path)

    def test_invalid_ranges_do_not_mutate(self):
        for params in (
            {"since": "2026-02-30"}, {"until": "20261231"}, {"since": "2027-01-01", "until": "2026-12-31"},
            {"tz": "Unknown/Zone"}, {"until": "0000-01-01"}, {"until": "2026-12-31 "},
        ):
            with self.subTest(params=params):
                self.assertEqual(self.client.post("/api/import", params=params, content=RAW).status_code, 400)
                self.assertFalse(main.DB.exists())


if __name__ == "__main__":
    unittest.main()
