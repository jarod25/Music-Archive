"""Compare native and actual final-image runtime on Linux, no extra dependencies.

This bounded 100k-event probe complements, not replaces, the 5M host CI runs.
Run via stdin so the script itself never enters the production image.
"""
import json
import resource
import sqlite3
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from time import perf_counter


def probe():
    from app import main
    from app.analysis_key import analysis_params

    count, tracks, artists = 100_000, 1_000, 100
    uri = lambda kind, n: f"spotify:{kind}:{n:022d}"
    elapsed, result = {}, {}

    def timed(name, fn):
        before = perf_counter()
        value = fn()
        elapsed[name] = round((perf_counter() - before) * 1000)
        return value

    with tempfile.TemporaryDirectory(prefix="music-runtime-") as directory:
        main.DB = Path(directory) / "archive.sqlite3"
        main.MODE = "admin"
        csv = "Track URI,Track Name,Artist Name(s),Artist URI(s),Album Name,Album URI\n"
        csv += "".join(f"{uri('track', n)},Song {n},Artist {n % artists},{uri('artist', n % artists)},Album {n % artists},{uri('album', n % artists)}\n" for n in range(tracks))
        main.import_archive(csv.encode(), "Collection.csv")
        main.store_research_notes({**main.empty_notes(), "artist_aliases": [
            {"id": uri("artist", n), "name": f"アーティスト {n}"} for n in range(artists)
        ]})
        start = datetime(2024, 3, 24, tzinfo=timezone.utc)

        def ingest():
            added = 0
            for offset in range(0, count, 25_000):
                rows = [
                    dict(ts=(start + timedelta(minutes=n * 10)).isoformat(), ms_played=1000,
                         master_metadata_track_name=f"Song {n % tracks}",
                         master_metadata_album_artist_name=(f"アーティスト {n % artists}" if n // tracks % 2 else f"Artist {n % artists}"),
                         master_metadata_album_album_name=f"Album {n % artists}",
                         spotify_track_uri=uri("track", n % tracks), skipped=False)
                    for n in range(offset, min(count, offset + 25_000))
                ]
                raw = json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode()
                added += main.import_archive(raw, "history.json")["plays"]
            return added

        assert timed("import", ingest) == count
        with sqlite3.connect(main.DB) as conn:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            conn.execute("PRAGMA journal_mode=DELETE")
        main.MODE = "prod"

        for zone in ("UTC", "Europe/Paris", "Asia/Tokyo"):
            stats = timed("stats_" + zone, lambda: main._calculate_stats("all", zone, "ms", "", ""))
            assert stats["total_ms"] == count * 1000
            assert stats["unique_artists"] == artists
            assert stats["unique_tracks"] == tracks
            assert len(stats["albums"]) == artists
            # Compare complete date/time bins as well as identity totals across libc/ICU.
            result[zone] = {key: stats[key] for key in ("total_ms", "unique_artists", "unique_tracks", "artists", "albums", "heat", "months")}

        insights = timed("insights", lambda: main._calculate_analysis(analysis_params("insights", tz="Asia/Tokyo")))
        assert insights["plays"] == count and insights["distinct_artists"] == artists
        result["insights"] = {key: insights[key] for key in ("plays", "distinct_artists", "distinct_tracks", "months")}
        entity = timed("entity", lambda: main._calculate_analysis(analysis_params("entity", type="artists", entity=uri("artist", 42))))
        assert entity["total_ms"] == count * 1000 // artists
        result["entity"] = entity
    return dict(events=count, elapsed_ms=elapsed, result=result,
                python_peak_kib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                node_peak_kib=resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)


def compare(native, container):
    assert native["events"] == container["events"] == 100_000
    assert native["result"] == container["result"], "Native/container aggregation mismatch"
    assert native["elapsed_ms"].keys() == container["elapsed_ms"].keys()
    for name, ms in native["elapsed_ms"].items():
        measured = container["elapsed_ms"][name]
        # Shared runner noise, filesystem and patch-release variation: reject
        # large regressions, not millisecond differences on short requests.
        assert measured <= 2 * ms + 1000, (name, ms, measured)
    for key in ("python_peak_kib", "node_peak_kib"):
        assert native[key] > 0 and container[key] > 0
        assert container[key] <= 1.5 * native[key] + 64 * 1024, (key, native[key], container[key])
    for name, value in (("native", native), ("container", container)):
        print(name, json.dumps({key: val for key, val in value.items() if key != "result"}))
    print("Actual runtime parity and bounded non-regression probe passed")


if __name__ == "__main__":
    if len(sys.argv) == 3:
        compare(*(json.loads(Path(path).read_text()) for path in sys.argv[1:]))
    elif len(sys.argv) == 1:
        print(json.dumps(probe(), ensure_ascii=False))
    else:
        raise SystemExit("Expected no arguments (probe) or two JSON files (compare)")
