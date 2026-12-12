"""Exercise actual owner imports, SQLite queries and the streamed Node engine."""
import json
import resource
import sqlite3
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from time import perf_counter, process_time

from fastapi.testclient import TestClient
from app import main, engine
from scripts.node_profile import node_endpoint_profile


def benchmark_library_counts():
    with sqlite3.connect(":memory:") as c:
        c.execute("CREATE TABLE entries(uri TEXT)")
        c.executemany("INSERT INTO entries VALUES (?)", ((None if i%17==0 else f"spotify:local:{i%10000}" if i%11==0 else f"other:{i}" if i%5==0 else f"spotify:track:{i%100000}",) for i in range(250000)))
        def legacy():
            return tuple(c.execute(sql).fetchone()[0] for sql in (
                "SELECT count(DISTINCT uri) FROM entries WHERE substr(uri,1,14)='spotify:track:'",
                "SELECT count(DISTINCT uri) FROM entries WHERE substr(uri,1,14)='spotify:local:'",
                "SELECT count(*) FROM entries"))
        def current():
            return tuple(main.library_counts(c))
        assert legacy() == current()
        old_ms, new_ms = [], []
        for order in ((legacy, current), (current, legacy)):
            for fn in order:
                t = perf_counter()
                fn()
                (old_ms if fn is legacy else new_ms).append((perf_counter()-t)*1000)
        print("Production library counts benchmark " + json.dumps(dict(entries=250000, legacy_ms=old_ms, new_ms=new_ms)))


def benchmark_playlist_content_groups(count=250000):
    with sqlite3.connect(":memory:") as c:
        c.row_factory = sqlite3.Row
        c.execute("CREATE TABLE entries(playlist_id INTEGER,position INTEGER,uri TEXT,title TEXT,artist TEXT,PRIMARY KEY(playlist_id,position))")
        c.execute("CREATE TABLE playlists(id INTEGER PRIMARY KEY,name TEXT)")
        c.executemany("INSERT INTO playlists VALUES(?,?)", ((i,f"playlist {i:03}") for i in range(1,102)))
        c.executemany("INSERT INTO entries VALUES(?,?,?,?,?)", (
            (i%100+1,i//100,None if i%23==0 else f"spotify:track:{(i//100+((i%100)//5)*500)%60000}",
             f"title {i//100}",f"artist {i//100%200}") for i in range(count)))
        rows = list(c.execute("SELECT p.*,count(e.position) tracks FROM playlists p LEFT JOIN entries e ON e.playlist_id=p.id GROUP BY p.id ORDER BY tracks DESC,p.name"))
        def legacy():
            members = {r["id"]: set() for r in rows}
            for r in c.execute("SELECT playlist_id,uri,title,artist FROM entries"):
                members[r["playlist_id"]].add(r["uri"] or json.dumps([r["title"],r["artist"]],ensure_ascii=False))
            groups = {}
            for pid,items in members.items():
                if items:
                    groups.setdefault(frozenset(items),[]).append(pid)
            names = {r["id"]:r["name"] for r in rows}
            return {r["id"]:[names[i] for i in groups.get(frozenset(members[r["id"]]),[]) if i!=r["id"]] for r in rows}
        def current():
            return main.playlist_content_groups(c,rows)
        wall, cpu = {False:[],True:[]},{False:[],True:[]}
        for order in ((False,True),(True,False)):
            outputs = []
            for enabled in order:
                t,p = perf_counter(),process_time()
                outputs.append((current if enabled else legacy)())
                wall[enabled].append(round((perf_counter()-t)*1000,3))
                cpu[enabled].append(round((process_time()-p)*1000,3))
            assert outputs[0] == outputs[1]
        # Measure Python allocations separately to avoid distorting timings.
        import tracemalloc
        peaks = {}
        for enabled in (False,True):
            tracemalloc.start()
            try:
                (current if enabled else legacy)()
                peaks[enabled] = tracemalloc.get_traced_memory()[1]
            finally:
                tracemalloc.stop()
        print("Production playlist content groups benchmark "+json.dumps(dict(entries=count,
              legacy_ms=wall[False],current_ms=wall[True],legacy_cpu_ms=cpu[False],current_cpu_ms=cpu[True],
              legacy_python_peak_bytes=peaks[False],current_python_peak_bytes=peaks[True])))


def benchmark_compact_top_rows(count=100000):
    import heapq
    import random
    rng = random.Random(99)
    for profile in ("varied","mixed","all-tie","late-tie","ascending","descending"):
        rows = []
        for i in range(count):
            score = (1 if profile == "all-tie" else
                     1000000000 if profile == "late-tie" and i >= 256 else
                     i if profile == "ascending" else count-i if profile == "descending" else
                     rng.randrange(100 if profile == "mixed" else 1000000000))
            rows.append([f"key{i}",f"曲名{i}",None,score,1])
        rows = dict(enumerate(rows)).values()
        wall, cpu = {False:[],True:[]},{False:[],True:[]}
        for order in ((False,True),(True,False)):
            outputs = []
            for enabled in order:
                t,p = perf_counter(),process_time()
                outputs.append(main.compact_top_rows(rows,3) if enabled else heapq.nsmallest(100,rows,key=lambda x:(-x[3],main.utf16(x[1]),main.utf16(x[0]))))
                wall[enabled].append(round((perf_counter()-t)*1000,3))
                cpu[enabled].append(round((process_time()-p)*1000,3))
            assert outputs[0] == outputs[1]
        print("Production compact top ranking benchmark "+json.dumps(dict(profile=profile,identities=count,
              legacy_ms=wall[False],current_ms=wall[True],legacy_cpu_ms=cpu[False],current_cpu_ms=cpu[True])))


