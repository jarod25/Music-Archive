"""Exact query scopes for normalized UTC SQLite timestamps.

Use indexed UTC bounds to narrow candidates, then apply exact local-day filtering.
Only UTC January 1 / December 31 can cross a local year boundary because Python
timezone offsets are strictly less than 24 hours.
"""
from datetime import date, datetime, timedelta, timezone
import json


def history_bounds(c):
    first = c.execute("SELECT ts FROM plays ORDER BY ts LIMIT 1").fetchone()
    last = c.execute("SELECT ts FROM plays ORDER BY ts DESC LIMIT 1").fetchone()
    return first[0] if first else None, last[0] if last else None


def available_years(c, zone, first):
    years = set()
    current = first
    while current:
        year = int(current[:4])
        prefix = f"{year:04d}"
        if zone.key == "UTC":
            years.add(str(year))
        else:
            if c.execute("SELECT 1 FROM plays WHERE ts>=? AND ts<? LIMIT 1", (prefix+"-01-02", prefix+"-12-31")).fetchone():
                years.add(str(year))
            for start, end in ((prefix+"-01-01", prefix+"-01-02"), (prefix+"-12-31", prefix+"-12-32")):
                for (ts,) in c.execute("SELECT ts FROM plays WHERE ts>=? AND ts<?", (start, end)):
                    years.add(str(datetime.fromisoformat(ts).astimezone(zone).year))
        if year == 9999:
            break
        next_row = c.execute("SELECT ts FROM plays WHERE ts>=? ORDER BY ts LIMIT 1", (f"{year+1:04d}-01-01",)).fetchone()
        current = next_row[0] if next_row else None
    return years


def intersect_dates(year, lower, upper):
    if year != "all":
        first, last = date(int(year), 1, 1), date(int(year), 12, 31)
        lower = max(lower, first) if lower else first
        upper = min(upper, last) if upper else last
    return lower, upper


def coarse_date_clause(lower, upper, utc):
    if lower and upper and lower > upper:
        return " WHERE 0", ()
    terms, args = [], []
    if lower:
        left = lower if utc or lower == date.min else lower - timedelta(days=1)
        terms.append("ts>=?")
        args.append(left.isoformat())
    if upper:
        days = 1 if utc else 2
        if (date.max - upper).days >= days:
            terms.append("ts<?")
            args.append((upper + timedelta(days=days)).isoformat())
    return (" WHERE " + " AND ".join(terms) if terms else ""), tuple(args)



def coverage_scoped_ranges(c, params):
    """Disjoint UTC date ranges retaining exact local coverage for recap/comparison.

    Imported timestamps are normalized UTC. With offsets strictly under 24h,
    the first/last two UTC calendar days contain the local date extrema.
    Return None to retain the original scan for invalid, extreme, or full
    ranges. The caller holds a single read transaction for bounds and rows.
    """
    kind = params.get("kind")
    if kind not in ("recap", "ranking-comparison"):
        return None
    fields = [("start_a", "end_a")]
    if kind == "ranking-comparison":
        fields.append(("start_b", "end_b"))
    try:
        ranges = []
        for a, b in fields:
            lo, hi = date.fromisoformat(params[a]), date.fromisoformat(params[b])
            if lo.isoformat() != params[a] or hi.isoformat() != params[b] or lo > hi:
                return None
            ranges.append((lo, hi))
        first, last = history_bounds(c)
        if first is None:
            return []
        start, end = date.fromisoformat(first[:10]), date.fromisoformat(last[:10])
        # Stay on the original path for noncanonical boundary rows or local
        # dates near the JS Gregorian era / Python datetime boundaries.
        if not all(ts.endswith("+00:00") and "T" in ts for ts in (first, last)):
            return None
        utc = params["tz"] == "UTC"
        if not utc and (start.year <= 1 or end.year >= 9999):
            return None
    except (ValueError, TypeError, KeyError):
        return None

    padding = 0 if utc else 1
    def before(d):
        return d - timedelta(days=min(padding, (d - date.min).days))
    def after(d):
        return d + timedelta(days=min(padding, (date.max - d).days))
    intervals = [(max(start, before(lo)), min(end, after(hi))) for lo, hi in ranges]
    intervals.extend(((start, min(end, after(start))), (max(start, before(end)), end)))
    merged = []
    for lo, hi in sorted(intervals):
        if lo > hi:
            continue
        if merged and (lo - merged[-1][1]).days <= 1:
            merged[-1] = (merged[-1][0], max(merged[-1][1], hi))
        else:
            merged.append((lo, hi))
    if merged == [(start, end)]:
        return None
    return merged


