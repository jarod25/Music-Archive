"""Local, single-user music analytics server."""
from __future__ import annotations

import csv
import hashlib
import heapq
import io
import json
import os
import sqlite3
import subprocess
import re
from threading import BoundedSemaphore, Lock
import zipfile
import zlib
from collections import Counter
from contextlib import contextmanager
from datetime import date, datetime, timezone
from itertools import islice
from operator import itemgetter
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from . import account_data
from .import_range import listening_import_range
from .engine import run_analysis, TIMEOUT_SECONDS
from .identity_resolution import build_wire, IdentityResolver, IDENTITY_KINDS, name_key, identity_entity_clause
from .owner_auth import load_owner_auth
from .owner_sessions import owner_gate
from .publication import publish_archive, restore_previous, refresh_public_snapshots, PublicationError
from .quality_history import quality_history_utc
from .result_cache import bounded_result_cache
from .dashboard_snapshot import load_snapshot, ZONES as DASHBOARD_ZONES, _signature as dashboard_signature
from .stats_calendar import LocalCalendar
from .analysis_key import analysis_params, planned_analysis_key
from .analysis_snapshot import load_analysis_snapshot
from .research_notes import empty_notes, validate_notes
from .research_paging import plan_page, project_page
from .collection_scope import collection_scope, ENTRY_PROJECTIONS, entry_projection_for
from .query_scope import history_bounds, available_years, intersect_dates, coarse_date_clause, entity_clause, local_hour_projection, coverage_scoped_queries

ROOT = Path(__file__).parent
DB = Path(os.getenv("MUSIC_ARCHIVE_DB", "data/archive.sqlite3"))
MAX_BYTES = 150 * 1024 * 1024
MODE = os.getenv("MUSIC_ARCHIVE_MODE", "prod")
if MODE not in ("prod", "admin"):
    raise RuntimeError("MUSIC_ARCHIVE_MODE must be prod or admin; dev is a static build")
# HTTP admin fails closed at startup. Offline CLI and tests can use the
# existing internal writable mode without starting an unauthenticated server.
OWNER_AUTH = load_owner_auth(os.getenv("MUSIC_ARCHIVE_ADMIN_ORIGIN"), os.getenv("MUSIC_ARCHIVE_ADMIN_HASH_FILE")) if MODE == "admin" else None
app = FastAPI(title="Music Archive", version="0.9.3", docs_url=None, redoc_url=None, openapi_url=None)
ANALYSIS_CONCURRENCY = int(os.getenv("MUSIC_ARCHIVE_ANALYSIS_SLOTS", "2"))
if not 1 <= ANALYSIS_CONCURRENCY <= 4:
    raise RuntimeError("MUSIC_ARCHIVE_ANALYSIS_SLOTS must be between 1 and 4")
ANALYSIS_SLOTS = BoundedSemaphore(ANALYSIS_CONCURRENCY)
OWNER_WRITES = Lock()
PUBLICATION_TARGET = os.getenv("MUSIC_ARCHIVE_PUBLICATION_DB")

def security_headers(response, path):
    response.headers["X-Content-Type-Options"] = "nosniff"
    # HTML form POSTs under no-referrer can carry Origin: null. Keep strict
    # origin validation and allow referrers only within the private origin.
    response.headers["Referrer-Policy"] = "same-origin" if OWNER_AUTH is not None else "no-referrer"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if MODE == "prod" or OWNER_AUTH is not None or path == "/" or path.startswith("/assets/"):
        response.headers["Content-Security-Policy"] = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://i.scdn.co; connect-src 'self'; worker-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'"
    if path.startswith("/api/") or OWNER_AUTH is not None:
        response.headers["Cache-Control"] = "no-store"
    if OWNER_AUTH is not None:
        response.headers["X-Robots-Tag"] = "noindex, nofollow"
    return response

@contextmanager
def computation_slot():
    if not ANALYSIS_SLOTS.acquire(blocking=False):
        raise HTTPException(503, "Archive is busy. Try again.", headers={"Retry-After": "1"})
    try:
        yield
    finally:
        ANALYSIS_SLOTS.release()

@app.middleware("http")
async def reject_cross_site(request: Request, call_next):
    path = request.url.path
    def reject(message, status):
        return security_headers(JSONResponse({"detail":message},status_code=status),path)
    if len(request.scope.get("query_string", b"")) > 65536:
        return reject("Request query too large.", 414)
    if OWNER_AUTH is not None:
        early = await owner_gate(request, OWNER_AUTH)
        if early is not None:
            return security_headers(early, path)
    if MODE == "prod":
        if request.method not in ("GET", "HEAD"):
            return reject("Read-only archive.",405)
        if path not in ("/", "/api/stats", "/api/playlists", "/api/wrapped", "/api/wrapped-details", "/api/analysis", "/api/research-notes", "/api/account-data") and not path.startswith("/assets/") and not re.fullmatch(r"/api/playlists/[0-9]+(?:/snapshots|/operations)?", path):
            return reject("Not found",404)
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin")
        if request.headers.get("sec-fetch-site") == "cross-site" or (origin is not None and origin != str(request.base_url).rstrip("/")):
            return reject("Cross-site writes are not allowed",403)
        if path != "/api/import":
            length = request.headers.get("content-length")
            if length and (not length.isdecimal() or len(length)>10 or int(length)>1024*1024):
                return reject("Request body too large.",413)
    owner_write = OWNER_AUTH is not None and request.method not in ("GET", "HEAD", "OPTIONS")
    if owner_write and not OWNER_WRITES.acquire(blocking=False):
        return reject("Another owner operation is in progress.", 409)
    try:
        # An atomic publication can happen while a public request has several
        # SQLite connections open. Reject successful mixed-generation results.
        track_revision = MODE == "prod" and path.startswith("/api/")
        before = _publication_revision() if track_revision else None
        response = await call_next(request)
        if track_revision and response.status_code < 300 and before != _publication_revision():
            response = reject("Archive updated during request. Retry.", 503)
            response.headers["Retry-After"] = "1"
        return security_headers(response,path)
    finally:
        if owner_write:
            OWNER_WRITES.release()


def _publication_revision():
    try:
        return _db_revision()
    except (HTTPException, OSError):
        return None


@app.exception_handler(Exception)
async def unexpected_error(request: Request, exc: Exception):
    return security_headers(JSONResponse({"detail": "Internal archive error."}, status_code=500), request.url.path)

