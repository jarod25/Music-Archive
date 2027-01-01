"""Offline owner-only ingestion; no HTTP administration endpoint is needed."""
import argparse
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from . import main
from .research_notes import NOTE_BYTES
from .dashboard_snapshot import prepare_snapshots
from .analysis_snapshot import prepare_analysis_snapshots

def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="*", type=Path, help="Spotify JSON/ZIP or Exportify CSV/ZIP")
    parser.add_argument("--db", type=Path, default=main.DB)
    parser.add_argument("--since", default="", metavar="YYYY-MM-DD", help="Earliest local playback end date to import (inclusive)")
    parser.add_argument("--until", default="", metavar="YYYY-MM-DD", help="Latest local playback end date to import (inclusive)")
    parser.add_argument("--tz", default="UTC", help="IANA time zone for import dates (default UTC)")
    parser.add_argument("--wrapped", action="append", default=[], metavar="YEAR=MINUTES")
    parser.add_argument("--playlist-labels", type=Path, help="JSON object mapping original filename stems to custom display names (null resets a label)")
    parser.add_argument("--wrapped-details", type=Path, help="JSON array of manually transcribed official annual top lists")
    parser.add_argument("--research-notes", type=Path, help="Explicitly public research annotations JSON; replaces existing annotations")
    parser.add_argument("--precompute-stats", action="store_true", help="Prepare optional read-only dashboard results after checkpointing; stop the public service first")
    parser.add_argument("--precompute-analysis", action="store_true", help="Prepare bounded default analysis results offline; stop the public service first")
    args = parser.parse_args()
    try:
        main.listening_import_range(args.since, args.until, args.tz)
    except ValueError as exc:
        parser.error(str(exc))
    main.MODE = "admin"
    main.DB = args.db
    with main.connect():
        pass
    for path in args.files:
        if path.stat().st_size > main.MAX_BYTES:
            parser.error(f"{path.name}: file exceeds 150 MiB; extract the ZIP first")
        print(json.dumps({"file": path.name, **main.import_archive(path.read_bytes(),path.name,since=args.since,until=args.until,tz=args.tz)},ensure_ascii=False))
    if args.wrapped:
        totals = {}
        for pair in args.wrapped:
            try:
                year, minutes = pair.split("=", 1)
                totals[year] = int(minutes)
            except ValueError:
                parser.error("Use --wrapped YEAR=MINUTES")
        main.save_wrapped(totals)
    if args.playlist_labels:
        try:
            main.set_playlist_labels(json.loads(args.playlist_labels.read_text(encoding="utf-8")))
        except (ValueError, OSError) as exc:
            parser.error(str(exc))
    if args.wrapped_details:
        try:
            main.store_wrapped_details(json.loads(args.wrapped_details.read_text(encoding="utf-8")))
        except (ValueError, OSError) as exc:
            parser.error(str(exc))
    if args.research_notes:
        try:
            if args.research_notes.stat().st_size > NOTE_BYTES:
                raise ValueError("Research annotations file exceeds 16 MiB.")
            main.store_research_notes(json.loads(args.research_notes.read_text(encoding="utf-8")))
        except (ValueError, OSError, RecursionError) as exc:
            parser.error(str(exc))
    # A clean SQLite file is mountable read-only, without WAL sidecars.
    with closing(sqlite3.connect(main.DB)) as conn:
        busy, _, _ = conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        if busy:
            parser.error("Database checkpoint is busy; stop other archive processes before publishing.")
        mode = conn.execute("PRAGMA journal_mode=DELETE").fetchone()[0]
        if mode.lower() != "delete":
            parser.error("Database journal mode is not DELETE; archive is not ready for read-only publication.")
    if args.precompute_stats:
        main.MODE = "prod"
        try:
            for path in prepare_snapshots(main.DB, main.app.version, main._calculate_stats,
                                          calculate_many=main._calculate_dashboard_stats):
                print("Dashboard snapshot ready:", path)
        except (OSError, ValueError) as exc:
            parser.error(str(exc))
        finally:
            main.MODE = "admin"
    if args.precompute_analysis:
        main.MODE = "prod"
        try:
            for path in prepare_analysis_snapshots(main.DB, main.app.version, main._calculate_analysis):
                print("Analysis snapshot ready:", path)
        except (OSError, ValueError, RecursionError) as exc:
            parser.error(str(exc))
        finally:
            main.MODE = "admin"
    print("Archive ready:", main.DB)

if __name__ == "__main__":
    run()
