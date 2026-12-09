"""Private exact local calendar accumulators for shared offline dashboard scans."""
from collections import Counter
from datetime import date

from .query_scope import local_hour_projection


class LocalCalendar:
    def __init__(self, zone):
        self.zone = zone
        # UTC statistics intentionally use the stored wall-clock date/hour,
        # including legacy offsets; match that path rather than converting.
        self.project = (lambda ts: (ts[:10], int(ts[11:13]))) if zone.key == "UTC" else local_hour_projection(zone)
        self.days = {}
        self.heat = [[0] * 24 for _ in range(7)]
        self.last_day = self.last_bucket = None

    def add(self, ts, ms):
        # Project even zero-duration observations to keep the same timestamp
        # validation semantics as the independent statistics scan.
        day, hour = self.project(ts)
        if ms <= 0:
            return
        bucket = self.last_bucket if day == self.last_day else self.days.get(day)
        if bucket is None:
            bucket = self.days[day] = [date.fromisoformat(day).weekday(), 0]
        self.last_day, self.last_bucket = day, bucket
        bucket[1] += ms
        self.heat[bucket[0]][hour] += ms

    def fields(self):
        days = {k: v[1] for k, v in self.days.items()}
        months, years, weeks = Counter(), Counter(), Counter()
        for day, ms in days.items():
            wk = date.fromisoformat(day).isocalendar()
            years[str(int(day[:4]))] += ms
            months[day[:7]] += ms
            weeks[f"{wk.year}-W{wk.week:02}"] += ms

        def series(d):
            return [dict(label=k, ms=v) for k, v in sorted(d.items())]

        def record(d):
            return dict(label=min(d, key=lambda k: (-d[k], k)), ms=max(d.values())) if d else None

        return dict(months=series(months), years=series(years), days=series(days),
                    records={k: record(v) for k, v in (("day", days), ("week", weeks), ("month", months), ("year", years))},
                    heat=self.heat, tz=self.zone.key)
