from sys import getsizeof
from app.result_cache import bounded_result_cache, retained_size


def test_retained_size_shared_objects_and_early_exit():
    shared = [str(i) for i in range(100)]
    once = retained_size([shared], 10**8)
    twice = retained_size([shared, shared], 10**8)
    assert twice - once == getsizeof([shared, shared]) - getsizeof([shared])
    assert retained_size(shared, 10) > 10
    cycle = []
    cycle.append(cycle)
    assert retained_size(cycle, 10**8) == getsizeof(cycle)


def test_heap_budget_evicts_and_rejects_without_displacing_warm_entries():
    def payload(key):
        return [{"id": i, "name": key + str(i)} for i in range(100)]
    charge = retained_size((("a",), payload("a")), 10**8)
    calls = []

    @bounded_result_cache(maxsize=10, maxbytes=10**6, maxheapbytes=charge*2+100)
    def compute(key):
        calls.append(key)
        return payload(key) if key != "oversized" else [str(i) for i in range(10000)]

    compute("a"); compute("b")
    assert compute.peek("a") is not None
    compute("c")
    assert compute.peek("b") is None
    assert compute.peek("a") is not None
    compute("oversized"); compute("oversized")
    assert calls.count("oversized") == 2
    assert compute.peek("a") is not None and compute.peek("c") is not None
    assert compute("a") == payload("a") and calls.count("a") == 1


def test_compact_json_retains_large_dashboard_without_relaxing_limits():
    calls = []
    payload = {"days": [{"label": str(i), "ms": i} for i in range(1000)], "unicode": "曲", "empty": None}
    import json
    wire_size = len(json.dumps(payload, ensure_ascii=True, separators=(",", ":")))
    assert retained_size(payload, 10**8) > wire_size * 2
    @bounded_result_cache(maxsize=3, maxbytes=wire_size*2, maxheapbytes=wire_size*2, compact_json=True)
    def compute(key):
        calls.append(key)
        return payload if key != "oversized" else {"long": "x"*(wire_size*3)}
    assert compute("one") == payload
    assert compute.peek("one") == payload
    assert compute("one") == payload and calls == ["one"]
    copy = compute.peek("one")
    copy["days"].clear()
    assert compute.peek("one") == payload
    compute("oversized"); compute("oversized")
    assert calls.count("oversized") == 2
    assert compute.peek("one") == payload
    compute("two"); compute("three")
    assert compute.peek("one") is None
    assert compute.peek("three") == payload


def test_long_calendar_metric_switch_reuses_prod_dashboard(tmp_path, monkeypatch):
    import sqlite3
    from datetime import date, timedelta
    from app import main
    monkeypatch.setattr(main, "DB", tmp_path / "long-calendar.sqlite3")
    monkeypatch.setattr(main, "MODE", "admin")
    start = date(2015, 1, 1)
    with main.connect() as c:
        c.executemany("INSERT INTO plays(id,ts,uri,title,artist,album,ms) VALUES(?,?,?,?,?,?,?)", (
            (str(i), (start+timedelta(days=i)).isoformat()+"T18:00:00+00:00", "spotify:track:1", "Song", "Artist", "Album", 1000)
            for i in range(35000)))
        c.commit()
    with sqlite3.connect(main.DB) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
    monkeypatch.setattr(main, "MODE", "prod")
    original = main._calculate_stats
    expected = original("all", "Asia/Tokyo", "both", "", "")
    assert retained_size(expected, 8*1024*1024) > 8*1024*1024
    calls = []
    def counted(*args, **kwargs):
        calls.append(args)
        return original(*args, **kwargs)
    monkeypatch.setattr(main, "_calculate_stats", counted)
    for metric in ("ms", "plays", "ms"):
        assert main.stats(tz="Asia/Tokyo", metric=metric) == {**expected["common"], **expected[metric]}
    assert len(calls) == 1
    assert main._cached_stats.peek(main._db_revision(), "all", "Asia/Tokyo", "", "") == expected
