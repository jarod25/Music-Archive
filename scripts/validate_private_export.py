"""Private, offline reconciliation of a Spotify extended history ZIP.

Never use a real export in public CI. This command creates a disposable
database outside the repository and never prints raw history or identifiers.
"""
import argparse
import hashlib
import json
import re
import sqlite3
import tempfile
import zipfile
from collections import Counter
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
from zoneinfo import ZoneInfo


def reference_rows(path):
    """Independent batch parser for Spotify history; no app import helpers."""
    rows, excluded, accepted = {}, 0, 0
    with zipfile.ZipFile(path) as archive:
        members = [m for m in archive.infolist() if not m.is_dir() and "__MACOSX" not in m.filename and Path(m.filename).suffix.lower() in (".json", ".csv")]
        limit = 150 * 1024 * 1024
        if (path.stat().st_size > limit or len(archive.infolist()) > 10000 or len(members) > 1000
                or sum(m.file_size for m in members) > limit*4 or any(m.file_size > limit for m in members)):
            raise ValueError("Archive exceeds validation limits")
        if not members or any(Path(m.filename).suffix.lower() != ".json" for m in members):
            raise ValueError("Expected a Spotify history-only ZIP")
        for member in members:
            records = json.loads(archive.read(member))
            if not isinstance(records, list) or records and not any(isinstance(r, dict) and "ts" in r and "ms_played" in r for r in records):
                raise ValueError("Expected Spotify extended history arrays")
            for record in records:
                if not isinstance(record, dict):
                    excluded += 1
                    continue
                title, raw_ts = record.get("master_metadata_track_name"), record.get("ts")
                try:
                    if not isinstance(raw_ts, str) or not re.match(r"^\d{4}-\d{2}-\d{2}", raw_ts):
                        raise ValueError("Invalid timestamp")
                    dt = datetime.fromisoformat(raw_ts.replace("Z", "+00:00"))
                    dt = (dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)
                except (ValueError, OverflowError):
                    excluded += 1
                    continue
                if not isinstance(title, str) or not title:
                    excluded += 1
                    continue
                def string(name):
                    v = record.get(name)
                    return v if isinstance(v, str) and v else None
                def flag(name):
                    v = record.get(name)
                    return v if isinstance(v, bool) else None
                value = record.get("ms_played")
                try:
                    ms = value if type(value) is int and 0 <= value <= 2**53-1 else max(0, min(int(float(value)), 2**53-1))
                except (ValueError, TypeError, OverflowError):
                    ms = 0
                core = (dt.isoformat(), string("spotify_track_uri"), title, string("master_metadata_album_artist_name"), string("master_metadata_album_album_name"), ms, flag("skipped"), flag("shuffle"), string("conn_country"))
                key = hashlib.sha256(json.dumps([*core, record.get("platform"), record.get("reason_start"), record.get("reason_end")], ensure_ascii=False).encode()).hexdigest()
                rows[key] = core
                accepted += 1
    return rows, excluded, accepted-len(rows)


def expected_stats(rows, zone, year="all"):
    days, months, years, countries = Counter(), Counter(), Counter(), Counter()
    heat = [[0]*24 for _ in range(7)]
    total = count = positive = skipped = known = 0
    tracks, artists = set(), set()
    tz = ZoneInfo(zone)
    for ts, uri, title, artist, album, ms, skip, shuffle, country in rows:
        dt = datetime.fromisoformat(ts).astimezone(tz)
        if year != "all" and dt.year != int(year):
            continue
        total += ms
        count += 1
        if skip is not None:
            known += 1
            skipped += skip
        if ms <= 0:
            continue
        positive += 1
        artist = artist or "Unknown artist"
        tracks.add(uri or (artist, title))
        artists.add(artist)
        days[dt.date().isoformat()] += ms
        months[dt.strftime("%Y-%m")] += ms
        years[str(dt.year)] += ms
        countries[country or "??"] += ms
        heat[dt.weekday()][dt.hour] += ms
    def series(values):
        return [dict(label=k, ms=v) for k,v in sorted(values.items())]
    return dict(events=count, positive_events=positive, total_ms=total, unique_tracks=len(tracks), unique_artists=len(artists), days=series(days), months=series(months), years=series(years), countries=series(countries), heat=heat, skip_rate=skipped/known if known else None)