def benchmark_album_transport(count=100000):
    from itertools import islice
    start=datetime(2024,1,1,tzinfo=timezone.utc)
    script=main.ROOT/"analysis-cli.mjs"
    params=dict(kind="recap",start_a="2024-01-01",end_a="2024-12-31",tz="UTC",limit=5)
    def rows(full):
        for i in range(count):
            ts=(start+timedelta(seconds=i*30)).isoformat(timespec="milliseconds").replace("+00:00","Z")
            row=(ts,f"spotify:track:{i%10000}",f"曲名 {i%10000}",f"Artist {i%1000}",f"Album {i%1000}",i%240000)
            yield (*row,False,"windows") if full else row
    times={True:[],False:[]}
    for order in ((True,False),(False,True)):
        outputs=[]
        for full in order:
            t=perf_counter()
            outputs.append(engine.run_analysis(script,params,[],rows(full),ordered=True,packed=True if full else "album"))
            times[full].append(round((perf_counter()-t)*1000,3))
        assert outputs[0]==outputs[1]
    def size(full):
        iterator=iter(rows(full)); total=0
        while batch:=list(islice(iterator,256)):
            total+=len((json.dumps(batch,ensure_ascii=False,separators=(",",":"))+"\n").encode("utf-8"))
        return total
    print("Production album transport benchmark "+json.dumps(dict(events=count,full_ms=times[True],album_ms=times[False],
          full_payload_bytes=size(True),album_payload_bytes=size(False))))


def benchmark_playlist_summary_pages(count=250000):
    # Exercise real SQLite queries and the production cache decorator, but
    # keep this synthetic database isolated from the normal history benchmark.
    from pathlib import Path
    import tempfile
    from unittest.mock import patch
    with tempfile.TemporaryDirectory() as temp:
        path=Path(temp)/"playlist.sqlite3"
        with sqlite3.connect(path) as c:
            c.execute("CREATE TABLE playlists(id INTEGER PRIMARY KEY,name TEXT)")
            c.execute("INSERT INTO playlists VALUES(1,'Synthetic')")
            c.execute("CREATE TABLE entries(playlist_id INTEGER,position INTEGER,uri TEXT,title TEXT,artist TEXT,album TEXT,duration INTEGER,added TEXT,release_date TEXT,PRIMARY KEY(playlist_id,position))")
            c.executemany("INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?)", (
                (1,i,f"spotify:track:{i}",f"Title {i}","Artist","Album",1000,
                 None if i%7==0 else "1970-01-01T00:00:00Z" if i%11==0 else f"{2015+i%10:04d}-{i%12+1:02d}-01T00:00:00Z",None)
                for i in range(count)))
        def legacy():
            output=[]
            for offset in range(0,1000,100):
                with main.computation_slot(), main.connect() as c:
                    playlist=dict(c.execute("SELECT * FROM playlists WHERE id=?",(1,)).fetchone())
                    tracks=[dict(r) for r in c.execute("SELECT * FROM entries WHERE playlist_id=? ORDER BY position LIMIT ? OFFSET ?",(1,100,offset))]
                    for row in tracks:
                        row["added"]=main.public_timestamp(row["added"])
                    total,growth=main._playlist_summary(c,1)
                    output.append(dict(playlist=playlist,tracks=tracks,total=total,growth=growth))
            return output
        def current():
            return [main.playlist(1,limit=100,offset=offset) for offset in range(0,1000,100)]
        wall,cpu={False:[],True:[]},{False:[],True:[]}
        with patch.object(main,"DB",path),patch.object(main,"MODE","prod"):
            for order in ((False,True),(True,False)):
                outputs=[]
                for enabled in order:
                    # A new revision ensures each trial includes the cold miss.
                    st=path.stat()
                    import os
                    os.utime(path,ns=(st.st_atime_ns,st.st_mtime_ns+1000000))
                    t,p=perf_counter(),process_time()
                    outputs.append((current if enabled else legacy)())
                    wall[enabled].append(round((perf_counter()-t)*1000,3))
                    cpu[enabled].append(round((process_time()-p)*1000,3))
                assert outputs[0]==outputs[1]
        print("Production playlist summary pages benchmark "+json.dumps(dict(entries=count,pages=10,
              legacy_ms=wall[False],current_ms=wall[True],legacy_cpu_ms=cpu[False],current_cpu_ms=cpu[True])))



def benchmark_collection_projection(count=100000):
    from unittest.mock import patch
    import tracemalloc
    with tempfile.TemporaryDirectory() as temp:
        path=Path(temp)/"projection.sqlite3"
        with sqlite3.connect(path) as c:
            c.execute("CREATE TABLE playlists(id INTEGER PRIMARY KEY,name TEXT)")
            c.executemany("INSERT INTO playlists VALUES(?,?)", ((i,f"Playlist {i}") for i in range(20)))
            c.execute("CREATE TABLE entries(playlist_id INTEGER,position INTEGER,uri TEXT,title TEXT,artist TEXT,album TEXT,duration INTEGER,added TEXT,release_date TEXT,isrc TEXT,album_uri TEXT,artist_uris TEXT,artwork TEXT,PRIMARY KEY(playlist_id,position))")
            c.executemany("INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", (
                (i%20,i//20,f"spotify:track:{i%10000}",f"曲名 {i%10000}",f"Artist {i%1000}",f"Album {i%2000}",180000,
                 "2024-03-01T00:00:00+00:00",str(1990+i%35),"USABC1234567",f"spotify:album:{i%2000}",f"spotify:artist:{i%1000}",f"https://i.scdn.co/image/abc{i%10000}")
                for i in range(count)))
        with patch.object(main,"DB",path),patch.object(main,"MODE","prod"):
            from app.collection_scope import ENTRY_PROJECTIONS
            for kind in ("search","decades","history","quality","collection-listening","musical-chaos-listening","playlist-diversity"):
                fields = ENTRY_PROJECTIONS[kind]
                full=main._analytics_source()["playlists"]
                projected=main._analytics_source(entry_projection=kind)["playlists"]
                assert projected==[{**p,"tracks":[{k:r[k] for k in fields} for r in p["tracks"]]} for p in full]
                del full,projected
                wall,cpu,sizes,peaks={False:[],True:[]},{False:[],True:[]},{},{}
                for order in ((False,True),(True,False)):
                    for enabled in order:
                        t,p=perf_counter(),process_time()
                        rows=main._analytics_source(entry_projection=kind if enabled else None)["playlists"]
                        sizes[enabled]=len(json.dumps(rows,ensure_ascii=False,separators=(",",":")).encode("utf-8"))
                        wall[enabled].append(round((perf_counter()-t)*1000,3))
                        cpu[enabled].append(round((process_time()-p)*1000,3))
                        del rows
                for enabled in (False,True):
                    tracemalloc.start()
                    rows=main._analytics_source(entry_projection=kind if enabled else None)["playlists"]
                    peaks[enabled]=tracemalloc.get_traced_memory()[1]
                    tracemalloc.stop()
                    del rows
                print("Production collection projection benchmark "+json.dumps(dict(kind=kind,entries=count,
                      legacy_ms=wall[False],projected_ms=wall[True],legacy_cpu_ms=cpu[False],projected_cpu_ms=cpu[True],
                      legacy_payload_bytes=sizes[False],projected_payload_bytes=sizes[True],
                      legacy_python_peak_bytes=peaks[False],projected_python_peak_bytes=peaks[True])))



