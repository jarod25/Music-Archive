"""Publish a validated SQLite working copy without mutating the live archive."""
import os
import shutil
import sqlite3
import json
import signal
import subprocess
import sys
from contextlib import closing
from pathlib import Path
from tempfile import mkstemp
from time import monotonic


class PublicationError(ValueError):
    pass


_TABLES = {"plays", "playlists", "entries", "wrapped", "wrapped_details",
           "playlist_snapshots", "saved_albums", "research_notes"}


def _check_paths(source, target):
    if not source.is_file() or source.is_symlink():
        raise PublicationError("Working archive is unavailable.")
    if not target.is_absolute() or not target.parent.is_dir() or target.is_symlink():
        raise PublicationError("Publication target is unavailable.")
    if source.resolve().parent == target.resolve().parent or (target.exists() and source.samefile(target)):
        raise PublicationError("Working and public archives must be separate.")
    _check_public_file(target)


def _check_public_file(target):
    if not target.is_absolute() or not target.parent.is_dir() or target.is_symlink():
        raise PublicationError("Publication target is unavailable.")
    if target.exists() and not target.is_file():
        raise PublicationError("Publication target is not a file.")
    if target.resolve().is_relative_to(Path(__file__).resolve().parent / "static"):
        raise PublicationError("Publication target must not be in the web root.")
    if target.exists():
        with target.open("rb") as file:
            header = file.read(20)
        if not header.startswith(b"SQLite format 3\x00") or header[18:20] != b"\x01\x01":
            raise PublicationError("Public archive is not a rollback-journal SQLite database.")
    if any(Path(str(target) + suffix).exists() for suffix in ("-wal", "-shm", "-journal")):
        raise PublicationError("Public archive has SQLite sidecars; publication refused.")


def _temporary(directory):
    fd, path = mkstemp(prefix=".archive-publication-", suffix=".sqlite3", dir=directory)
    os.close(fd)
    return Path(path)


def _sync(path):
    with path.open("rb") as file:
        os.fsync(file.fileno())


def _sync_directory(path):
    # Linux deployment: persist renames, not merely the file contents.
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _revision(path):
    try:
        s = path.stat()
        return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns
    except FileNotFoundError:
        return None


def _validate_database(conn):
    if conn.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
        raise PublicationError("Archive integrity validation failed.")
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if not _TABLES <= tables:
        raise PublicationError("Working archive schema is incomplete.")
    # Validate columns used by the public endpoints, not just names.
    conn.execute("SELECT id,ts,uri,title,artist,album,ms,skipped,shuffle,country,platform FROM plays LIMIT 0")
    conn.execute("SELECT id,name,display_name FROM playlists LIMIT 0")
    conn.execute("SELECT playlist_id,position,uri,title,artist,album,duration,added,release_date,isrc,album_uri,artist_uris,artwork FROM entries LIMIT 0")
    return dict(events=conn.execute("SELECT count(*) FROM plays").fetchone()[0],
                  playlists=conn.execute("SELECT count(*) FROM playlists").fetchone()[0])


def publish_archive(source, target):
    """One owner writer, one readonly public service, trusted configured paths.

    Only the final rename activates a new database. SQLite backup includes
    committed WAL changes; the staged database uses DELETE journal mode.
    No request-supplied paths and no copying of arbitrary sidecars.
    """
    source, target = Path(source), Path(target)
    if not hasattr(os, "O_DIRECTORY"):
        raise PublicationError("Publication requires a Linux-compatible filesystem.")
    previous = target.with_name(target.name + ".previous")
    if previous.is_symlink() or (previous.exists() and (not previous.is_file() or (source.exists() and source.samefile(previous)))):
        raise PublicationError("Invalid previous archive target.")
    staged = backup = retained = None
    rotated = False
    try:
        _check_paths(source, target)
        original = _revision(target)
        staged = _temporary(target.parent)
        deadline = monotonic() + 120
        def progress(status, remaining, total):
            if monotonic() > deadline:
                raise PublicationError("Archive copy exceeded its time limit.")
        with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)) as src:
            with closing(sqlite3.connect(staged, timeout=5)) as dst:
                src.backup(dst, pages=256, progress=progress, sleep=0.05)
                if dst.execute("PRAGMA journal_mode=DELETE").fetchone()[0] != "delete":
                    raise PublicationError("Could not prepare a read-only database.")
                counts = _validate_database(dst)
        _sync(staged)
        if original is not None:
            backup = _temporary(target.parent)
            shutil.copyfile(target, backup)
            _sync(backup)
        _check_paths(source, target)
        if _revision(target) != original:
            raise PublicationError("Public archive changed during preparation; retry.")
        # The prior file is retained independently. Never overwrite the live
        # file in place or move it away before the new one is ready.
        if backup is not None:
            if previous.exists():
                # Preserve the earlier recovery generation until activation.
                retained = _temporary(target.parent)
                retained.unlink()
                os.link(previous, retained)
            os.replace(backup, previous)
            rotated = True
        try:
            _sync_directory(target.parent)
            os.replace(staged, target)
        except OSError:
            if rotated:
                if retained is not None:
                    try:
                        os.replace(retained, previous)
                    except OSError:
                        # Keep the recovery file if even the compensating rename fails.
                        retained = None
                        raise PublicationError("Public archive unchanged; recovery generation retained in a temporary file.")
                else:
                    previous.unlink(missing_ok=True)
            raise
        durable = True
        try:
            _sync_directory(target.parent)
        except OSError:
            # Activation already occurred; don't report it as a failed import.
            durable = False
        return dict(ok=True, previous_available=previous.is_file(), durable=durable, **counts)
    except (OSError, sqlite3.Error) as exc:
        raise PublicationError("Archive publication failed; check storage and database configuration.") from exc
    finally:
        for path in (staged, backup, retained):
            if path is not None:
                path.unlink(missing_ok=True)


