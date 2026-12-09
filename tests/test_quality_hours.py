"""Local quality sampling preserves exact JS coverage and full counts."""
import sqlite3

import pytest

from app import main, quality_history
from app.analysis_key import analysis_params


@pytest.mark.parametrize("zone", ["Asia/Tokyo", "Europe/Paris"])
def test_quality_hour_sampling_and_fallback(tmp_path, monkeypatch, zone):
    monkeypatch.setattr(main, "DB", tmp_path / "quality.sqlite3")
    monkeypatch.setattr(main, "MODE", "admin")
    timestamps = [
        "1970-01-01T00:00:00+00:00", "2024-02-29T14:59:59+00:00",
        "2024-02-29T15:00:00+00:00", "2024-02-29T15:59:59.999999+00:00",
        "2024-03-31T00:59:59+00:00", "2024-03-31T01:00:00+00:00",
        "2024-03-31T21:59:59+00:00", "2024-03-31T22:00:00+00:00",
        "2024-10-27T00:59:59+00:00", "2024-10-27T01:00:00+00:00",
        "2024-10-31T22:59:59+00:00", "2024-10-31T23:00:00+00:00",
        "2026-12-31T23:59:59+00:00",
    ]
    rows = []
    for i, ts in enumerate(reversed(timestamps)):
        for j in range(8):
            uri = (None, "", "spotify:track:x", "spotify:local:x", "spotify:episode:x", "Spotify:track:x", "spotify:track:y", None)[j]
            rows.append((f"{i}-{j}", ts, uri, "Title", "Artist" if j % 2 else None,
                         "Album" if j % 3 else "", 1000 if j % 2 else 0,
                         None if j % 3 else 0, "ios" if j % 2 else None))
    with main.connect() as c:
        c.executemany("INSERT INTO plays(id,ts,uri,title,artist,album,ms,shuffle,platform) VALUES(?,?,?,?,?,?,?,?,?)", rows)
    p = analysis_params("quality", tz=zone)
    original = main.run_analysis
    calls = []
    def observed(script, params, playlists, events=(), *args, **kwargs):
        items = list(events)
        calls.append((kwargs.get("packed"), len(items)))
        return original(script, params, playlists, items, *args, **kwargs)
    monkeypatch.setattr(main, "run_analysis", observed)
    assert main._calculate_analysis(p) == main._calculate_analysis(p, quality_native=False)
    assert calls == [("date-uri", len({ts[:13] for ts in timestamps})), ("quality", len(rows))]
    calls.clear()
    monkeypatch.setattr(quality_history, "MAX_QUALITY_HOURS", 2)
    assert main._calculate_analysis(p) == main._calculate_analysis(p, quality_native=False)
    assert calls == [("quality", len(rows)), ("quality", len(rows))]
    monkeypatch.setattr(quality_history, "MAX_QUALITY_HOURS", 65536)
    for ts in ("2024-01-01T00:00:00-05:00", "2027-01-01T00:00:00+00:00"):
        with main.connect() as c:
            c.execute("INSERT INTO plays(id,ts,uri,title,artist,album,ms) VALUES(?,?,?,?,?,?,?)",
                      (ts, ts, None, "Legacy", "Artist", "Album", 0))
        calls.clear()
        assert main._calculate_analysis(p) == main._calculate_analysis(p, quality_native=False)
        assert calls[0][0] == calls[1][0] == "quality"


def test_quality_hour_sampling_empty(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DB", tmp_path / "empty.sqlite3")
    monkeypatch.setattr(main, "MODE", "admin")
    with main.connect():
        pass
    for zone in ("Asia/Tokyo", "Europe/Paris", "UTC"):
        params = analysis_params("quality", tz=zone)
        assert main._calculate_analysis(params) == main._calculate_analysis(params, quality_native=False)