def benchmark_coverage_scopes(count=500000):
    from unittest.mock import patch
    from app.query_scope import coverage_scoped_queries
    with tempfile.TemporaryDirectory() as temp:
        path=Path(temp)/"coverage.sqlite3"
        with sqlite3.connect(path) as c:
            c.execute("CREATE TABLE plays(ts TEXT,uri TEXT,title TEXT,artist TEXT,album TEXT,ms INTEGER)")
            c.execute("CREATE INDEX plays_ts ON plays(ts)")
            start=datetime(2015,1,1,tzinfo=timezone.utc)
            c.executemany("INSERT INTO plays VALUES(?,?,?,?,?,?)", (
                ((start+timedelta(minutes=i*10)).isoformat(),f"spotify:track:{i%10000}",f"Track {i%10000}",
                 f"Artist {i%1000}",f"Album {i%2000}",i%240000) for i in range(count)))
        with patch.object(main,"DB",path),patch.object(main,"MODE","prod"):
            # Compare the actual production reducer and transport, including
            # all coverage edge rows, with the original full ordered scan.
            for tz in ("UTC","Asia/Tokyo"):
                params=dict(kind="ranking-comparison",type="albums",metric="ms",tz=tz,limit=10,
                            start_a="2015-04-01",end_a="2015-04-30",start_b="2023-06-01",end_b="2023-06-30")
                timings={False:[],True:[]}
                for order in ((False,True),(True,False)):
                    outputs=[]
                    for enabled in order:
                        t=perf_counter()
                        if enabled:
                            outputs.append(main._calculate_analysis(params))
                        else:
                            with patch.object(main,"coverage_scoped_queries",lambda c,p,clause,args:[(clause,args)]):
                                outputs.append(main._calculate_analysis(params))
                        timings[enabled].append(round((perf_counter()-t)*1000,3))
                    assert outputs[0]==outputs[1]
                with main.connect() as c:
                    queries=coverage_scoped_queries(c,params)
                    selected=sum(c.execute("SELECT count(*) FROM plays"+where,args).fetchone()[0] for where,args in queries)
                print("Production coverage scope benchmark "+json.dumps(dict(tz=tz,events=count,selected_rows=selected,
                      full_ms=timings[False],scoped_ms=timings[True])))



def benchmark_audited_history_projections(count=100000):
    from itertools import islice
    with sqlite3.connect(":memory:") as c:
        c.execute("CREATE TABLE plays(ts TEXT,uri TEXT,title TEXT,artist TEXT,album TEXT,ms INTEGER,shuffle INTEGER,platform TEXT)")
        c.execute("CREATE INDEX plays_ts ON plays(ts)")
        start=datetime(2024,1,1,tzinfo=timezone.utc)
        c.executemany("INSERT INTO plays VALUES(?,?,?,?,?,?,?,?)", (
            ((start+timedelta(seconds=i*30)).isoformat(),f"spotify:track:{i%10000}",f"曲名 {i%10000}",
             f"Artist {i%1000}",f"Album {i%2000}",0 if i%4==0 else i%240000+1,i%2,"android") for i in range(count)))
        for params in (dict(kind="decades"),dict(kind="ranking-history",type="artists"),
                       dict(kind="concentration",mode="artists"),dict(kind="quality"),dict(kind="insights")):
            result={}
            for enabled in (False,True):
                columns,_=main._history_row_layout(c,params,enabled)
                where=" WHERE ms>0" if enabled and params["kind"] in main.POSITIVE_HISTORY_KINDS else ""
                times,cpus=[],[]
                for _ in range(2):
                    t,p=perf_counter(),process_time()
                    cursor=c.execute(f"SELECT {columns} FROM plays{where} ORDER BY ts")
                    size=rows=0
                    while batch:=list(islice(cursor,256)):
                        rows+=len(batch)
                        size+=len((json.dumps(batch,ensure_ascii=False,separators=(",",":"))+"\n").encode("utf-8"))
                    times.append(round((perf_counter()-t)*1000,3))
                    cpus.append(round((process_time()-p)*1000,3))
                result["projected" if enabled else "legacy"]=dict(rows=rows,bytes=size,ms=times,cpu_ms=cpus)
            print("Production audited history projection benchmark "+json.dumps(dict(params=params,events=count,**result)))


def benchmark_bridge_clocks():
    # Complete Python/SQLite/Node calls, not only the clock microbenchmark.
    old_mode = main.MODE
    try:
        main.MODE = "prod"
        for tz in ("Asia/Tokyo", "Europe/Paris"):
            for kind in ("insights", "ranking-history"):
                params = dict(kind=kind, type="artists" if kind=="ranking-history" else "",
                              mode="", id="", entity="", q="", year="all", since="", until="",
                              metric="ms", limit=10, start_a="", end_a="", start_b="", end_b="", tz=tz)
                values, timing = [], {}
                for enabled in (False, True):
                    t = perf_counter()
                    values.append(main._calculate_analysis(params, normalized_clock=enabled))
                    timing["normalized_ms" if enabled else "general_ms"] = round((perf_counter()-t)*1000,3)
                assert values[0] == values[1]
                print("Production validated bridge benchmark "+json.dumps(dict(kind=kind,tz=tz,**timing)))
    finally:
        main.MODE = old_mode


