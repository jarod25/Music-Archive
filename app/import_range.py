"""Optional inclusive local calendar-day bounds for new listening imports."""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def listening_import_range(since="", until="", tz="UTC"):
    """Build a predicate for normalized UTC playback-end timestamps.

    Empty bounds are unbounded. Existing rows and non-listening sources are
    never filtered or removed; the original source file is not modified.
    """
    try:
        if not isinstance(tz, str) or not tz or len(tz) > 100:
            raise ValueError
        zone = ZoneInfo(tz)
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise ValueError("Invalid import time zone.") from exc

    def bound(value):
        if not isinstance(value, str) or len(value) != 10:
            raise ValueError("Invalid import date range.")
        try:
            day = date.fromisoformat(value)
        except ValueError as exc:
            raise ValueError("Invalid import date range.") from exc
        if day.isoformat() != value:
            raise ValueError("Invalid import date range.")
        return day

    lower = bound(since) if since != "" else None
    upper = bound(until) if until != "" else None
    if lower and upper and lower > upper:
        raise ValueError("Invalid import date range.")
    if lower is None and upper is None:
        return None

    # Offsets are strictly less than 24h. Only UTC days adjacent to either
    # bound can require conversion; avoid per-event zone work for multi-year
    # archives. All inputs are normalized UTC. The predicate never hashes rows.
    before = (lower - timedelta(days=1)).isoformat() if lower and lower > date.min else since
    after = (upper + timedelta(days=1)).isoformat() if upper and upper < date.max else until

    def includes(ts):
        day = ts[:10]
        if tz == "UTC":
            return (not since or day >= since) and (not until or day <= until)
        if (since and day < before) or (until and day > after):
            return False
        if (not since or day > since) and (not until or day < until):
            return True
        try:
            local = datetime.fromisoformat(ts).astimezone(zone).date()
        except OverflowError as exc:
            raise ValueError("Invalid import date range.") from exc
        return (lower is None or local >= lower) and (upper is None or local <= upper)

    return includes