def restore_previous(working, target):
    """Restore the retained public generation, without changing working data.

    The retained backup is not consumed. Republishing the working archive is
    the explicit way to return to a newer generation.
    """
    working, target = Path(working), Path(target)
    previous = target.with_name(target.name + ".previous")
    staged = None
    try:
        if not hasattr(os, "O_DIRECTORY"):
            raise PublicationError("Publication requires a Linux-compatible filesystem.")
        _check_public_file(target)
        _check_public_file(previous)
        if not previous.is_file():
            raise PublicationError("No previous public archive is available.")
        if working.resolve().parent == target.resolve().parent or any(
            working.exists() and path.exists() and working.samefile(path) for path in (target, previous)
        ):
            raise PublicationError("Working and public archives must be separate.")
        original, prior = _revision(target), _revision(previous)
        staged = _temporary(target.parent)
        shutil.copyfile(previous, staged)
        with closing(sqlite3.connect(staged.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
            counts = _validate_database(conn)
        _sync(staged)
        _check_public_file(target)
        _check_public_file(previous)
        if _revision(target) != original or _revision(previous) != prior:
            raise PublicationError("Public archive changed during preparation; retry.")
        _sync_directory(target.parent)
        os.replace(staged, target)
        durable = True
        try:
            _sync_directory(target.parent)
        except OSError:
            durable = False
        return dict(ok=True, previous_available=True, durable=durable, **counts)
    except (OSError, sqlite3.Error) as exc:
        raise PublicationError("Archive restoration failed; check storage and database configuration.") from exc
    finally:
        if staged is not None:
            staged.unlink(missing_ok=True)


def refresh_public_snapshots(working, target):
    """Compute sidecars in a separate read-only process, never switch admin globals."""
    working, target = Path(working), Path(target)
    try:
        _check_paths(working, target)
        if not target.is_file():
            raise PublicationError("No public archive is available.")
        before = _revision(target)
        env = {key: value for key, value in os.environ.items()
               if not key.startswith("MUSIC_ARCHIVE_ADMIN_") and key != "MUSIC_ARCHIVE_PUBLICATION_DB"}
        env.update(MUSIC_ARCHIVE_MODE="prod", MUSIC_ARCHIVE_DB=str(target), MUSIC_ARCHIVE_ANALYSIS_SLOTS="1")
        with subprocess.Popen([sys.executable, "-m", "app.publication_precompute"],
                              env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              start_new_session=True) as process:
            try:
                raw, _ = process.communicate(timeout=1800)
            except subprocess.TimeoutExpired as exc:
                # Kill the helper and any Node analysis children together.
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.communicate()
                raise PublicationError("Snapshot preparation exceeded its time limit.") from exc
            if process.returncode != 0 or len(raw) > 4096:
                raise PublicationError("Snapshot preparation failed; public data is unchanged.")
        result = json.loads(raw)
        if (not isinstance(result, dict) or set(result) != {"dashboard", "analysis"}
                or any(type(value) is not int or not 0 <= value <= 24 for value in result.values())
                or _revision(target) != before):
            raise PublicationError("Snapshot preparation could not be verified.")
        return result
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        if isinstance(exc, PublicationError):
            raise
        raise PublicationError("Snapshot preparation failed; public data is unchanged.") from exc