def benchmark_shared_dashboard():
    from app.dashboard_snapshot import ZONES
    old_mode = main.MODE
    results = {False: [], True: []}
    try:
        with sqlite3.connect(main.DB) as c:
            c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            c.execute("PRAGMA journal_mode=DELETE")
        main.MODE = "prod"
        reference = None
        for enabled in (False, True, True, False):
            t, cpu = perf_counter(), process_time()
            output = (main._calculate_dashboard_stats(ZONES) if enabled else
                      {zone: main._calculate_stats("all", zone, "both", "", "") for zone in ZONES})
            elapsed, used = (perf_counter()-t)*1000, (process_time()-cpu)*1000
            if reference is None:
                reference = output
            assert output == reference
            results[enabled].append(dict(ms=round(elapsed,3),cpu_ms=round(used,3)))
        print("Production shared dashboard benchmark "+json.dumps(dict(
            events=reference["UTC"]["common"]["events"], independent=results[False], shared=results[True])))
    finally:
        main.MODE = old_mode


def benchmark_analysis_snapshots():
    from app.analysis_snapshot import KEYS, prepare_analysis_snapshots, load_analysis_snapshot
    old_mode = main.MODE
    observed = {}
    try:
        main.MODE = "prod"
        def calculate(params):
            t = perf_counter()
            result = main._calculate_analysis(params)
            observed[tuple(sorted(params.items()))] = (result, (perf_counter()-t)*1000)
            return result
        start = perf_counter()
        paths = prepare_analysis_snapshots(main.DB, main.app.version, calculate)
        preparation_ms = (perf_counter()-start)*1000
        revision = main._db_revision()
        timings = []
        for key in KEYS:
            t = perf_counter()
            value = load_analysis_snapshot(main.DB, main.app.version, revision, key)
            elapsed = (perf_counter()-t)*1000
            if value is None:
                continue
            expected, cold_ms = observed[key]
            assert value == expected
            timings.append(dict(kind=dict(key)["kind"], tz=dict(key)["tz"],
                                calculate_ms=round(cold_ms,3), load_ms=round(elapsed,3)))
        print("Production offline analysis benchmark "+json.dumps(dict(
            keys=len(timings), preparation_ms=round(preparation_ms,3),
            bytes=sum(p.stat().st_size for p in paths), timings=timings)))
    finally:
        main.MODE = old_mode


def benchmark_import_metadata(count=100000):
    import hashlib
    origin = datetime(2024, 1, 1, tzinfo=timezone.utc)
    platforms = ("android 13", "Windows 11", "ios", "web player", "Linux", "Sonos", None, "android tv")
    rows = [dict(ts=(origin+timedelta(seconds=i)).isoformat(), ms_played=i%240000,
                 master_metadata_track_name=f"Track {i%30000}", master_metadata_album_artist_name=f"Artist {i%5000}",
                 master_metadata_album_album_name=f"Album {i%10000}", spotify_track_uri=f"spotify:track:{i%30000}",
                 platform=platforms[i%len(platforms)], reason_start="trackdone", reason_end="trackdone")
            for i in range(count)]
    raw = bytearray(json.dumps(rows+rows[::31], ensure_ascii=False, separators=(",",":")).encode())
    del rows
    old_db, old_mode = main.DB, main.MODE
    results = {False: [], True: []}
    reference = None
    try:
        main.MODE = "admin"
        with tempfile.TemporaryDirectory(prefix="music-archive-metadata-bench-") as directory:
            for trial, enabled in enumerate((False, True, True, False)):
                main.DB = Path(directory)/f"{trial}.sqlite3"
                t, cpu = perf_counter(), process_time()
                with main.connect() as c:
                    assert main.import_json(c, raw, reuse_metadata=enabled) == (count, 0)
                elapsed, used = (perf_counter()-t)*1000, (process_time()-cpu)*1000
                digest = hashlib.sha256()
                with main.connect() as c:
                    for row in c.execute("SELECT * FROM plays ORDER BY id"):
                        digest.update(json.dumps(tuple(row), ensure_ascii=False, separators=(",",":")).encode())
                value = digest.hexdigest()
                if reference is None:
                    reference = value
                assert value == reference
                results[enabled].append(dict(ms=round(elapsed,3),cpu_ms=round(used,3)))
    finally:
        main.DB, main.MODE = old_db, old_mode
    print("Production import metadata benchmark "+json.dumps(dict(events=count,legacy=results[False],reused=results[True])))


def benchmark_cached_dashboard_zone():
    from app.dashboard_snapshot import ZONES
    revision = main._db_revision()
    base = main._calculate_stats("all","UTC","both","","")
    for zone in ZONES:
        if zone == "UTC":
            continue
        results = {False: [], True: []}
        reference = None
        for enabled in (False,True,True,False):
            t,cpu=perf_counter(),process_time()
            result = (main._calculate_dashboard_zone_from_cached(revision,zone,base) if enabled
                      else main._calculate_stats("all",zone,"both","",""))
            elapsed,used=(perf_counter()-t)*1000,(process_time()-cpu)*1000
            if reference is None:
                reference=result
            assert result == reference
            results[enabled].append(dict(ms=round(elapsed,3),cpu_ms=round(used,3)))
        print("Production cached dashboard zone benchmark "+json.dumps(dict(zone=zone,events=base["common"]["events"],independent=results[False],reused=results[True])))