def expected_rankings(rows, zone, year="all"):
    # Group integer counters independently, choose metadata once per identity
    # after observing every variant, and sort the entire catalog (not heap top-k).
    groups = {kind: {} for kind in ("artists", "tracks", "albums")}
    tz = ZoneInfo(zone)
    for ts, uri, title, artist, album, ms, *_ in rows:
        if ms <= 0 or (year != "all" and datetime.fromisoformat(ts).astimezone(tz).year != int(year)):
            continue
        artist, album = artist or "Unknown artist", album or "Unknown album"
        for kind, identity, name, credit in (("artists", artist, artist, None), ("tracks", uri or (artist, title), title, artist), ("albums", (artist, album), album, artist)):
            group = groups[kind].setdefault(identity, [0, 0, set()])
            group[0] += ms
            group[1] += 1
            group[2].add((name, credit))

    def utf16(value):
        return value.encode("utf-16-be", errors="surrogatepass")

    result = {"ms": {}, "plays": {}}
    for kind, groups_by_id in groups.items():
        catalog = []
        for identity, (ms, plays, metadata) in groups_by_id.items():
            name, artist = min(metadata, key=lambda pair: (utf16(pair[0]), utf16(pair[1] or "")))
            key = json.dumps(identity, ensure_ascii=False, separators=(",", ":")) if isinstance(identity, tuple) else identity
            catalog.append(dict(key=key, name=name, artist=artist, ms=ms, plays=plays))
        for metric in result:
            result[metric][kind] = sorted(catalog, key=lambda row: (-row[metric], utf16(row["name"]), utf16(row["key"])))[:100]
    return result


def require(condition, label):
    if not condition:
        raise ValueError("Validation failed: "+label)


def validate(path, *, compare_editions=False, check_backups=False):
    from app import main
    rows, excluded, duplicates = reference_rows(path)
    require(bool(rows), "no importable music records")
    old_db, old_mode = main.DB, main.MODE
    timings = {}
    try:
        with tempfile.TemporaryDirectory(prefix="music-archive-private-") as directory:
            main.DB = Path(directory)/"archive.sqlite3"
            main.MODE = "admin"
            raw = path.read_bytes()
            for name, count in (("initial", len(rows)), ("repeat", 0)):
                start = perf_counter()
                result = main.import_archive(raw, "history.zip")
                timings[name+"_ms"] = round((perf_counter()-start)*1000, 2)
                require(not result["warnings"] and result["plays"] == count and result["excluded"] == excluded, name+" import")
            del raw
            with closing(sqlite3.connect(main.DB)) as c:
                require(c.execute("PRAGMA integrity_check").fetchone()[0] == "ok", "SQLite integrity")
                require(c.execute("SELECT count(*) FROM plays").fetchone()[0] == len(rows), "row count")
                for row in c.execute("SELECT id,ts,uri,title,artist,album,ms,skipped,shuffle,country FROM plays"):
                    require(rows.get(row[0]) == row[1:], "stored row parity")
                require(not {"ip_addr","username","user_agent"}.intersection(r[1] for r in c.execute("PRAGMA table_info(plays)")), "private schema")
                require(c.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0] == 0, "checkpoint")
                require(c.execute("PRAGMA journal_mode=DELETE").fetchone()[0] == "delete", "journal mode")
            main.MODE = "prod"
            for zone in ("UTC", "Asia/Tokyo", "Europe/Paris"):
                expected = expected_stats(rows.values(), zone)
                years = expected["years"]
                for year in ("all", *([years[-1]["label"]] if years else [])):
                    reference = expected if year == "all" else expected_stats(rows.values(), zone, year)
                    start = perf_counter()
                    result = main._calculate_stats(year, zone, "both", "", "")
                    timings[zone+"/"+year+"_ms"] = round((perf_counter()-start)*1000, 2)
                    for field, value in reference.items():
                        require(result["common"][field] == value, "dashboard "+zone+"/"+field)
                    for metric, categories in expected_rankings(rows.values(), zone, year).items():
                        for category, ranking in categories.items():
                            require(result[metric][category] == ranking, "ranking "+zone+"/"+metric+"/"+category)
            summary = dict(events=len(rows), excluded=excluded, duplicates=duplicates, total_ms=sum(r[5] for r in rows.values()), timings=timings)
            if compare_editions:
                from scripts.validate_private_editions import compare_private_editions
                start = perf_counter()
                summary["edition_comparisons"] = compare_private_editions(path, len(rows), excluded, duplicates)
                timings["compare_editions_ms"] = round((perf_counter()-start)*1000, 2)
            if check_backups:
                from scripts.validate_private_backups import compare_private_backups
                summary["backups"] = compare_private_backups(path, main.DB, Path(directory)/"restored.sqlite3", len(rows), summary["total_ms"])
            return summary
    finally:
        main.DB, main.MODE = old_db, old_mode


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path)
    parser.add_argument("--show-summary", action="store_true", help="Print private aggregate counts and timings locally")
    parser.add_argument("--compare-editions", action="store_true", help="Compare actual DEV and PROD API responses locally (requires Node)")
    parser.add_argument("--check-backups", action="store_true", help="Reconcile disposable SQLite and DEV JSON/gzip roundtrips locally (requires Node)")
    args = parser.parse_args()
    try:
        result = validate(args.export, compare_editions=args.compare_editions, check_backups=args.check_backups)
    except Exception:
        # Exception text from parsing/SQLite may contain private values.
        parser.exit(1, "Private validation failed; inspect locally with a debugger. Do not publish private logs.\n")
    print("Private import, repeat import, row and dashboard reconciliation passed.")
    if args.compare_editions:
        print("Private DEV/PROD response reconciliation passed.")
    if args.check_backups:
        print("Private SQLite and DEV backup roundtrips passed.")
    if args.show_summary:
        print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    run()