def coverage_scoped_queries(c, params, clause="", args=()):
    ranges = coverage_scoped_ranges(c, params)
    if ranges is None:
        return [(clause, args)]
    return [coarse_date_clause(lo, hi, True) for lo, hi in ranges]


def _pair(value):
    try:
        pair = json.loads(value)
        if isinstance(pair, list) and len(pair) == 2 and all(isinstance(item, str) for item in pair):
            return pair
    except (ValueError, RecursionError):
        pass
    return None


def _metadata_match(column, value, unknown):
    # column is a fixed internal identifier; all metadata values are bound.
    if value == unknown:
        return f"({column}=? OR {column} IS NULL OR {column}='')", (value,)
    return f"{column}=?", (value,)


def entity_clause(kind, entity):
    """Superset of the exact JS identity match, including missing metadata."""
    if kind == "artists":
        clause, args = _metadata_match("artist", entity, "Unknown artist")
        return " WHERE ms>0 AND " + clause, args
    if kind == "albums":
        pair = _pair(entity)
        if pair is None:
            return " WHERE 0", ()
        artist, a = _metadata_match("artist", pair[0], "Unknown artist")
        album, b = _metadata_match("album", pair[1], "Unknown album")
        return f" WHERE ms>0 AND {artist} AND {album}", a+b
    if kind == "tracks":
        pair = _pair(entity)
        if pair is None:
            return " WHERE ms>0 AND uri=?", (entity,)
        artist, a = _metadata_match("artist", pair[0], "Unknown artist")
        return f" WHERE ms>0 AND (uri=? OR ((uri IS NULL OR uri='') AND {artist} AND title=?))", (entity,)+a+(pair[1],)
    return "", ()


def local_hour_projection(zone, reuse=True):
    """Request-local projection; preserve the general path outside known rules."""
    def general(dt):
        local = dt.astimezone(zone)
        return local.date().isoformat(), local.hour

    if not reuse or zone.key not in ("Asia/Tokyo", "Europe/Paris"):
        return lambda ts: general(datetime.fromisoformat(ts))

    last_day = table = None

    def project(ts):
        nonlocal last_day, table
        dt = datetime.fromisoformat(ts)
        # The audited Tokyo/Paris interval has whole-hour offsets and at
        # most one offset transition per UTC day. Always parse timestamps;
        # legacy offsets and dates outside the interval use exact conversion.
        if dt.tzinfo is not timezone.utc or not 1970 <= dt.year <= 2026:
            return general(dt)
        day = dt.date()
        if day != last_day:
            last_day = day
            start = dt.replace(hour=0, minute=0, second=0, microsecond=0)
            first = start.astimezone(zone)
            last = start.replace(hour=23, minute=59, second=59, microsecond=999999).astimezone(zone)
            if first.utcoffset() == last.utcoffset() and first.minute == first.second == 0:
                first_day, last_local_day = first.date().isoformat(), last.date().isoformat()
                hour = first.hour
                table = tuple((first_day if i + hour < 24 else last_local_day, (i + hour) % 24)
                              for i in range(24))
            else:
                # Transition days are rare; keep exact conversion on them.
                table = None
        return table[dt.hour] if table is not None else general(dt)

    return project