def benchmark_native_quality():
    from app.analysis_key import analysis_params
    params = analysis_params("quality")
    results = {False: [], True: []}
    reference = None
    for enabled in (False, True, True, False):
        t, cpu = perf_counter(), process_time()
        value = main._calculate_analysis(params, quality_native=enabled)
        elapsed, used = (perf_counter()-t)*1000, (process_time()-cpu)*1000
        if reference is None:
            reference = value
        assert value == reference
        results[enabled].append(dict(ms=round(elapsed,3),python_cpu_ms=round(used,3)))
    print("Production native UTC quality benchmark "+json.dumps(dict(events=reference["history"]["events"],legacy=results[False],native=results[True])))


def benchmark_initial_import_indexes(count=100000):
    # Actual import path, including JSON decoding, hashing, deduplication, index
    # reconstruction and transaction commit. Fixture generation is outside timing.
    import hashlib
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    rows = [dict(ts=(start+timedelta(seconds=i*30)).isoformat(), ms_played=i%240000,
                 master_metadata_track_name=f"Track {i%30000}",
                 master_metadata_album_artist_name=f"Artist {i%5000}",
                 master_metadata_album_album_name=f"Album {i%10000}",
                 spotify_track_uri=f"spotify:track:{i%30000}", platform="android") for i in range(count)]
    raw = bytearray(json.dumps(rows+rows[::31], separators=(",",":")).encode())
    del rows
    old_db, old_mode, old_threshold = main.DB, main.MODE, main.DEFER_HISTORY_INDEX_BYTES
    results = {False: [], True: []}
    reference = None
    try:
        main.MODE = "admin"
        with tempfile.TemporaryDirectory(prefix="music-archive-index-bench-") as directory:
            for trial, enabled in enumerate((False, True, True, False)):
                main.DB = Path(directory)/f"{trial}.sqlite3"
                main.DEFER_HISTORY_INDEX_BYTES = 0 if enabled else main.MAX_BYTES+1
                t, cpu = perf_counter(), process_time()
                result = main.import_archive(raw, "history.json")
                elapsed, used = (perf_counter()-t)*1000, (process_time()-cpu)*1000
                assert result["plays"] == count
                digest = hashlib.sha256()
                with main.connect() as c:
                    for row in c.execute("SELECT * FROM plays ORDER BY id"):
                        digest.update(json.dumps(tuple(row), ensure_ascii=False, separators=(",",":")).encode())
                    assert c.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
                    definitions = dict(c.execute("SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='plays'"))
                    assert all(definitions[name] == sql for name,sql in main._HISTORY_SECONDARY_INDEXES.items())
                    c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                value = digest.hexdigest()
                if reference is None:
                    reference = value
                assert value == reference
                results[enabled].append(dict(ms=round(elapsed,3),cpu_ms=round(used,3),database_bytes=main.DB.stat().st_size))
            benchmark_shared_dashboard()
            benchmark_bridge_clocks()
            benchmark_analysis_snapshots()
            with sqlite3.connect(main.DB) as c:
                c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                c.execute("PRAGMA journal_mode=DELETE")
            main.MODE = "prod"
            try:
                benchmark_native_quality()
                benchmark_cached_dashboard_zone()
            finally:
                main.MODE = "admin"
    finally:
        main.DB, main.MODE, main.DEFER_HISTORY_INDEX_BYTES = old_db, old_mode, old_threshold
    print("Production initial import indexes benchmark "+json.dumps(dict(events=count, input_bytes=len(raw), legacy=results[False], deferred=results[True])))


def benchmark_insights_stream():
    script = main.ROOT.parent / "tests" / "benchmark-insights-stream.mjs"
    results = []
    for mode in ("legacy", "stream"):
        proc = subprocess.run(["node", f"--max-old-space-size={engine.NODE_HEAP_MIB}", str(script), mode, "2000000"],
                              check=True, capture_output=True, text=True, timeout=90)
        results.append(json.loads(proc.stdout))
    assert results[0]["hash"] == results[1]["hash"]
    print("Production Insights month streaming benchmark "+json.dumps(dict(legacy=results[0],stream=results[1])))


def benchmark_annual_stream():
    script = main.ROOT.parent / "tests" / "benchmark-annual-stream.mjs"
    for kind in ("history", "concentration", "lifecycle"):
        results = []
        for mode in ("legacy", "stream"):
            proc = subprocess.run(["node", f"--max-old-space-size={engine.NODE_HEAP_MIB}", str(script), kind, mode, "1000000"],
                                  check=True, capture_output=True, text=True, timeout=90)
            results.append(json.loads(proc.stdout))
        assert results[0]["hash"] == results[1]["hash"]
        print("Production annual streaming benchmark "+json.dumps(dict(kind=kind,legacy=results[0],stream=results[1])))


def benchmark_packed_annual():
    script = main.ROOT.parent / "tests" / "benchmark-packed-annual.mjs"
    for scope, metric in (("top", "ms"), ("all", "plays")):
        results = []
        for mode in ("legacy", "packed"):
            proc = subprocess.run(["node", f"--max-old-space-size={engine.NODE_HEAP_MIB}", str(script),
                                   mode, scope, metric, "1000000"],
                                  check=True, capture_output=True, text=True, timeout=90)
            results.append(json.loads(proc.stdout))
        assert results[0]["hash"] == results[1]["hash"]
        print("Production packed annual ranking benchmark "+json.dumps(dict(legacy=results[0],packed=results[1])))


def benchmark_search_early_filter():
    script = main.ROOT.parent / "tests" / "benchmark-search-early.mjs"
    for query in ("Rare", "Song"):
        results = []
        for mode in ("legacy", "early"):
            proc = subprocess.run(["node", f"--max-old-space-size={engine.NODE_HEAP_MIB}", str(script),
                                   mode, query, "1000000"], check=True, capture_output=True, text=True, timeout=90)
            results.append(json.loads(proc.stdout))
        assert results[0]["hash"] == results[1]["hash"]
        print("Production early search benchmark "+json.dumps(dict(legacy=results[0],early=results[1])))


