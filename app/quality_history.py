"""Exact UTC history quality counts without transporting every row to Node."""
from time import monotonic
import subprocess


def quality_history_utc(rows, timestamp, *, timeout=60):
    # The shared JS reducer still owns collection metrics and non-UTC clocks.
    # Preserve public_timestamp validation even for non-music observations.
    events = positive = spotify = local = artists = albums = shuffles = platforms = 0
    first = last = previous_day = None
    months = set()
    deadline = monotonic() + timeout
    for i, (ts, uri, artist, album, ms, shuffle, platform) in enumerate(rows):
        if i % 4096 == 0 and monotonic() >= deadline:
            raise subprocess.TimeoutExpired("quality history", timeout)
        stamp = timestamp(ts)
        if stamp is None:
            return None
        # SQLite's usual normalized types have identical Python/JS truthiness.
        # Nonstandard legacy rows retain the shared reference bridge.
        if (uri is not None and not isinstance(uri, str)
                or artist is not None and not isinstance(artist, str)
                or album is not None and not isinstance(album, str)
                or platform is not None and not isinstance(platform, str)
                or not isinstance(ms, int)
                or shuffle is not None and not isinstance(shuffle, int)):
            return None
        is_spotify = bool(uri and uri.startswith("spotify:track:"))
        is_local = bool(uri and uri.startswith("spotify:local:"))
        if uri and not (is_spotify or is_local):
            continue
        events += 1
        positive += ms > 0
        spotify += is_spotify
        local += is_local
        artists += bool(artist)
        albums += bool(album)
        shuffles += shuffle is not None
        platforms += bool(platform)
        day = stamp[:10]
        if day != previous_day:
            previous_day = day
            months.add(day[:7])
            if first is None or day < first:
                first = day
            if last is None or day > last:
                last = day
    if monotonic() >= deadline:
        raise subprocess.TimeoutExpired("quality history", timeout)
    observed = sorted(months)
    gaps, missing, gap_count = [], 0, 0
    def index(month):
        return int(month[:4]) * 12 + int(month[5:7])
    for a, b in zip(observed, observed[1:]):
        n = index(b) - index(a) - 1
        if n > 0:
            missing += n
            gap_count += 1
            if len(gaps) < 100:
                gaps.append(dict(after=a, before=b, months=n))
    return dict(history=dict(events=events, positive=positive, spotify_uri=spotify, local_uri=local,
                             artist=artists, album=albums, shuffle=shuffles, platform=platforms,
                             first=first, last=last),
                observed_months=len(observed), unobserved_months=missing, gaps=gaps, gap_count=gap_count)
