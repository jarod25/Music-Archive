"""Malformed member rollback preserves valid siblings even after a flushed batch."""
import io
import json
import zipfile

import pytest

from app import main


@pytest.mark.parametrize("native_limit", [0, 8 * 1024 * 1024])
def test_deep_invalid_member_rollback_and_valid_sibling(tmp_path, monkeypatch, native_limit):
    monkeypatch.setattr(main, "MODE", "admin")
    monkeypatch.setattr(main, "DB", tmp_path / "archive.sqlite3")
    monkeypatch.setattr(main, "NATIVE_HISTORY_CHARS", native_limit)
    monkeypatch.setattr(main, "DEFER_HISTORY_INDEX_BYTES", 0)
    record = dict(ts="2024-01-01T00:00:00Z", ms_played=1000, master_metadata_track_name="Song")
    rows = [dict(record, spotify_track_uri=f"spotify:track:bad{i}") for i in range(2050)]
    # Inject the decoder failure deterministically (runtime depth limits vary).
    original = main.iter_history_records
    def limited(raw, **kwargs):
        for item in original(raw, **kwargs):
            if item == "decoder depth limit":
                raise RecursionError("JSON nesting limit exceeded")
            yield item
    monkeypatch.setattr(main, "iter_history_records", limited)
    malformed = json.dumps(rows + ["decoder depth limit"])
    valid = dict(record, spotify_track_uri="spotify:track:valid")
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("bad.json", malformed)
        z.writestr("valid.json", json.dumps([valid, valid]))
    result = main.import_archive(archive.getvalue(), "history.zip")
    assert result["plays"] == 1 and len(result["warnings"]) == 1
    with main.connect() as c:
        assert [tuple(row) for row in c.execute("SELECT uri,ms FROM plays")] == [("spotify:track:valid", 1000)]
        indexes = dict(c.execute("SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='plays'"))
        assert all(indexes[name] == sql for name, sql in main._HISTORY_SECONDARY_INDEXES.items())
        assert c.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert main.import_archive(json.dumps([valid]).encode(), "again.json")["plays"] == 0
    with pytest.raises(ValueError):
        main.import_archive(malformed.encode(), "bad.json")