def benchmark_profile_stream():
    script = main.ROOT.parent / "tests" / "benchmark-profile-stream.mjs"
    for type_ in ("transitions", "eras", "persistent"):
        results = []
        for mode in ("legacy", "stream"):
            proc = subprocess.run(["node", f"--max-old-space-size={engine.NODE_HEAP_MIB}", str(script),
                                   mode, type_, "1000000"], check=True, capture_output=True, text=True, timeout=90)
            results.append(json.loads(proc.stdout))
        assert results[0]["hash"] == results[1]["hash"]
        print("Production profile streaming benchmark "+json.dumps(dict(legacy=results[0],stream=results[1])))


def benchmark_sealed_rankings():
    script = main.ROOT.parent / "tests" / "benchmark-sealed-ranking.mjs"
    for variant in ("sequential", "permuted"):
        results = []
        for mode in ("packed", "sealed"):
            proc = subprocess.run(["node", f"--max-old-space-size={engine.NODE_HEAP_MIB}", str(script),
                                   mode, variant, "1000000"], check=True, capture_output=True, text=True, timeout=90)
            results.append(json.loads(proc.stdout))
        assert results[0]["hash"] == results[1]["hash"]
        print("Production sealed ranking benchmark "+json.dumps(dict(packed=results[0],sealed=results[1])))


def benchmark_full_cold_dashboard(count, ms_payload, plays_payload):
    t, cpu = perf_counter(), process_time()
    cold = main._calculate_stats("all", "Asia/Tokyo", "both", "", "")
    elapsed_ms = round((perf_counter()-t)*1000, 3)
    cpu_ms = round((process_time()-cpu)*1000, 3)
    assert cold["common"]["events"] == count
    assert {**cold["common"], **cold["ms"]} == ms_payload
    assert {**cold["common"], **cold["plays"]} == plays_payload
    print("Production full cold dashboard benchmark " + json.dumps(dict(
        events=count, zone="Asia/Tokyo", full_scan_ms=elapsed_ms,
        full_scan_cpu_ms=cpu_ms, exact_endpoint_parity=True)))


