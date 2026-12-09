"""Offline disposable SQLite and DEV backup reconciliation; no private logs."""
import json
import sqlite3
import subprocess
from contextlib import closing
from itertools import zip_longest
from pathlib import Path
from time import perf_counter


def quote(identifier):
    return '"'+identifier.replace('"', '""')+'"'


def sqlite_roundtrip(source, destination):
    """Use SQLite's backup API, then compare schema and every stored row."""
    if destination.exists():
        raise ValueError("Backup destination must not exist")
    start = perf_counter()
    with closing(sqlite3.connect(source.resolve().as_uri()+"?mode=ro", uri=True)) as original, closing(sqlite3.connect(destination)) as restored:
        original.backup(restored)
        backup_ms = round((perf_counter()-start)*1000, 2)
        if restored.execute("PRAGMA integrity_check").fetchone() != ("ok",):
            raise ValueError("Backup integrity mismatch")
        schema_sql = "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name"
        schema = original.execute(schema_sql).fetchall()
        if restored.execute(schema_sql).fetchall() != schema:
            raise ValueError("Backup schema mismatch")
        sentinel = object()
        tables = [name for kind,name,*_ in schema if kind == "table" and not name.startswith("sqlite_")]
        for name in tables:
            table = quote(name)
            columns = original.execute(f"PRAGMA table_info({table})").fetchall()
            primary = sorted((r[5],r[1]) for r in columns if r[5])
            order = ",".join(quote(column) for _,column in primary) or "rowid"
            sql = f"SELECT * FROM {table} ORDER BY {order}"
            if any(a != b for a,b in zip_longest(original.execute(sql),restored.execute(sql),fillvalue=sentinel)):
                raise ValueError("Backup content mismatch")
    return dict(bytes=destination.stat().st_size,backup_ms=backup_ms,tables=len(tables))


def compare_private_backups(path, database, destination, events, total_ms, *, collections=None):
    from app.engine import NODE_HEAP_MIB
    sql = sqlite_roundtrip(database, destination)
    script = Path(__file__).with_name("private-backup-parity.mjs")
    args = ["node", f"--max-old-space-size={NODE_HEAP_MIB}", str(script), str(path.resolve()), str(events), str(total_ms)]
    if collections is not None:
        args.append(str(collections.resolve()))
    result = subprocess.run(args,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=300, check=True)
    if len(result.stdout)>4096:
        raise ValueError("Unexpected private backup summary")
    dev = json.loads(result.stdout)
    if set(dev) != {"json", "gzip"}:
        raise ValueError("Unexpected private backup formats")
    return dict(sqlite=sql, dev=dev)
