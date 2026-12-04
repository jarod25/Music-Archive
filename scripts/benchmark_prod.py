"""Exercise actual owner imports, SQLite queries and the streamed Node engine."""
import json
import resource
import sqlite3
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from time import perf_counter

from fastapi.testclient import TestClient
from app import main


def run(count):
    if not 1 <= count <= 5_000_000:
        raise ValueError("Choose 1 to 5000000 events")
    with tempfile.TemporaryDirectory(prefix="music-archive-bench-") as directory:
        main.DB = Path(directory) / "archive.sqlite3"
        main.MODE = "admin"
        start = datetime(2015, 1, 1, tzinfo=timezone.utc)
        before = perf_counter()
        total = 0
        for offset in range(0, count, 25000):
            records = [
                dict(ts=(start + timedelta(minutes=n * 10)).isoformat(), ms_played=1000,
                     master_metadata_track_name=f"Song {n % 3000}", master_metadata_album_artist_name=f"Artist {n % 500}",
                     master_metadata_album_album_name="Album", spotify_track_uri=f"spotify:track:{n % 3000}", skipped=False,
                     conn_country="FR")
                for n in range(offset, min(offset + 25000, count))
            ]
            raw = json.dumps(records, separators=(",", ":")).encode()
            result = main.import_archive(raw, "history.json")
            assert result["plays"] == len(records)
            total += result["plays"]
            if offset == 0:
                assert main.import_archive(raw, "history.json")["plays"] == 0
        assert total == count
        import_ms = round((perf_counter() - before) * 1000)
        with sqlite3.connect(main.DB) as conn:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            conn.execute("PRAGMA journal_mode=DELETE")
        main.MODE = "prod"
        with TestClient(main.app) as client:
            def timed(path, field, expected):
                start_time = perf_counter()
                response = client.get(path)
                assert response.status_code == 200, (response.status_code, response.text[:300])
                assert response.json()[field] == expected
                return round((perf_counter() - start_time) * 1000)
            utc = timed("/api/stats", "total_ms", count * 1000)
            tokyo = timed("/api/stats?tz=Asia%2FTokyo", "events", count)
            insights = timed("/api/analysis?kind=insights", "plays", count)
            cached = timed("/api/analysis?kind=insights", "plays", count)
        print("Production benchmark " + json.dumps(dict(
            events=count, import_ms=import_ms, database_bytes=main.DB.stat().st_size,
            utc_stats_ms=utc, tokyo_stats_ms=tokyo, insights_ms=insights, cached_insights_ms=cached,
            python_peak_rss_mib=round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024),
            child_peak_rss_mib=round(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024))))


if __name__ == "__main__":
    run(int(sys.argv[1]) if len(sys.argv) > 1 else 100_000)
