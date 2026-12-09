"""Identical CSV reimports avoid writes without losing metadata or snapshots."""
from app import main


def test_csv_noop_reimport_preserves_full_rows_and_legacy_snapshots(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "noop.sqlite3")
    header = b"Track URI,Track Name,Artist Name(s),Album Name,Track Duration (ms),ISRC\n"
    raw = header + b"spotify:track:a,One,Artist,Album,123,Code\nspotify:track:a,One,Artist,Album,123,Code\n,Local,Artist,Album,456,\n"
    with main.connect() as c:
        def run(value):
            return main.import_csv(c, "Synthetic", value)
        def entries():
            return list(map(tuple, c.execute("SELECT * FROM entries ORDER BY position")))
        def versions():
            return list(map(tuple, c.execute("SELECT * FROM playlist_snapshots ORDER BY version")))
        assert run(raw) == 3
        before, snapshots = entries(), versions()
        changes = c.total_changes
        assert run(raw) == 3
        assert c.total_changes == changes
        assert entries() == before and versions() == snapshots
        changed = raw.replace(b",123,Code", b",789,Other")
        changes = c.total_changes
        assert run(changed) == 3
        assert c.total_changes == changes + 2
        assert c.execute("SELECT duration,isrc FROM entries WHERE position=0").fetchone()[:] == (789, "Other")
        assert versions() == snapshots
        changes = c.total_changes
        assert run(header + changed.splitlines(keepends=True)[1]) == 1
        assert c.total_changes == changes + 3  # two deletes and one snapshot
        assert len(entries()) == 1 and len(versions()) == 2
        assert run(header) == 0
        assert entries() == [] and len(versions()) == 3
        changes = c.total_changes
        assert run(header) == 0 and c.total_changes == changes
        # Existing legacy entries without a snapshot still get the baseline.
        c.execute("DELETE FROM playlist_snapshots")
        assert run(header) == 0
        assert len(versions()) == 1