@contextmanager
def connect():
    if MODE == "prod":
        if not DB.is_file():
            raise HTTPException(503, "Archive database is not initialized.")
        c = sqlite3.connect(DB.resolve().as_uri() + "?mode=ro", uri=True, timeout=30)
        c.row_factory = sqlite3.Row
        try:
            c.execute("PRAGMA query_only=ON")
            yield c
        finally:
            c.close()
        return
    DB.parent.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DB, timeout=30)
    c.row_factory = sqlite3.Row
    try:
        c.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS playlists(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
        CREATE TABLE IF NOT EXISTS entries(playlist_id INTEGER NOT NULL, position INTEGER NOT NULL, uri TEXT, title TEXT NOT NULL, artist TEXT, album TEXT, duration INTEGER, added TEXT, release_date TEXT, PRIMARY KEY(playlist_id,position));
        CREATE TABLE IF NOT EXISTS plays(id TEXT PRIMARY KEY, ts TEXT NOT NULL, uri TEXT, title TEXT NOT NULL, artist TEXT, album TEXT, ms INTEGER NOT NULL, skipped INTEGER, shuffle INTEGER, country TEXT);
        CREATE INDEX IF NOT EXISTS plays_ts ON plays(ts);
        CREATE INDEX IF NOT EXISTS plays_uri ON plays(uri);
        CREATE INDEX IF NOT EXISTS plays_artist_album ON plays(artist,album);
        CREATE TABLE IF NOT EXISTS wrapped(year INTEGER PRIMARY KEY, minutes INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS wrapped_details(year INTEGER PRIMARY KEY, details_json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS playlist_snapshots(playlist_id INTEGER NOT NULL, version INTEGER NOT NULL, observed_at TEXT, tracks_json TEXT NOT NULL, PRIMARY KEY(playlist_id,version));
        CREATE TABLE IF NOT EXISTS saved_albums(uri TEXT PRIMARY KEY, name TEXT, artist TEXT, added TEXT);
        CREATE TABLE IF NOT EXISTS research_notes(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS account_play_ids(id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS account_facts(key TEXT PRIMARY KEY, data TEXT NOT NULL);
        """)
        playlist_columns = {r[1] for r in c.execute("PRAGMA table_info(playlists)")}
        if "display_name" not in playlist_columns:
            try:
                c.execute("ALTER TABLE playlists ADD COLUMN display_name TEXT")
            except sqlite3.OperationalError as exc:
                if "duplicate column name" not in str(exc):
                    raise
        play_columns = {r[1] for r in c.execute("PRAGMA table_info(plays)")}
        if "platform" not in play_columns:
            try:
                c.execute("ALTER TABLE plays ADD COLUMN platform TEXT")
            except sqlite3.OperationalError as exc:
                if "duplicate column name" not in str(exc):
                    raise
        columns = {r[1] for r in c.execute("PRAGMA table_info(entries)")}
        for name in ("isrc", "album_uri", "artist_uris", "artwork"):
            if name not in columns:
                try:
                    c.execute(f"ALTER TABLE entries ADD COLUMN {name} TEXT")
                except sqlite3.OperationalError as exc:
                    if "duplicate column name" not in str(exc):
                        raise
        with c:
            yield c
    finally:
        c.close()

@app.get("/")
def home():
    from fastapi.responses import HTMLResponse
    html = (ROOT / "static/index.html").read_text(encoding="utf-8")
    if OWNER_AUTH is not None and MODE == "admin":
        html = html.replace('<meta name="referrer" content="no-referrer">', '<meta name="referrer" content="same-origin">')
        html = html.replace("</aside>", '<div class="owner-controls"><nav aria-label="Security sessions"><a href="/sessions" data-i18n="Security sessions">Security sessions</a></nav><form method="post" action="/logout"><button type="submit" data-i18n="Sign out">Sign out</button></form></div></aside>')
    return HTMLResponse(html.replace('<html lang="en">', f'<html lang="en" data-mode="{MODE}">'), headers={"Cache-Control": "no-store"})

app.mount("/assets", StaticFiles(directory=ROOT / "static"), name="assets")

def timestamp(value, *, fast=True):
    if not isinstance(value, str) or not re.match(r"^\d{4}-\d{2}-\d{2}", value):
        return None
    try:
        source = value.replace("Z", "+00:00")
        d = datetime.fromisoformat(source)
        # Keep datetime validation and the exact legacy fingerprint. Canonical
        # UTC strings need no second date allocation or ISO formatting pass.
        if (fast and d.tzinfo is timezone.utc and len(source) in (25, 32)
                and source[10] == "T" and source[13] == ":" and source[16] == ":"
                and source.endswith("+00:00")):
            if len(source) == 25 or (source[19] == "." and d.microsecond):
                return source
        if d.tzinfo is None:
            d = d.replace(tzinfo=timezone.utc)
        return d.astimezone(timezone.utc).isoformat()
    except (ValueError, OverflowError):
        return None

def public_timestamp(value, *, fast=True):
    if not value:
        return None
    instant = datetime.fromisoformat(value)
    # Imported SQLite rows are canonical UTC ISO strings. Keep parsing for
    # validation (including legacy databases), but avoid reformatting these
    # already formatted date/time components. All other forms use the exact
    # established datetime formatter.
    if fast and instant.tzinfo is timezone.utc and len(value) in (25, 32):
        if (value[4] == "-" and value[7] == "-" and value[10] == "T"
                and value[13] == ":" and value[16] == ":" and value.endswith("+00:00")):
            if len(value) == 25:
                return value[:19] + ".000Z"
            if value[19] == ".":
                return value[:23] + "Z"
    return instant.isoformat(timespec="milliseconds").replace("+00:00", "Z")

def utf16(value):
    return value.encode("utf-16-be", errors="surrogatepass")

def compact_top_rows(rows, rank_index):
    """Exact stable top 100 from a reiterable collection of compact rows."""
    key = lambda row: (-row[rank_index], utf16(row[1]), utf16(row[0]))
    if len(rows) < 4096:
        return heapq.nsmallest(100, rows, key=key)
    # Play counts often have dense ties; keep the original single pass
    # when the sample suggests that a numeric cutoff would not help.
    sample = [row[rank_index] for row in islice(rows, 256)]
    if sample.count(max(sample)) >= 128:
        return heapq.nsmallest(100, rows, key=key)
    # The 101st score determines whether any omitted row could tie at
    # the boundary. nlargest preserves input order among equal scores.
    leaders = heapq.nlargest(101, rows, key=itemgetter(rank_index))
    cutoff = leaders[99][rank_index]
    if leaders[100][rank_index] < cutoff:
        return sorted(leaders[:100], key=key)
    above = [row for row in leaders[:100] if row[rank_index] > cutoff]
    above.sort(key=key)
    # Only the numeric boundary needs the full collection revisited.
    # Include all cutoff ties and retain the original name/key ordering.
    ties = heapq.nsmallest(100 - len(above),
                           (row for row in rows if row[rank_index] == cutoff),
                           key=lambda row: (utf16(row[1]), utf16(row[0])))
    return above + ties


def num(value):
    if type(value) is int and 0 <= value <= 2**53 - 1:
        return value
    try:
        if not isinstance(value, (str, int, float)):
            return 0
        return max(0, min(int(float(value)), 2**53 - 1))
    except (ValueError, TypeError, OverflowError):
        return 0

def added_timestamp(value):
    ts = timestamp(value)
    return ts if ts and ts[:4] != "1970" else None

def import_saved_albums(c, raw):
    rows = csv.DictReader(io.StringIO(raw.decode("utf-8-sig")))
    def pick(r, *keys):
        return next((r.get(k) for k in keys if r.get(k)), None)
    if not rows.fieldnames or not any(k in rows.fieldnames for k in ("Album URI", "URI de l’album", "URI de l'album")):
        raise ValueError("Unrecognized album CSV")
    vals = []
    for r in rows:
        uri = pick(r, "Album URI", "URI de l’album", "URI de l'album")
        if uri:
            vals.append((uri, pick(r, "Album Name", "Nom de l'album"), pick(r, "Album Artist Name(s)", "Nom(s) de l'artiste de l'album"), added_timestamp(pick(r, "Added At", "Ajouté le"))))
    c.execute("DELETE FROM saved_albums")
    c.executemany("INSERT OR REPLACE INTO saved_albums VALUES (?,?,?,?)", vals)
    return len({v[0] for v in vals})

def safe_artwork(value):
    return value if value and re.fullmatch(r"https://i\.scdn\.co/image/[a-zA-Z0-9]+", value) else None

def snapshot_tracks(rows):
    return [dict(uri=r["uri"] or None,title=r["title"],artist=r["artist"] or None) for r in rows]

def snapshot_identity(t):
    return ("uri", t["uri"]) if t["uri"] else ("name", t["artist"] or "", t["title"])

def capture_snapshot(c, pid, tracks, observed_at):
    last = c.execute("SELECT version,tracks_json FROM playlist_snapshots WHERE playlist_id=? ORDER BY version DESC LIMIT 1", (pid,)).fetchone()
    if last:
        previous = json.loads(last["tracks_json"])
        if len(previous) == len(tracks) and all(snapshot_identity(a) == snapshot_identity(b) for a, b in zip(previous, tracks)):
            return
        del previous
    version = last["version"] + 1 if last else 1
    c.execute("INSERT INTO playlist_snapshots VALUES (?,?,?,?)", (pid, version, observed_at, json.dumps(tracks, ensure_ascii=False, separators=(",",":"))))

def import_csv(c, name, raw):
    rows = csv.reader(io.StringIO(raw.decode("utf-8-sig")))
    headings = next(rows, ())
    aliases = {
        "uri": ("Track URI", "URI du titre"),
        "title": ("Track Name", "Nom du titre"),
        "artist": ("Artist Name(s)", "Nom(s) de l'artiste"),
        "album": ("Album Name", "Nom de l'album"),
        "duration": ("Track Duration (ms)", "Duration (ms)", "Durée du titre (ms)"),
        "added": ("Added At", "Ajouté le"),
        "release_date": ("Album Release Date", "Date de sortie de l'album"),
        "isrc": ("ISRC",),
        "artwork": ("Album Image URL", "URL de l’image de l’album", "URL de l'image de l'album"),
        "album_uri": ("Album URI", "URI de l'album"),
        "artist_uris": ("Artist URI(s)", "URI(s) de l'artiste"),
    }
    # Resolve aliases once, preserving DictReader's last duplicate heading
    # and missing-cell semantics without allocating a dictionary per row.
    positions = {name: i for i, name in enumerate(headings)}
    if not any(a in positions for a in aliases["title"]):
        raise ValueError("Unrecognized Exportify CSV")
    columns = {key: tuple(positions[a] for a in names if a in positions) for key, names in aliases.items()}
    def get(row, indices):
        for i in indices:
            if i < len(row) and row[i]:
                return row[i]
        return None
    (uri_col, title_col, artist_col, album_col, duration_col, added_col, release_col,
     isrc_col, artwork_col, album_uri_col, artist_uris_col) = (columns[key] for key in (
        "uri", "title", "artist", "album", "duration", "added", "release_date",
        "isrc", "artwork", "album_uri", "artist_uris"))
    vals = []
    for row in rows:
        title, uri = get(row, title_col), get(row, uri_col)
        if not (title or uri):
            continue
        vals.append((len(vals), uri, title or "Unknown track", get(row, artist_col), get(row, album_col), num(get(row, duration_col)), added_timestamp(get(row, added_col)), get(row, release_col), get(row, isrc_col), get(row, album_uri_col), get(row, artist_uris_col), safe_artwork(get(row, artwork_col))))
    name = name[:250]
    existing = c.execute("SELECT id FROM playlists WHERE name=?", (name,)).fetchone()
    c.execute("INSERT OR IGNORE INTO playlists(name) VALUES (?)", (name,))
    pid = c.execute("SELECT id FROM playlists WHERE name=?", (name,)).fetchone()[0]
    if existing and not c.execute("SELECT 1 FROM playlist_snapshots WHERE playlist_id=?", (pid,)).fetchone():
        capture_snapshot(c, pid, snapshot_tracks(c.execute("SELECT uri,title,artist FROM entries WHERE playlist_id=? ORDER BY position",(pid,))), None)
    capture_snapshot(c, pid, [dict(uri=v[1],title=v[2],artist=v[3]) for v in vals], public_timestamp(datetime.now(timezone.utc).isoformat()))
    if existing:
        # Update only changed fields at each position; identity equality alone
        # is not enough because a reimport can enrich existing metadata.
        c.executemany("""INSERT INTO entries (playlist_id,position,uri,title,artist,album,duration,added,release_date,isrc,album_uri,artist_uris,artwork)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(playlist_id,position) DO UPDATE SET
            uri=excluded.uri,title=excluded.title,artist=excluded.artist,album=excluded.album,
            duration=excluded.duration,added=excluded.added,release_date=excluded.release_date,
            isrc=excluded.isrc,album_uri=excluded.album_uri,artist_uris=excluded.artist_uris,artwork=excluded.artwork
            WHERE entries.uri IS NOT excluded.uri OR entries.title IS NOT excluded.title
            OR entries.artist IS NOT excluded.artist OR entries.album IS NOT excluded.album
            OR entries.duration IS NOT excluded.duration OR entries.added IS NOT excluded.added
            OR entries.release_date IS NOT excluded.release_date OR entries.isrc IS NOT excluded.isrc
            OR entries.album_uri IS NOT excluded.album_uri OR entries.artist_uris IS NOT excluded.artist_uris
            OR entries.artwork IS NOT excluded.artwork""", ((pid, *v) for v in vals))
        c.execute("DELETE FROM entries WHERE playlist_id=? AND (position<0 OR position>=? OR typeof(position)!='integer')", (pid, len(vals)))
        return len(vals)
    c.execute("DELETE FROM entries WHERE playlist_id=?", (pid,))
    c.executemany("INSERT INTO entries (playlist_id,position,uri,title,artist,album,duration,added,release_date,isrc,album_uri,artist_uris,artwork) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", ((pid, *v) for v in vals))
    return len(vals)

def classify_platform(value):
    if not isinstance(value, str) or not value.strip():
        return None
    s = value.lower().strip()
    if re.match(r"^(web|browser)(?:[ _-]|$)", s) or re.search(r"\bweb player\b", s):
        return "web"
    for category, pattern in (
        ("tv", r"^(tv|smart tv|android tv|apple tv|tizen|webos)(?:[ _-]|$)"),
        ("android", r"^android(?:[ _-]|$)"),
        ("ios", r"^(ios|iphone|ipad)(?:[ _-]|$)"),
        ("windows", r"^(windows|win32|win64)(?:[ _-]|$)"),
        ("macos", r"^(osx|macos|mac os|darwin|macintosh)(?:[ _-]|$)"),
        ("linux", r"^linux(?:[ _-]|$)"),
        ("speaker", r"^(sonos|speaker|smart speaker|amazon echo)(?:[ _-]|$)"),
        ("console", r"^(playstation|ps4|ps5|xbox)(?:[ _-]|$)"),
    ):
        if re.match(pattern,s):
            return category
    return "other"

NATIVE_HISTORY_CHARS = 8 * 1024 * 1024


def iter_history_records(raw, *, native_limit=None):
    """Use bounded native parsing or stream top-level records with member rollback."""
    if native_limit is None:
        native_limit = NATIVE_HISTORY_CHARS
    # Keep compatibility with non-UTF-8 BOM/zero-prefixed JSON accepted by json.loads.
    if isinstance(raw, (bytes, bytearray)) and (b"\0" in raw[:4] or raw.startswith((b"\xff\xfe", b"\xfe\xff"))):
        data = json.loads(raw)
        if not isinstance(data, list):
            raise ValueError("Expected an Extended Streaming History JSON array")
        yield from data
        return
    source = raw if isinstance(raw, str) else raw.decode("utf-8-sig")
    if len(source) <= native_limit:
        data = json.loads(source)
        if not isinstance(data, list):
            raise ValueError("Expected an Extended Streaming History JSON array")
        yield from data
        return
    skip = re.compile(r"[ \t\r\n]*").match
    decode = json.JSONDecoder().raw_decode
    i = skip(source, 0).end()
    if i >= len(source) or source[i] != "[":
        raise ValueError("Expected an Extended Streaming History JSON array")
    i = skip(source, i + 1).end()
    if i < len(source) and source[i] == "]":
        i += 1
    else:
        while True:
            record, i = decode(source, i)
            yield record
            i = skip(source, i).end()
            if i >= len(source):
                raise ValueError("Incomplete JSON array")
            if source[i] == "]":
                i += 1
                break
            if source[i] != ",":
                raise ValueError("Invalid JSON array separator")
            i = skip(source, i + 1).end()
    if skip(source, i).end() != len(source):
        raise ValueError("Unexpected data after JSON array")


def _member_platform_classifier(*, bounded=True):
    # Device strings can contain private metadata. Retain only short values
    # for this member, never persist or log them. Keep the one-entry fast path
    # for long homogeneous runs and a small bounded cache for alternating devices.
    previous_platform = previous_category = None
    categories = {}
    def category(raw):
        nonlocal previous_platform, previous_category
        if not isinstance(raw, str):
            return None
        if len(raw) > 256:
            previous_platform = None
            return classify_platform(raw)
        if raw != previous_platform:
            if bounded and raw in categories:
                previous_category = categories[raw]
            else:
                previous_category = classify_platform(raw)
                if bounded and len(categories) < 128:
                    categories[raw] = previous_category
            previous_platform = raw
        return previous_category
    return category


def import_json(c, raw, *, reuse_metadata=True, in_range=None, import_summary=None):
    vals = []
    excluded = inserted = count = outside_range = 0
    recognized = False
    # Same JSONEncoder defaults as json.dumps(..., ensure_ascii=False):
    # preserve every legacy SHA including arbitrary nested platform/reason values.
    encode_identity = (json.JSONEncoder(ensure_ascii=False).encode if reuse_metadata else
                       lambda value: json.dumps(value, ensure_ascii=False))
    platform_category = _member_platform_classifier(bounded=reuse_metadata)
    def flush():
        nonlocal inserted
        before = c.total_changes
        c.executemany("INSERT OR IGNORE INTO plays (id,ts,uri,title,artist,album,ms,skipped,shuffle,country,platform) VALUES (?,?,?,?,?,?,?,?,?,?,?)", vals)
        new_rows = c.total_changes - before
        inserted += new_rows
        # A wholly new batch cannot contain a row that needs enrichment.
        # Mixed and duplicate batches retain the previous update semantics.
        if new_rows != len(vals):
            c.executemany("UPDATE plays SET platform=? WHERE id=? AND platform IS NULL", ((v[-1],v[0]) for v in vals if v[-1] is not None))
        vals.clear()
    for r in iter_history_records(raw):
        count += 1
        if not isinstance(r, dict):
            excluded += 1
            continue
        if "ts" in r and "ms_played" in r:
            recognized = True
        ts = timestamp(r.get("ts"))
        title = r.get("master_metadata_track_name")
        uri = r.get("spotify_track_uri")
        artist = r.get("master_metadata_album_artist_name")
        album = r.get("master_metadata_album_album_name")
        if not ts or not isinstance(title, str) or not title:
            excluded += 1
            continue
        if in_range is not None and not in_range(ts):
            outside_range += 1
            continue
        uri, artist, album = (x if isinstance(x, str) and x else None for x in (uri, artist, album))
        ms = num(r.get("ms_played"))
        sk, sh, country = r.get("skipped"), r.get("shuffle"), r.get("conn_country")
        sk = sk if isinstance(sk, bool) else None
        sh = sh if isinstance(sh, bool) else None
        country = country if isinstance(country, str) and country else None
        raw_platform = r.get("platform")
        key = hashlib.sha256(encode_identity([ts, uri, title, artist, album, ms, sk, sh, country, raw_platform, r.get("reason_start"), r.get("reason_end")]).encode()).hexdigest()
        category = platform_category(raw_platform)
        vals.append((key, ts, uri, title, artist, album, ms, sk, sh, country, category))
        if len(vals)>=2048:
            flush()
    if count and not recognized:
        raise ValueError("Unrecognized Extended Streaming History format")
    if vals:
        flush()
    if import_summary is not None:
        import_summary.update(outside_range=outside_range, duplicates=count-excluded-outside_range-inserted)
    return inserted, excluded

# Defer only known non-unique secondary indexes for a large initial load.
# The primary-key index remains active, so INSERT OR IGNORE keeps its exact
# deduplication semantics. DDL and imports share the outer transaction.
DEFER_HISTORY_INDEX_BYTES = 8 * 1024 * 1024
_HISTORY_SECONDARY_INDEXES = {
    "plays_ts": "CREATE INDEX plays_ts ON plays(ts)",
    "plays_uri": "CREATE INDEX plays_uri ON plays(uri)",
    "plays_artist_album": "CREATE INDEX plays_artist_album ON plays(artist,album)",
}


def _defer_empty_history_indexes(c):
    if c.execute("SELECT 1 FROM plays LIMIT 1").fetchone() is not None:
        return ()
    definitions = dict(c.execute("SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='plays'"))
    # Leave custom/legacy definitions intact; do not drop any unique index.
    if any(definitions.get(name) != sql for name, sql in _HISTORY_SECONDARY_INDEXES.items()):
        return ()
    for name in _HISTORY_SECONDARY_INDEXES:
        c.execute(f"DROP INDEX {name}")
    return tuple(_HISTORY_SECONDARY_INDEXES.values())


def import_archive(raw, filename, *, since="", until="", tz="UTC"):
    in_range = listening_import_range(since, until, tz)
    if len(raw) > MAX_BYTES:
        raise ValueError("File exceeds 150 MiB")
    result = dict(playlists=0, entries=0, saved_albums=0, plays=0, excluded=0, warnings=[])
    if in_range is not None:
        result["outside_range"] = 0
    deferred_indexes = ()
    def process(c, path, blob):
        nonlocal deferred_indexes
        name, ext = Path(path).stem, Path(path).suffix.lower()
        account_kind = account_data.kind_for(name) if ext == ".json" else None
        if ext == ".json" and not account_kind and len(blob) >= DEFER_HISTORY_INDEX_BYTES and not deferred_indexes:
            deferred_indexes = _defer_empty_history_indexes(c)
        c.execute("SAVEPOINT file_import")
        try:
            if ext == ".csv":
                if name.casefold() == "saved_albums":
                    result["saved_albums"] += import_saved_albums(c, blob)
                else:
                    result["entries"] += import_csv(c, name, blob)
                    if name.casefold() != "liked":
                        result["playlists"] += 1
            elif ext == ".json":
                if account_kind:
                    changes=account_data.import_member(c,name,json.loads(blob),timestamp,capture_snapshot,in_range=in_range)
                    for k,v in changes.items():
                        result[k]=result.get(k,0)+v
                else:
                    import_summary = {}
                    n, e = import_json(c, blob, in_range=in_range, import_summary=import_summary)
                    replaced=account_data.reconcile(c)
                    result["plays"] += n
                    result["excluded"] += e
                    result["duplicates"] = result.get("duplicates", 0) + import_summary["duplicates"]
                    if in_range is not None:
                        result["outside_range"] += import_summary["outside_range"]
                    if replaced:
                        result["account_replaced"]=result.get("account_replaced",0)+replaced
            else:
                raise ValueError("Unsupported format")
            c.execute("RELEASE file_import")
            return True
        except (ValueError, UnicodeError, TypeError, RecursionError, csv.Error, sqlite3.DataError, sqlite3.ProgrammingError) as e:
            c.execute("ROLLBACK TO file_import")
            c.execute("RELEASE file_import")
            result["warnings"].append(f"{name}: {e}")
            return False
    with connect() as c:
        c.execute("BEGIN")
        accepted = 0
        if filename.lower().endswith(".zip"):
            with zipfile.ZipFile(io.BytesIO(raw)) as z:
                items = [i for i in z.infolist() if not i.is_dir() and Path(i.filename).suffix.lower() in (".csv", ".json") and "__MACOSX" not in i.filename]
                if len(z.infolist()) > 10000 or len(items) > 1000 or sum(i.file_size for i in items) > MAX_BYTES * 4:
                    raise ValueError("Archive exceeds extraction limits")
                if any(i.file_size > MAX_BYTES for i in items):
                    raise ValueError("ZIP member exceeds 150 MiB; extract and split the file")
                for i in items:
                    if any(part.casefold()=="spotify account data" for part in Path(i.filename).parts[:-1]) and (Path(i.filename).suffix.lower()!=".json" or not account_data.kind_for(Path(i.filename).stem)):
                        result["account_ignored"]=result.get("account_ignored",0)+1
                        continue
                    # Release the previous decompressed member before allocating another.
                    blob = None
                    try:
                        if i.flag_bits & 1 or i.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                            raise ValueError("Unsupported or encrypted ZIP member")
                        with z.open(i) as member:
                            blob = member.read(i.file_size + 1)
                        if len(blob) != i.file_size:
                            raise ValueError("ZIP length mismatch")
                    except (ValueError, zipfile.BadZipFile, RuntimeError, NotImplementedError, EOFError, zlib.error) as exc:
                        result["warnings"].append(f"{Path(i.filename).name}: {exc}")
                        continue
                    accepted += process(c, i.filename, blob)
        else:
            accepted += process(c, filename, raw)
        if not accepted:
            raise ValueError("; ".join(result["warnings"]) or "No supported files")
        for sql in deferred_indexes:
            c.execute(sql)
    return result

@app.post("/api/import")
async def upload(request: Request, filename: str = "export.json", since: str = "", until: str = "", tz: str = "UTC"):
    # Reject invalid parameters before buffering a potentially large upload.
    try:
        listening_import_range(since, until, tz)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "File exceeds 150 MiB")
        raw.extend(chunk)
    try:
        # The request buffer is exclusively owned here and is never mutated again.
        return await run_in_threadpool(import_archive, raw, filename, since=since, until=until, tz=tz)
    except (ValueError, zipfile.BadZipFile, RuntimeError, NotImplementedError) as e:
        raise HTTPException(400, str(e)) from e

async def read_admin_json(request: Request):
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 1024 * 1024:
            raise HTTPException(413, "Request body too large.")
        raw.extend(chunk)
    try:
        return json.loads(raw)
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise HTTPException(400, "Invalid JSON request.") from exc


@app.get("/api/publication")
def publication_status():
    if OWNER_AUTH is None or MODE != "admin":
        raise HTTPException(404, "Not found")
    target = Path(PUBLICATION_TARGET) if PUBLICATION_TARGET else None
    return {"enabled": target is not None,
            "published": target is not None and target.is_file(),
            "previous_available": target is not None and target.with_name(target.name + ".previous").is_file()}


async def owner_publication_action(request, action):
    if OWNER_AUTH is None or MODE != "admin" or not PUBLICATION_TARGET:
        raise HTTPException(404, "Publication is not configured.")
    payload = await read_admin_json(request)
    if not isinstance(payload, dict) or set(payload) != {"confirm"} or payload["confirm"] is not True:
        raise HTTPException(400, "Explicit publication confirmation is required.")
    try:
        with computation_slot():
            return await run_in_threadpool(action, DB, Path(PUBLICATION_TARGET))
    except PublicationError as exc:
        raise HTTPException(409, str(exc)) from exc


@app.post("/api/publication")
async def publish_http(request: Request):
    return await owner_publication_action(request, publish_archive)


@app.post("/api/publication/restore")
async def restore_public_http(request: Request):
    return await owner_publication_action(request, restore_previous)


@app.post("/api/publication/precompute")
async def refresh_public_http(request: Request):
    return await owner_publication_action(request, refresh_public_snapshots)


@app.post("/api/wrapped")
async def save_wrapped_http(request: Request):
    return await run_in_threadpool(save_wrapped, await read_admin_json(request))


def save_wrapped(values: dict[str, int]):
    if not isinstance(values, dict) or any(not isinstance(y, str) or not y.isascii() or not y.isdigit() or len(y) != 4 or not 1 <= int(y) <= 9999 or type(v) is not int or not 0 <= v <= 600000 for y, v in values.items()):
        raise HTTPException(400, "Invalid year or minutes")
    with connect() as c:
        c.executemany("INSERT OR REPLACE INTO wrapped VALUES (?,?)", [(int(y), v) for y, v in values.items()])
    return {"ok": True}

@app.get("/api/wrapped")
def get_wrapped():
    with connect() as c:
        return [dict(r) for r in c.execute("SELECT * FROM wrapped ORDER BY year")]

def validate_wrapped_details(value):
    def fail():
        raise ValueError("Invalid official Wrapped details.")
    if not isinstance(value, dict) or type(value.get("year")) is not int or not 1<=value["year"]<=9999:
        fail()
    result={"year":value["year"]}
    def name(v):
        if not isinstance(v,str) or not v.strip() or len(v)>300 or re.search(r"[\x00-\x1f\x7f]",v):
            fail()
        return v.strip()
    for k in ("artists","tracks","albums"):
        rows=value.get(k)
        if rows is None:
            rows=[]
        if not isinstance(rows,list) or len(rows)>10:
            fail()
        result[k]=[]
        for row in rows:
            if not isinstance(row,dict):
                fail()
            artist=row.get("artist")
            result[k].append(dict(name=name(row.get("name")),artist=None if k=="artists" or artist is None or artist=="" else name(artist)))
    return result

def store_wrapped_details(values):
    if not isinstance(values,list):
        raise ValueError("Invalid official Wrapped details.")
    rows=[validate_wrapped_details(v) for v in values]
    if len({v["year"] for v in rows})!=len(rows):
        raise ValueError("Invalid official Wrapped details.")
    with connect() as c:
        c.executemany("INSERT OR REPLACE INTO wrapped_details VALUES (?,?)", [(v["year"],json.dumps(v,ensure_ascii=False)) for v in rows])

@app.post("/api/wrapped-details")
async def save_wrapped_details_http(request: Request):
    return await run_in_threadpool(save_wrapped_details, await read_admin_json(request))


def save_wrapped_details(value: dict):
    try:
        store_wrapped_details([value])
    except ValueError as exc:
        raise HTTPException(400,str(exc)) from exc
    return {"ok":True}

@app.get("/api/wrapped-details")
def get_wrapped_details():
    with connect() as c:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wrapped_details'").fetchone():
            return []
        return [json.loads(r["details_json"]) for r in c.execute("SELECT details_json FROM wrapped_details ORDER BY year")]

@app.get("/api/account-data")
def account_summary():
    with computation_slot(), connect() as c:
        return account_data.summary(c)


@app.get("/api/playlists/{pid}/operations")
def playlist_operations(pid: int, offset: int = 0):
    if not 1<=pid<=2**63-1 or not 0<=offset<=2**31-1:
        raise HTTPException(400,"Invalid playlist operations page")
    with computation_slot(), connect() as c:
        if not c.execute("SELECT 1 FROM playlists WHERE id=?",(pid,)).fetchone():
            raise HTTPException(404,"Playlist not found")
        history=account_data.playlist_operations(c,pid)
    counts={k:sum(len(x["items"]) if k!="update_list_attributes" else 1 for x in history if x["kind"]==k) for k in ("add","remove","update_list_attributes")}
    # Page by item rather than operation so bulk adds cannot overload the UI.
    total=0
    page=[]
    for x in reversed(history):
        for item in x["items"] or [None]:
            if offset<=total<offset+100:
                page.append(dict(ts=x["ts"],kind=x["kind"],item=item,attributes=x["attributes"]))
            total+=1
    return dict(counts=counts,total=total,offset=offset,rows=page)


@app.get("/api/playlists/{pid}/snapshots")
def playlist_snapshots(pid: int, a: str = "", b: str = "", mode: str = "added", q: str = "", offset: int = 0):
    if not 1<=pid<=2**63-1 or offset>2**63-1 or len(q)>500 or len(a)>12 or len(b)>12 or mode not in ("added","removed","reordered","shared","retained","absent","returned"):
        raise HTTPException(400, "Invalid snapshot comparison mode")
    params = dict(kind="snapshots",a=a,b=b,mode=mode,q=q,offset=offset)
    if MODE != "prod" or offset > 2**53-1:
        return _calculate_playlist_snapshots(pid, params)
    requested = max(0, offset)
    retention = mode in ("retained","absent","returned")
    public_size = 50 if retention else 100
    block_size = public_size * 4
    start = requested // block_size * block_size
    # An unaligned page crossing the block boundary needs an exact request.
    if requested - start + public_size > block_size:
        start, block_size = requested, public_size
    key = tuple(sorted(dict(params, pid=pid, offset=start, _page_size=block_size).items()))
    result = _cached_analysis(_db_revision(), key)
    page = result if retention else result.get("comparison")
    # Legacy databases and empty comparison histories have no page.
    if not page or page.get("page_size") != block_size:
        return result
    relative = requested - start
    projected = dict(page, offset=requested, page_size=public_size,
                     rows=page["rows"][relative:relative+public_size])
    return projected if retention else dict(result, comparison=projected)

def _calculate_playlist_snapshots(pid, params):
    if not ANALYSIS_SLOTS.acquire(blocking=False):
        raise HTTPException(503, "Archive is busy. Try again.", headers={"Retry-After": "1"})
    try:
        with connect() as c:
            if not c.execute("SELECT 1 FROM playlists WHERE id=?", (pid,)).fetchone():
                raise HTTPException(404, "Playlist not found")
            if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='playlist_snapshots'").fetchone():
                return {"versions":[],"comparison":None}
            versions = [dict(version=r["version"],observed_at=r["observed_at"],tracks=json.loads(r["tracks_json"])) for r in c.execute("SELECT version,observed_at,tracks_json FROM playlist_snapshots WHERE playlist_id=? ORDER BY version",(pid,))]
        return run_analysis(ROOT / "analysis-cli.mjs", params, [], snapshots=versions)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise HTTPException(503,"Analysis engine unavailable.") from exc
    finally:
        ANALYSIS_SLOTS.release()

def _analytics_source(history: bool = False, *, playlist_ids=None, fallback_all=False, include_entries=True, entry_projection=None):
    """Normalized local-only records, optionally scoped to exact collection IDs."""
    with connect() as c:
        ids = tuple(playlist_ids) if playlist_ids is not None else None
        where = "" if ids is None else " WHERE id IN (" + ",".join("?" for _ in ids) + ")" if ids else " WHERE 0"
        collections = {r["id"]: dict(r, tracks=[]) for r in c.execute("SELECT * FROM playlists" + where, ids or ())}
        if fallback_all and not collections:
            ids = None
            collections = {r["id"]: dict(r, tracks=[]) for r in c.execute("SELECT * FROM playlists")}
        if include_entries and collections:
            entry_where = "" if ids is None else " WHERE playlist_id IN (" + ",".join("?" for _ in collections) + ")"
            # Only audited reducers may request a fixed internal projection.
            # Older read-only archives may predate the artwork migration.
            fields = ENTRY_PROJECTIONS.get(entry_projection)
            if fields is not None:
                optional = {"artwork", "isrc", "album_uri"}.intersection(fields)
                available = {r[1] for r in c.execute("PRAGMA table_info(entries)")} if optional else set()
                columns = "playlist_id," + ",".join(
                    f"NULL AS {field}" if field in optional and field not in available else field
                    for field in fields)
            else:
                columns = "*"
            for r in c.execute(f"SELECT {columns} FROM entries" + entry_where + " ORDER BY playlist_id,position", tuple(collections) if ids is not None else ()):
                row = dict(r)
                if "added" in row:
                    row["added"] = public_timestamp(row["added"])
                collections[row.pop("playlist_id")]["tracks"].append(row)
        events = []
        if history:
            platform_column = "platform" if any(r[1]=="platform" for r in c.execute("PRAGMA table_info(plays)")) else "NULL AS platform"
            events = [dict(r) for r in c.execute(f"SELECT ts,uri,title,artist,album,ms,shuffle,{platform_column} FROM plays ORDER BY ts")]
        for e in events:
            e["ts"] = public_timestamp(e["ts"])
        return {"playlists": list(collections.values()), "events": events}

def store_research_notes(value):
    notes = validate_notes(value)
    with connect() as c:
        c.execute("INSERT OR REPLACE INTO research_notes(id,data) VALUES (1,?)", (json.dumps(notes,ensure_ascii=False,separators=(",",":")),))

@app.get("/api/research-notes")
def get_research_notes(section: str = "all"):
    if section not in ("all", "eras", "reviews", "classifications", "summary", "artist_aliases"):
        raise HTTPException(400, "Invalid research selection.")
    with connect() as c:
        row = c.execute("SELECT data FROM research_notes WHERE id=1").fetchone() if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='research_notes'").fetchone() else None
        notes = validate_notes(json.loads(row[0])) if row else empty_notes()
    if section == "all":
        return notes
    result = empty_notes()
    result["counts"] = {key: len(notes[key]) for key in ("eras", "reviews", "classifications")}
    if section != "summary":
        result[section] = notes.get(section, [])
    return result

@app.post("/api/artist-aliases")
async def save_artist_aliases(request: Request):
    if MODE != "admin" or OWNER_AUTH is None:
        raise HTTPException(404, "Not found")
    data = await read_admin_json(request)
    if not isinstance(data, dict) or set(data) != {"artist_aliases"}:
        raise HTTPException(400, "Invalid research annotations.")
    def save():
        try:
            store_research_notes({**get_research_notes(), "artist_aliases": data["artist_aliases"]})
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
    await run_in_threadpool(save)
    return {"ok": True}


@app.get("/api/analytics-source")
def analytics_source(history: bool = False):
    if MODE == "prod":
        raise HTTPException(404, "Not found")
    return _analytics_source(history)

def _db_revision():
    if not DB.is_file():
        raise HTTPException(503, "Archive database is not initialized.")
    s = DB.stat()
    return (str(DB.resolve()), s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)

@bounded_result_cache(maxsize=16, maxbytes=8 * 1024 * 1024, maxheapbytes=16 * 1024 * 1024)
def _cached_analysis(revision, key):
    params = dict(key)
    if params["kind"] == "snapshots":
        return _calculate_playlist_snapshots(params.pop("pid"), params)
    ready = load_analysis_snapshot(DB, app.version, revision, key)
    if ready is not None:
        return ready
    return _calculate_analysis(params)

CORE_HISTORY_KINDS = frozenset((
    "archaeology", "lifecycle", "concentration", "musical-profile", "history",
    "collection-listening", "time-machine", "musical-chaos", "classifications",
    "decades", "multi-artists",
))


def _uses_core_history(params):
    # The shared reducers in these modes only read ts, uri, title, artist, ms.
    # Album rankings and entity views still need album; quality and insights
    # still need their observation metadata. Unknown modes keep full rows.
    return (params["kind"] in CORE_HISTORY_KINDS
            or params["kind"] in ("entity", "ranking-history", "ranking-comparison")
            and params.get("type") in ("artists", "tracks"))


def _uses_album_history(params):
    # These reducers read album metadata, but neither shuffle nor platform.
    # Search can select a category different from the active filter.
    return (params["kind"] in ("search", "recap")
            or params["kind"] in ("entity", "ranking-history", "ranking-comparison")
            and params.get("type") == "albums")


# Fixed reducer contracts: never interpolate user-provided SQL column names.
POSITIVE_HISTORY_KINDS = frozenset((
    "history", "insights", "search", "decades", "collection-listening",
    "archaeology", "lifecycle", "concentration", "musical-chaos", "classifications",
))


def _history_row_layout(c, params, narrow=True):
    kind, type_ = params["kind"], params.get("type")
    mode = params.get("mode")
    if narrow:
        if kind == "decades":
            return "ts,uri,ms", "date-uri"
        if kind == "concentration" and mode in (None, "", "tracks"):
            # URI-backed identities do not use the exported names. Preserve
            # both names for URI-less identities, including legacy empty URIs.
            return ("ts,uri,CASE WHEN uri IS NULL OR uri='' THEN title END,"
                    "CASE WHEN uri IS NULL OR uri='' THEN artist END,ms"), "core"
        if kind == "multi-artists" or kind in ("ranking-history", "ranking-comparison") and type_ == "artists":
            return "ts,artist,ms", "date-artist"
        if (kind in ("concentration", "lifecycle") and mode == "artists"
                or kind == "archaeology" and type_ == "artists"
                or kind == "musical-profile" and (mode == "dna" or (mode in ("", None, "eras") and type_ in ("transitions", "drift")))):
            # These reducers still use URI to exclude non-music observations.
            return "ts,uri,artist,ms", "artist-music"
    if _uses_core_history(params):
        return "ts,uri,title,artist,ms", "core"
    if _uses_album_history(params):
        return "ts,uri,title,artist,album,ms", "album"
    column = "platform" if any(r[1]=="platform" for r in c.execute("PRAGMA table_info(plays)")) else "NULL AS platform"
    if narrow and kind == "quality":
        return f"ts,uri,artist,album,ms,shuffle,{column}", "quality"
    if narrow and kind == "insights":
        return f"ts,uri,title,artist,ms,shuffle,{column}", "insights"
    return f"ts,uri,title,artist,album,ms,shuffle,{column}", True


def _identity_wire(c):
    """Derive from the same archive revision, never rewrite raw metadata."""
    columns = {r[1] for r in c.execute("PRAGMA table_info(entries)")}
    if not {"artist_uris", "album_uri"}.intersection(columns):
        return None
    artist = "artist_uris" if "artist_uris" in columns else "NULL"
    album = "album_uri" if "album_uri" in columns else "NULL"
    # Only evidence rows, not every playlist entry; keep the no-ID legacy path cheap.
    aliases = []
    if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='research_notes'").fetchone():
        row = c.execute("SELECT json_extract(data, '$.artist_aliases') FROM research_notes WHERE id=1").fetchone()
        if row and row[0]:
            aliases = json.loads(row[0])
    try:
        wire = build_wire(c.execute(f"SELECT uri,artist,album,{artist},{album} FROM entries WHERE {artist} IS NOT NULL OR {album} IS NOT NULL"), aliases)
    except ValueError as exc:
        raise HTTPException(503, str(exc)) from exc
    return wire if wire["links"] else None


def _calculate_analysis(params, *, narrow_history=True, normalized_clock=True, stream_profiles=True, quality_native=True, seal_rankings=True, narrow_collections=True):
    kind = params["kind"]
    if kind == "identity-audit":
        # One consistent read snapshot. Stream only the evidence needed, never
        # materialize collections or duplicate the entire history in memory.
        with computation_slot(), connect() as c:
            c.execute("BEGIN")
            columns = {r[1] for r in c.execute("PRAGMA table_info(entries)")}
            artist = "artist_uris" if "artist_uris" in columns else "NULL"
            album = "album_uri" if "album_uri" in columns else "NULL"
            def evidence():
                for r in c.execute(f"SELECT uri,artist,album,{artist},{album} FROM entries"):
                    yield (True, *r)
                for r in c.execute("SELECT uri,artist,album,ms FROM plays WHERE ms>0"):
                    yield (False, *r)
            return run_analysis(ROOT / "analysis-cli.mjs", params, [], evidence(), packed="identity-audit")
    needs_history = kind in ("history", "entity", "ranking-comparison", "ranking-history", "search", "recap", "decades", "insights", "multi-artists", "quality", "collection-listening", "archaeology", "time-machine", "musical-profile", "lifecycle", "concentration") or kind == "musical-chaos" and params["mode"] == "listening" or kind == "classifications" and params["mode"] != "playlist"
    needs_library = kind in ("library", "compare", "similar", "history", "search", "decades", "quality", "collection-listening", "genealogy", "track-candidates", "musical-chaos", "playlist-diversity") or kind == "classifications" and params["mode"] == "playlist"
    if kind == "history" and not params["id"]:
        needs_library = False
    if kind == "search":
        if params["type"] == "playlists" and not params["entity"]:
            needs_history = False
        if not params["q"] and not params["entity"]:
            needs_history = needs_library = False
    if kind == "entity" and params["type"] not in ("artists", "tracks", "albums"):
        raise HTTPException(400, "Invalid analysis request")
    with computation_slot():
        if kind == "classifications":
            params = dict(params, research_notes=get_research_notes("classifications"))
        ids, fallback, entries = collection_scope(params)
        projection = entry_projection_for(params) if narrow_collections else None
        collections = _analytics_source(False, playlist_ids=ids, fallback_all=fallback, include_entries=entries, entry_projection=projection)["playlists"] if needs_library else []
        if not needs_history:
            wire = None
            if kind in IDENTITY_KINDS:
                with connect() as c:
                    c.execute("BEGIN")
                    wire = _identity_wire(c)
            return run_analysis(ROOT / "analysis-cli.mjs", params, collections, identity_wire=wire)
        with connect() as c:
            if kind in IDENTITY_KINDS:
                c.execute("BEGIN")
                wire = _identity_wire(c)
            else:
                wire = None
            profile_stream_safe = ranking_stream_safe = False
            wants_profile = kind == "musical-profile" and stream_profiles
            wants_ranking = seal_rankings and (kind == "multi-artists" or kind == "ranking-history"
                              and params.get("scope", "top") == "top" and not params.get("q") and not params.get("entity"))
            if normalized_clock and (wants_profile or wants_ranking):
                # The indexed bounds and streamed rows must share a read snapshot.
                if not c.in_transaction:
                    c.execute("BEGIN")
                first, last = history_bounds(c)
                safe_years = bool(first and last and first >= "1970-01-01" and last < "9998-01-01")
                profile_stream_safe = wants_profile and safe_years
                ranking_stream_safe = wants_ranking and safe_years
            columns, packed = _history_row_layout(c, params, narrow_history)
            if wire and packed == "date-artist":
                columns, packed = "ts,uri,artist,ms", "artist-music"
            quality_zone = params.get("tz") or "UTC"
            quality_samples = quality_zone in ("Asia/Tokyo", "Europe/Paris")
            if quality_native and packed == "quality" and quality_samples:
                # Avoid an unnecessary partial scan of obviously out-of-range
                # archives. The row-level checks still validate every sample.
                first, last = history_bounds(c)
                quality_samples = first is None or ("1970-01-01" <= first and last < "2027-01-01")
            if quality_native and packed == "quality" and (quality_zone == "UTC" or quality_samples):
                # All quality counts and lexical UTC coverage are order-independent.
                # A table scan avoids an unnecessary timestamp-index traversal.
                cursor = c.cursor()
                cursor.row_factory = None
                try:
                    history = quality_history_utc(cursor.execute(f"SELECT {columns} FROM plays"),
                                                  public_timestamp, timeout=TIMEOUT_SECONDS,
                                                  sample_hours=quality_samples)
                finally:
                    cursor.close()
                if history is not None:
                    if quality_zone == "UTC":
                        result = run_analysis(ROOT / "analysis-cli.mjs", params, collections)
                        return {**result, **history}
                    counts, stamps = history
                    # Keep local calendar conversion in the exact shared JS runtime.
                    # Only coverage depends on these representative music rows.
                    result = run_analysis(ROOT / "analysis-cli.mjs", params, collections,
                                          ((stamp, None, 0) for stamp in stamps), packed="date-uri",
                                          normalized_timestamps=normalized_clock)
                    result["history"].update(counts)
                    return result
            clause, args = "", ()
            if kind == "entity":
                clause, args = identity_entity_clause(wire, params["type"], params["entity"])
            elif kind in ("decades", "history", "insights"):
                # Decades need only the requested range; chronological views still
                # need all earlier events for discoveries and repeat context.
                try:
                    lo = date.fromisoformat(params["start_a"]) if kind == "decades" else None
                    hi = date.fromisoformat(params["end_a"] if kind == "decades" else params["until"])
                    clause, args = coarse_date_clause(lo, hi, params["tz"] == "UTC")
                except ValueError:
                    pass  # The shared analytics engine validates the request.
            # Zero-duration observations are meaningful for coverage, quality,
            # time-machine and profile reducers; never filter those families.
            if narrow_history and kind in POSITIVE_HISTORY_KINDS:
                clause += " AND ms>0" if clause else " WHERE ms>0"
            queries = [(clause, args)]
            if MODE == "prod" and kind in ("recap", "ranking-comparison"):
                # Keep bounds and every range on the same SQLite snapshot.
                if not c.in_transaction:
                    c.execute("BEGIN")
                queries = coverage_scoped_queries(c, params, clause, args)
            cursor = c.cursor()
            cursor.row_factory = None  # The packed bridge only uses positional values.
            def normalized_events():
                for where, values in queries:
                    for r in cursor.execute(f"SELECT {columns} FROM plays{where} ORDER BY ts", values):
                        yield (public_timestamp(r[0]), *r[1:])
            try:
                return run_analysis(ROOT / "analysis-cli.mjs", params, collections, normalized_events(), ordered=True, packed=packed,
                                    normalized_timestamps=normalized_clock, profile_stream_safe=profile_stream_safe,
                                    ranking_stream_safe=ranking_stream_safe, identity_wire=wire)
            finally:
                cursor.close()



@app.get("/api/analysis")
def aggregate_analysis(kind: str, year: str = "all", tz: str = "UTC", until: str = "", since: str = "", id: str = "", a: str = "", b: str = "", mode: str = "", q: str = "", offset: int = 0, type: str = "", entity: str = "", metric: str = "ms", limit: int | None = None, start_a: str = "", end_a: str = "", start_b: str = "", end_b: str = "", from_year: str = "", to_year: str = "", sort: str = "best", scope: str = "top", selected: str = ""):
    if kind not in ("identity-audit", "library", "compare", "similar", "history", "entity", "ranking-comparison", "ranking-history", "search", "recap", "decades", "insights", "multi-artists", "quality", "collection-listening", "genealogy", "track-candidates", "archaeology", "time-machine", "musical-profile", "musical-chaos", "classifications", "lifecycle", "concentration", "playlist-diversity") or len(q)>500 or len(entity)>2000 or len(tz)>100 or len(selected)>12000:
        raise HTTPException(400, "Invalid analysis request")
    if any(len(value) > bound for value, bound in ((year,4),(until,10),(since,10),(id,32),(a,32),(b,32),(mode,16),(type,16),(metric,5),(start_a,10),(end_a,10),(start_b,10),(end_b,10),(from_year,4),(to_year,4),(sort,16),(scope,16))) or abs(offset)>2**53-1 or (limit is not None and abs(limit)>10000):
        raise HTTPException(400, "Invalid analysis request")
    try:
        params = analysis_params(kind, year=year, tz=tz, until=until, since=since, id=id, a=a, b=b, mode=mode, q=q, offset=offset, type=type, entity=entity, metric=metric, limit=limit, start_a=start_a, end_a=end_a, start_b=start_b, end_b=end_b, from_year=from_year, to_year=to_year, sort=sort, scope=scope, selected=selected)
        if MODE == "prod":
            key, plan = planned_analysis_key(params)
            result = _cached_analysis(_db_revision(), key)
            return project_page(result, plan) if plan else result
        return _calculate_analysis(params)
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(503, "Analysis timed out.") from exc
    except OSError as exc:
        raise HTTPException(503, "Analysis engine unavailable.") from exc

def set_playlist_labels(labels):
    """Owner-only offline metadata update. Source names remain immutable."""
    if not isinstance(labels, dict):
        raise ValueError("Expected a JSON object of source names and labels")
    with connect() as c:
        for source, label in labels.items():
            if not isinstance(source, str) or (label is not None and (not isinstance(label, str) or len(label.strip()) > 250 or re.search(r"[\x00-\x1f\x7f]", label))):
                raise ValueError("Invalid playlist name.")
            if c.execute("UPDATE playlists SET display_name=? WHERE name=?", (label.strip() or None if label is not None else None, source)).rowcount != 1:
                raise ValueError(f"Unknown playlist source: {source}")

@app.get("/api/playlists")
def playlists():
    if MODE == "prod":
        return _cached_playlists(_db_revision())
    return _calculate_playlists()

@bounded_result_cache(maxsize=2, maxbytes=2 * 1024 * 1024, maxheapbytes=4 * 1024 * 1024)
def _cached_playlists(revision):
    return _calculate_playlists()

def _calculate_playlists():
    with computation_slot(), connect() as c:
        rows = [dict(r) for r in c.execute("SELECT p.*,count(e.position) tracks,coalesce(sum(e.duration),0) duration,min(e.added) first_added FROM playlists p LEFT JOIN entries e ON e.playlist_id=p.id GROUP BY p.id ORDER BY tracks DESC,p.name")]
        same_content = playlist_content_groups(c, rows)
        for r in rows:
            r["first_added"] = public_timestamp(r["first_added"])
            r["kind"] = "liked" if r["name"].casefold() == "liked" else "playlist"
            r["same_content"] = same_content[r["id"]]
        return rows


def playlist_content_groups(c, rows):
    """Group exact nonempty identity sets, preserving catalogue order."""
    members = {r["id"]: set() for r in rows}
    cursor = c.cursor()
    cursor.row_factory = None
    try:
        for pid, uri, title, artist in cursor.execute("SELECT playlist_id,uri,title,artist FROM entries"):
            members[pid].add(uri or json.dumps([title, artist], ensure_ascii=False))
    finally:
        cursor.close()
    groups = {}
    # Release each mutable set as it is frozen; don't retain two complete
    # collections of membership sets or reconstruct the keys during lookup.
    for r in rows:
        pid = r["id"]
        items = members.pop(pid)
        if items:
            groups.setdefault(frozenset(items), []).append(pid)
    names = {r["id"]: r["name"] for r in rows}
    result = {pid: [] for pid in names}
    for group in groups.values():
        if len(group) > 1:
            for pid in group:
                result[pid] = [names[i] for i in group if i != pid]
    return result

def _playlist_growth(c, pid):
    return [dict(r) for r in c.execute("SELECT substr(added,1,7) month,count(*) count FROM entries WHERE playlist_id=? AND added IS NOT NULL AND substr(added,1,4)!='1970' GROUP BY month ORDER BY month", (pid,))]


def _playlist_summary(c, pid):
    total = c.execute("SELECT count(*) FROM entries WHERE playlist_id=?", (pid,)).fetchone()[0]
    return total, _playlist_growth(c, pid)


@bounded_result_cache(maxsize=16, maxbytes=128 * 1024, maxheapbytes=1024 * 1024)
def _cached_playlist_summary(revision, pid):
    # Caller already holds a computation slot. No nested slot acquisition.
    with connect() as c:
        return _playlist_summary(c, pid)


@app.get("/api/playlists/{pid}")
def playlist(pid: int, q: str = "", limit: int = 100, offset: int = 0):
    if len(q)>500 or not 1<=pid<=2**63-1 or offset>2**63-1:
        raise HTTPException(400, "Invalid playlist request")
    limit, offset = max(1, min(500, limit)), max(0, offset)
    with computation_slot(), connect() as c:
        p = c.execute("SELECT * FROM playlists WHERE id=?", (pid,)).fetchone()
        if not p:
            raise HTTPException(404, "Playlist not found")
        args = (pid,)
        clause = "playlist_id=?"
        if q:
            needle = q.lower()
            c.create_function("contains_text", 1, lambda value: int(needle in (value or "").lower()), deterministic=True)
            clause += " AND contains_text(title || ' ' || coalesce(artist, ''))"
        tracks = [dict(r) for r in c.execute(f"SELECT * FROM entries WHERE {clause} ORDER BY position LIMIT ? OFFSET ?", (*args, limit, offset))]
        for row in tracks:
            row["added"] = public_timestamp(row["added"])
        if MODE == "prod":
            total, growth = _cached_playlist_summary(_db_revision(), pid)
            if q:
                total = c.execute(f"SELECT count(*) FROM entries WHERE {clause}", args).fetchone()[0]
        else:
            # Keep the writable admin path uncached and avoid an extra count
            # for filtered requests.
            total = c.execute(f"SELECT count(*) FROM entries WHERE {clause}", args).fetchone()[0]
            growth = _playlist_growth(c, pid)
        return dict(playlist=dict(p), tracks=tracks, total=total, growth=growth)

@app.get("/api/stats")
def stats(year: str = "all", tz: str = "UTC", metric: str = "ms", until: str = "", since: str = ""):
    if len(tz)>100 or len(year)>4 or len(metric)>5 or len(since)>10 or len(until)>10:
        raise HTTPException(400, "Invalid statistics request")
    if metric not in ("ms", "plays"):
        raise HTTPException(400, "Invalid metric")
    if MODE == "prod":
        result = _cached_stats(_db_revision(), year, tz, until, since)
        return {**result["common"], **result[metric]}
    return _calculate_stats(year, tz, metric, until, since)

@bounded_result_cache(maxsize=12, maxbytes=4 * 1024 * 1024, maxheapbytes=8 * 1024 * 1024, compact_json=True)
def _cached_stats(revision, year, tz, until, since):
    # Only small top lists and common output are retained, never the identity maps.
    if year == "all" and not until and not since:
        ready = load_snapshot(DB, tz, app.version, revision)
        if ready is not None:
            return ready
        if tz in DASHBOARD_ZONES:
            for source_zone in DASHBOARD_ZONES:
                if source_zone == tz:
                    continue
                base = _cached_stats.peek(revision, "all", source_zone, "", "")
                if base is None:
                    base = load_snapshot(DB, source_zone, app.version, revision)
                if base is not None:
                    result = _calculate_dashboard_zone_from_cached(revision, tz, base)
                    if result is not None:
                        return result
                    break
    return _calculate_stats(year, tz, "both", until, since)


def _calculate_dashboard_zone_from_cached(revision, tz, base):
    """Reuse only published full-history, same-revision rankings.
    
    No second retained identity map; a narrow calendar-only scan supplies
    all timezone-dependent fields. A live writer or changed file disallows
    reuse. The caller owns the target cache miss.
    """
    if MODE != "prod" or tz not in DASHBOARD_ZONES:
        return None
    with computation_slot(), connect() as c:
        signature = dashboard_signature(DB)
        if signature is None or tuple(signature) != tuple(revision[1:]) or str(DB.resolve()) != revision[0]:
            return None
        c.execute("BEGIN")
        calendar = LocalCalendar(ZoneInfo(tz))
        bounds = history_bounds(c)
        years = sorted(available_years(c, calendar.zone, bounds[0]), key=int)
        cursor = c.cursor()
        cursor.row_factory = None
        try:
            for ts, ms in cursor.execute("SELECT ts,ms FROM plays"):
                calendar.add(ts, ms)
        finally:
            cursor.close()
        if dashboard_signature(DB) != signature:
            return None
        common = {**base["common"], **calendar.fields(), "available_years": years}
        return dict(common=common, ms=base["ms"], plays=base["plays"])

def library_counts(c):
    # FILTER excludes irrelevant rows before each DISTINCT operation, unlike
    # CASE which feeds redundant NULLs into the distinct temporary structures.
    # Preserve exact prefix matching and count every membership.
    return c.execute("""SELECT count(DISTINCT uri) FILTER (WHERE substr(uri,1,14)='spotify:track:'),
        count(DISTINCT uri) FILTER (WHERE substr(uri,1,14)='spotify:local:'),
        count(*) FROM entries""").fetchone()


def _calculate_dashboard_stats(zones):
    """Owner-only preparation: one full scan, one identity aggregation."""
    zones = tuple(zones)
    if not zones:
        return {}
    extra = tuple(z for z in zones if z != "UTC")
    if not extra:
        return {"UTC": _calculate_stats("all", "UTC", "both", "", "")}
    results = _calculate_stats("all", "UTC", "both", "", "", extra_zones=extra)
    return {z: results[z] for z in zones}


def _calculate_stats(year, tz, metric, until, since, *, calendar_refs=True, compact_identities=True, calendar_rollup=True, extra_zones=(), fixed_identity_metadata=True):
    if extra_zones and (year, tz, metric, until, since) != ("all", "UTC", "both", "", ""):
        raise ValueError("Shared calendars require unfiltered UTC statistics")
    extra_calendars = tuple(LocalCalendar(ZoneInfo(z)) for z in extra_zones)
    calendar_rollup = calendar_refs and calendar_rollup
    try:
        zone = ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(400, "Invalid timezone")
    if year != "all" and (not year.isascii() or not year.isdigit() or len(year) > 4 or not 1 <= int(year) <= 9999):
        raise HTTPException(400, "Invalid year")
    try:
        cutoff = date.fromisoformat(until) if until else None
    except ValueError:
        raise HTTPException(400, "Invalid cutoff")
    try:
        lower = date.fromisoformat(since) if since else None
        if since and lower.isoformat() != since or until and cutoff.isoformat() != until or lower and cutoff and lower > cutoff:
            raise ValueError("Invalid date range")
    except ValueError:
        raise HTTPException(400, "Invalid start date")
    if metric not in ("ms", "plays", "both"):
        raise HTTPException(400, "Invalid metric")
    with computation_slot(), connect() as c:
        # One consistent read snapshot for metadata evidence and history.
        c.execute("BEGIN")
        wire = _identity_wire(c)
        resolver = IdentityResolver(wire) if wire else None
        wrapped = [dict(r) for r in c.execute("SELECT * FROM wrapped ORDER BY year")]
        artists, tracks, albums = {}, {}, {}
        days, months, years, weeks, countries = (Counter() for _ in range(5))
        # Private mutable counters avoid four hash-table updates per positive
        # row, preserving each accumulator's original addition order.
        def counter(mapping, key):
            value = mapping.get(key)
            if value is None:
                value = mapping[key] = [0]
            return value
        bounds = history_bounds(c)
        all_years = available_years(c, zone, bounds[0])
        selection_start, selection_end = intersect_dates(year, lower, cutoff)
        clause, args = coarse_date_clause(selection_start, selection_end, tz=="UTC")
        start_day = selection_start.isoformat() if selection_start else ""
        end_day = selection_end.isoformat() if selection_end else ""
        total = events = skips = skip_known = positive = 0
        heat = [[0] * 24 for _ in range(7)]
        def add_legacy(d, key, name, ms, artist=None):
            x = d.get(key)
            if x is None:
                x = d[key] = dict(key=json.dumps(key, ensure_ascii=False, separators=(",", ":")) if isinstance(key, tuple) else key, name=name, artist=artist, ms=0, plays=0)
            if (name != x["name"] or artist != x["artist"]) and (utf16(name), utf16(artist or "")) < (utf16(x["name"]), utf16(x["artist"] or "")):
                x["name"], x["artist"] = name, artist
            x["ms"] += ms
            x["plays"] += 1
        def add_compact(d, key, name, ms, artist=None):
            # Keep positional accumulators privately; construct public mappings
            # only for the small result prefix. The first observation already
            # supplies the canonical metadata and initial counters.
            x = d.get(key)
            if x is None:
                d[key] = [json.dumps(key, ensure_ascii=False, separators=(",", ":")) if isinstance(key, tuple) else key, name, artist, ms, 1]
                return
            if (name != x[1] or artist != x[2]) and (utf16(name), utf16(artist or "")) < (utf16(x[1]), utf16(x[2] or "")):
                x[1], x[2] = name, artist
            x[3] += ms
            x[4] += 1
        add = add_compact if compact_identities else add_legacy
        fixed_metadata = compact_identities and fixed_identity_metadata
        project_local = local_hour_projection(zone) if tz != "UTC" else None
        day_cache = {}
        previous_day = previous_year = previous_clock = None
        # Every aggregate here is order-independent (including deterministic tie breaks).
        # Let SQLite choose a table scan for full history and an index for date ranges.
        cursor = c.cursor()
        cursor.row_factory = None  # No named lookups in the hot aggregation loop.
        for ts, uri, title, artist, album, ms, skipped, country in cursor.execute("SELECT ts,uri,title,artist,album,ms,skipped,country FROM plays"+clause, args):
            if extra_calendars:
                for calendar in extra_calendars:
                    calendar.add(ts, ms)
            if tz == "UTC":
                day, hour = ts[:10], int(ts[11:13])
            else:
                day, hour = project_local(ts)
            if (start_day and day < start_day) or (end_day and day > end_day):
                continue
            if day != previous_day:
                previous_day, previous_year, previous_clock = day, str(int(day[:4])), None
            y = previous_year
            total += ms
            events += 1
            if skipped is not None:
                skip_known += 1
                skips += skipped
            if ms <= 0:
                continue
            positive += 1
            if resolver is not None:
                artist_key, artist, album_key, album = resolver.resolve(uri, artist, album)
                add(artists, artist_key, artist, ms)
                add(tracks, uri or (artist, title), title, ms, artist)
                add(albums, album_key, album, ms, artist)
            elif fixed_metadata:
                artist, album = artist or "Unknown artist", album or "Unknown album"
                # Artist and album keys already determine every metadata field.
                # Only a track URI can acquire different names/artist metadata.
                artist_key = name_key(artist)
                item = artists.get(artist_key)
                if item is None:
                    artists[artist_key] = [artist_key, artist, None, ms, 1]
                else:
                    item[3] += ms
                    item[4] += 1
                add(tracks, uri or (artist, title), title, ms, artist)
                album_key = (artist_key, album)
                item = albums.get(album_key)
                if item is None:
                    albums[album_key] = [json.dumps(album_key, ensure_ascii=False, separators=(",", ":")), album, artist, ms, 1]
                else:
                    item[3] += ms
                    item[4] += 1
            else:
                artist, album = artist or "Unknown artist", album or "Unknown album"
                artist_key = name_key(artist)
                add(artists, artist_key, artist, ms)
                add(tracks, uri or (artist, title), title, ms, artist)
                add(albums, (artist_key, album), album, ms, artist)
            clock = previous_clock or day_cache.get(day)
            if clock is None:
                d = date.fromisoformat(day)
                weekday = d.weekday()
                if calendar_rollup:
                    clock = (weekday, counter(days, day))
                else:
                    wk = d.isocalendar()
                    week, month = f"{wk.year}-W{wk.week:02}", day[:7]
                    if calendar_refs:
                        clock = (weekday, counter(days, day), counter(years, y), counter(months, month), counter(weeks, week))
                    else:
                        clock = (weekday, week, month)
                day_cache[day] = clock
            previous_clock = clock
            if calendar_rollup:
                weekday, day_total = clock
                day_total[0] += ms
            elif calendar_refs:
                weekday, day_total, year_total, month_total, week_total = clock
                day_total[0] += ms
                year_total[0] += ms
                month_total[0] += ms
                week_total[0] += ms
            else:
                weekday, week, month = clock
                days[day] += ms
                years[y] += ms
                months[month] += ms
                weeks[week] += ms
            heat[weekday][hour] += ms
            countries[country or "??"] += ms
        cursor.close()
        if calendar_rollup:
            # Integer sums are exact and associative. Roll up only positive
            # local days, preserving the original ISO-week and year labels.
            days = {k: v[0] for k, v in days.items()}
            for day, ms in days.items():
                wk = date.fromisoformat(day).isocalendar()
                years[str(int(day[:4]))] += ms
                months[day[:7]] += ms
                weeks[f"{wk.year}-W{wk.week:02}"] += ms
        elif calendar_refs:
            days, months, years, weeks = ({k: v[0] for k, v in mapping.items()} for mapping in (days, months, years, weeks))
        def top(d, rank):
            if not compact_identities:
                return heapq.nsmallest(100, d.values(), key=lambda x: (-x[rank], utf16(x["name"]), utf16(x["key"])))
            index = 3 if rank == "ms" else 4
            rows = compact_top_rows(d.values(), index)
            return [dict(key=key, name=name, artist=artist, ms=ms, plays=plays) for key, name, artist, ms, plays in rows]
        def rankings(rank):
            return dict(artists=top(artists, rank), tracks=top(tracks, rank), albums=top(albums, rank))
        def series(d):
            return [dict(label=k, ms=v) for k, v in sorted(d.items())]
        def record(d):
            return dict(label=min(d, key=lambda k: (-d[k], k)), ms=max(d.values())) if d else None
        pcount = c.execute("SELECT count(*) FROM playlists WHERE lower(name)!='liked'").fetchone()[0]
        ecount, local, memberships = library_counts(c)
        saved = c.execute("SELECT count(*) FROM saved_albums").fetchone()[0]
        common = dict(wrapped=wrapped, available_years=sorted(all_years, key=int), events=events, positive_events=positive, total_ms=total, unique_tracks=len(tracks), unique_artists=len(artists), playlists=pcount, library_tracks=ecount, local_tracks=local, saved_albums=saved, library_entries=memberships, history_start=public_timestamp(bounds[0]), history_end=public_timestamp(bounds[1]), until=until, since=since, months=series(months), years=series(years), days=series(days), records={k: record(v) for k,v in (("day",days),("week",weeks),("month",months),("year",years))}, skip_rate=skips/skip_known if skip_known else None, heat=heat, countries=series(countries), tz=tz)
        if metric == "both":
            result = dict(common=common, ms=rankings("ms"), plays=rankings("plays"))
            if not extra_calendars:
                return result
            shared = {"UTC": result}
            for calendar in extra_calendars:
                zone_common = {**common, **calendar.fields(),
                               "available_years": sorted(available_years(c, calendar.zone, bounds[0]), key=int)}
                shared[calendar.zone.key] = dict(common=zone_common, ms=result["ms"], plays=result["plays"])
            return shared
        return {**common, **rankings(metric)}