def run(count, distinct=3000):
    benchmark_audited_history_projections()
    benchmark_coverage_scopes()
    benchmark_collection_projection()
    benchmark_playlist_summary_pages()
    benchmark_album_transport()
    benchmark_compact_top_rows()
    benchmark_library_counts()
    benchmark_playlist_content_groups()
    benchmark_public_timestamps()
    benchmark_import_timestamps()
    if distinct not in (3000, 100000):
        raise ValueError("Choose 3000 or 100000 track identities")
    artist_count = 500 if distinct == 3000 else 10000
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
                     master_metadata_track_name=f"Song {n % distinct}", master_metadata_album_artist_name=f"Artist {n % artist_count}",
                     master_metadata_album_album_name="Album", spotify_track_uri=f"spotify:track:{n % distinct}", skipped=False,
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
        sample = json.dumps([dict(ts=(start + timedelta(seconds=i)).isoformat(), ms_played=i, master_metadata_track_name=f"Song {i}") for i in range(25000)]).encode()
        parser_times = {"native_ms": [], "scanner_ms": []}
        for limits in ((0, None), (None, 0)):
            for native_limit in limits:
                t = perf_counter()
                records_count = sum(1 for _ in main.iter_history_records(sample, native_limit=native_limit))
                elapsed = round((perf_counter()-t)*1000)
                assert records_count == 25000
                parser_times["native_ms" if native_limit is None else "scanner_ms"].append(elapsed)
        print("Production JSON parser benchmark " + json.dumps(dict(events=25000, **parser_times)))
        with sqlite3.connect(main.DB) as conn:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            conn.execute("PRAGMA journal_mode=DELETE")
        main.MODE = "prod"
        node_profiles = []
        with node_endpoint_profile(Path(directory)/"node-metrics.jsonl") as collect, TestClient(main.app) as client:
            def timed(path, field, expected, *, capture=False):
                start_time = perf_counter()
                response = client.get(path)
                assert response.status_code == 200, (response.status_code, response.text[:300])
                payload = response.json()
                assert payload[field] == expected
                elapsed = round((perf_counter() - start_time) * 1000)
                children = collect()
                if path.startswith("/api/analysis"):
                    node_profiles.append(dict(request=path, elapsed_ms=elapsed, children=children))
                return (elapsed, payload) if capture else elapsed
            utc = timed("/api/stats", "total_ms", count * 1000)
            tokyo, tokyo_ms_payload = timed("/api/stats?tz=Asia%2FTokyo", "events", count, capture=True)
            metric_switch, tokyo_plays_payload = timed("/api/stats?tz=Asia%2FTokyo&metric=plays", "events", count, capture=True)
            year_start = (datetime(2016,1,1,tzinfo=timezone.utc)-start).days*144
            year_end = (datetime(2017,1,1,tzinfo=timezone.utc)-start).days*144
            expected_year = max(0,min(count,year_end)-min(count,year_start))
            filtered = timed("/api/stats?year=2016","events",expected_year)
            artist_events = max(0,(count-1-42)//artist_count+1)
            entity = timed("/api/analysis?kind=entity&type=artists&entity=Artist%2042","plays",artist_events)
            track_lifecycle, track_lifecycle_payload = timed("/api/analysis?kind=track-lifecycle&entity=spotify%3Atrack%3A0", "plays", (count-1)//distinct+1, capture=True)
            track_lifecycle_cached = timed("/api/analysis?kind=track-lifecycle&entity=spotify%3Atrack%3A0", "plays", (count-1)//distinct+1)
            assert sum(r["ms"] for r in track_lifecycle_payload["series"]["weekly"]) == ((count-1)//distinct+1)*1000
            assert main._activity_days.peek(main._activity_revision(), "prod") is not None
            print("Selected lifecycle benchmark " + json.dumps(dict(events=count, selected_plays=track_lifecycle_payload["plays"], cold_ms=track_lifecycle, cached_ms=track_lifecycle_cached, result_bytes=len(json.dumps(track_lifecycle_payload)))))
            quality = timed("/api/analysis?kind=quality", "observed_months", (datetime(2015,1,1)+timedelta(minutes=(count-1)*10)).year*12+(datetime(2015,1,1)+timedelta(minutes=(count-1)*10)).month-2015*12)
            insights = timed("/api/analysis?kind=insights", "plays", count)
            cached = timed("/api/analysis?kind=insights", "plays", count)
            collection = timed("/api/analysis?kind=collection-listening&mode=outside", "history_events", count)
            archaeology = timed("/api/analysis?kind=archaeology", "identities", min(count,distinct))
            chaos = timed("/api/analysis?kind=musical-chaos&mode=listening", "entries", count)
            last = start + timedelta(minutes=(count-1)*10)
            months = (last.year-start.year)*12+last.month-start.month+1
            profile = timed("/api/analysis?kind=musical-profile&mode=eras&type=transitions", "observed_months", months)
            lifecycle = timed("/api/analysis?kind=lifecycle&mode=tracks", "events", count)
            concentration = timed("/api/analysis?kind=concentration&mode=tracks", "events", count)
            # Verify whole-history ranking and recap paths now stream rather than materialize events.
            ranking = timed("/api/analysis?kind=ranking-history&type=tracks", "coverage_start", "2015-01-01")
            expected_matches = sum("42" in str(i) or "42" in str(i%artist_count) for i in range(min(count, distinct)))
            search = timed("/api/analysis?kind=search&type=tracks&q=Song%2042", "total", expected_matches)
            recap = timed("/api/analysis?kind=recap&start_a=2015-01-01&end_a="+last.date().isoformat(), "plays", count)
        # Compare on the same imported database and same bounded date range.
        modes = ("legacy","reference","rollup")
        calendar_times = {mode: [] for mode in modes}
        calendar_cpu = {mode: [] for mode in modes}
        for order in (modes, modes[::-1]):
            values = []
            for mode in order:
                t, cpu = perf_counter(), process_time()
                values.append(main._calculate_stats("all","UTC","both","2019-12-31","2015-01-01",calendar_refs=mode!="legacy",calendar_rollup=mode=="rollup"))
                calendar_times[mode].append(round((perf_counter()-t)*1000,3))
                calendar_cpu[mode].append(round((process_time()-cpu)*1000,3))
            assert values[0] == values[1] == values[2]
        print("Production calendar reference benchmark "+json.dumps(dict(events=values[0]["common"]["events"],legacy_ms=calendar_times["legacy"],reference_ms=calendar_times["reference"],legacy_cpu_ms=calendar_cpu["legacy"],reference_cpu_ms=calendar_cpu["reference"])))
        print("Production daily calendar rollup benchmark "+json.dumps(dict(events=values[0]["common"]["events"],reference_ms=calendar_times["reference"],rollup_ms=calendar_times["rollup"],reference_cpu_ms=calendar_cpu["reference"],rollup_cpu_ms=calendar_cpu["rollup"])))
        # Compare on the same database and range; retain only public result
        # objects between trials. RSS below remains an overall process peak.
        identity_ms, identity_cpu = {False: [], True: []}, {False: [], True: []}
        for order in ((False,True),(True,False)):
            values = []
            for enabled in order:
                t, cpu = perf_counter(), process_time()
                values.append(main._calculate_stats("all","UTC","both","2019-12-31","2015-01-01",compact_identities=enabled))
                identity_ms[enabled].append(round((perf_counter()-t)*1000,3))
                identity_cpu[enabled].append(round((process_time()-cpu)*1000,3))
            assert values[0] == values[1]
        print("Production compact identity benchmark " + json.dumps(dict(events=values[0]["common"]["events"],legacy_ms=identity_ms[False],compact_ms=identity_ms[True],legacy_cpu_ms=identity_cpu[False],compact_cpu_ms=identity_cpu[True],legacy_row_bytes=sys.getsizeof(dict(key="",name="",artist=None,ms=0,plays=0)),compact_row_bytes=sys.getsizeof(["","",None,0,0]))))
        # Fixed metadata identity path: compare with the existing compact counters.
        fixed_times, fixed_cpu = {False: [], True: []}, {False: [], True: []}
        for order in ((False,True),(True,False)):
            values = []
            for enabled in order:
                t, cpu = perf_counter(), process_time()
                values.append(main._calculate_stats("all","UTC","both","2019-12-31","2015-01-01",fixed_identity_metadata=enabled))
                fixed_times[enabled].append(round((perf_counter()-t)*1000,3))
                fixed_cpu[enabled].append(round((process_time()-cpu)*1000,3))
            assert values[0] == values[1]
        print("Production fixed identity metadata benchmark "+json.dumps(dict(events=values[0]["common"]["events"],legacy_ms=fixed_times[False],fixed_ms=fixed_times[True],legacy_cpu_ms=fixed_cpu[False],fixed_cpu_ms=fixed_cpu[True])))
        # Thirteen distinct cold Node analyses and two cached repeats.
        # Check each request, not just the total: a missing cold child must
        # never be compensated by an unexpected subprocess on a cache hit.
        measured = [child for item in node_profiles for child in item["children"]]
        if sys.platform.startswith("linux"):
            assert len(node_profiles) == 15, node_profiles
            assert len(measured) == 13, node_profiles
            seen = set()
            for item in node_profiles:
                request = item["request"]
                assert len(item["children"]) == (0 if request in seen else 1), item
                seen.add(request)
            assert all(child["exit_code"] == 0 and child["rss_source"] == "linux-vmhwm" for child in measured)
        actual_peaks = [child["max_rss_kib"] for child in measured if child["rss_source"] == "linux-vmhwm"]
        print("Production Node endpoint profiles "+json.dumps(dict(profiles=node_profiles)))
        parent_usage = resource.getrusage(resource.RUSAGE_SELF)
        child_usage = resource.getrusage(resource.RUSAGE_CHILDREN)
        print("Production benchmark " + json.dumps(dict(
            events=count, distinct_track_fixture=distinct, import_ms=import_ms, database_bytes=main.DB.stat().st_size,
            utc_stats_ms=utc, tokyo_stats_ms=tokyo, tokyo_metric_switch_ms=metric_switch, filtered_year_stats_ms=filtered, entity_ms=entity, quality_ms=quality, insights_ms=insights, cached_insights_ms=cached, collection_ms=collection, archaeology_ms=archaeology, chaos_ms=chaos, profile_ms=profile, lifecycle_ms=lifecycle, concentration_ms=concentration, ranking_history_ms=ranking, search_ms=search, recap_ms=recap,
            python_peak_rss_mib=round(parent_usage.ru_maxrss / 1024),
            child_peak_rss_mib=round(child_usage.ru_maxrss / 1024),
            child_peak_rss_source="getrusage-children-parent-peak-possible",
            node_peak_rss_mib=round(max(actual_peaks)/1024,2) if actual_peaks else None,
            node_peak_rss_source="linux-vmhwm" if actual_peaks else None,
            python_cpu_seconds=round(parent_usage.ru_utime+parent_usage.ru_stime,3),
            children_cpu_seconds=round(child_usage.ru_utime+child_usage.ru_stime,3),
            node_heap_limit_mib=engine.NODE_HEAP_MIB,
            analysis_slots=main.ANALYSIS_CONCURRENCY)))
        # Measure an independent full scan after the existing aggregate metrics.
        # Bypass the application cache and snapshot reuse, not the OS page cache.
        benchmark_full_cold_dashboard(count, tokyo_ms_payload, tokyo_plays_payload)
    # Keep diagnostic child processes out of the main stress RSS/CPU totals.
    benchmark_initial_import_indexes()
    benchmark_import_metadata()
    benchmark_insights_stream()
    benchmark_annual_stream()
    benchmark_packed_annual()
    benchmark_search_early_filter()
    benchmark_profile_stream()
    benchmark_sealed_rankings()



def benchmark_public_timestamps(count=250000):
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    values = [(start + timedelta(seconds=i*30, microseconds=(i%3)*123456)).isoformat() for i in range(count)]
    wall, cpu = {False: [], True: []}, {False: [], True: []}
    for order in ((False, True), (True, False)):
        results = []
        for enabled in order:
            t, c = perf_counter(), process_time()
            results.append([main.public_timestamp(v, fast=enabled) for v in values])
            wall[enabled].append(round((perf_counter()-t)*1000,3))
            cpu[enabled].append(round((process_time()-c)*1000,3))
        assert results[0] == results[1]
    print("Production timestamp formatting benchmark " + json.dumps(dict(events=count,legacy_ms=wall[False],fast_ms=wall[True],legacy_cpu_ms=cpu[False],fast_cpu_ms=cpu[True])))



def benchmark_import_timestamps(count=250000):
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    values = [(start + timedelta(seconds=i*30,microseconds=(i%3)*123456)).isoformat() for i in range(count)]
    values = [value.replace("+00:00","Z") if i%2 else value for i,value in enumerate(values)]
    cpu, wall = {False: [], True: []}, {False: [], True: []}
    for order in ((False,True),(True,False)):
        outputs = []
        for enabled in order:
            t, c = perf_counter(), process_time()
            outputs.append([main.timestamp(value,fast=enabled) for value in values])
            wall[enabled].append(round((perf_counter()-t)*1000,3))
            cpu[enabled].append(round((process_time()-c)*1000,3))
        assert outputs[0] == outputs[1]
    print("Production import timestamp benchmark " + json.dumps(dict(events=count,legacy_ms=wall[False],fast_ms=wall[True],legacy_cpu_ms=cpu[False],fast_cpu_ms=cpu[True])))


if __name__ == "__main__":
    run(int(sys.argv[1]) if len(sys.argv) > 1 else 100_000, int(sys.argv[2]) if len(sys.argv) > 2 else 3000)


# Diagnostic helper callable independently of the full database stress test.
def benchmark_core_transport(count=100000):
    from app.engine import run_analysis
    from datetime import datetime, timedelta, timezone
    from time import perf_counter
    from pathlib import Path
    import json
    start=datetime(2024,1,1,tzinfo=timezone.utc)
    script=Path(__file__).resolve().parents[1]/"app"/"analysis-cli.mjs"
    def rows(core):
        for i in range(count):
            ts=(start+timedelta(seconds=i*30)).isoformat(timespec="milliseconds").replace("+00:00","Z")
            row=(ts,f"spotify:track:{i%10000}",f"Track {i%10000}",f"Artist {i%1000}")
            yield (*row,1000) if core else (*row,f"Album {i%1000}",1000,False,"windows")
    full_ms,core_ms=[],[]
    params=dict(kind="concentration",mode="tracks",tz="UTC")
    for order in ((False,True),(True,False)):
        values=[]
        for core in order:
            t=perf_counter()
            values.append(run_analysis(script,params,[],rows(core),ordered=True,packed="core" if core else True))
            (core_ms if core else full_ms).append((perf_counter()-t)*1000)
        assert values[0]==values[1]
    size=lambda core:sum(len(json.dumps(row,ensure_ascii=False,separators=(",",":")).encode())+1 for row in rows(core))
    print("Core transport benchmark "+json.dumps(dict(events=count,full_ms=full_ms,core_ms=core_ms,full_payload_bytes=size(False),core_payload_bytes=size(True))))


def benchmark_hour_projection(count=250000):
    from app.query_scope import local_hour_projection
    from zoneinfo import ZoneInfo
    start=datetime(2024,3,25,tzinfo=timezone.utc)
    rows=[(start+timedelta(seconds=i*30)).isoformat() for i in range(count)]
    for name in ("Europe/Paris","Asia/Tokyo"):
        old,new=[],[]
        for order in ((False,True),(True,False)):
            values=[]
            for enabled in order:
                clock=local_hour_projection(ZoneInfo(name),enabled)
                t=perf_counter()
                values.append([clock(ts) for ts in rows])
                (new if enabled else old).append((perf_counter()-t)*1000)
            assert values[0]==values[1]
        print("Production hour projection benchmark "+json.dumps(dict(zone=name,events=count,legacy_ms=old,reused_ms=new)))
