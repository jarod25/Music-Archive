"""Optional local-only comparison of actual DEV and PROD API results."""
import json
import subprocess
import tempfile
from pathlib import Path

ZONES = ("UTC", "Asia/Tokyo", "Europe/Paris")
MAX_LINE = 32 * 1024 * 1024


def request_matrix(dashboard):
    """Choose periods and a search/entity probe from local coverage, not fixtures."""
    years = dashboard["available_years"]
    if not years:
        raise ValueError("No observed years for edition reconciliation")
    latest, prior = years[-1], years[-2] if len(years) > 1 else years[-1]
    start_a, end_a = latest.zfill(4)+"-01-01", latest.zfill(4)+"-12-31"
    start_b, end_b = prior.zfill(4)+"-01-01", prior.zfill(4)+"-12-31"
    artists = [r["key"] for r in dashboard["artists"] if len(r["key"]) <= 2000][:2] or ["Unknown artist"]
    q = artists[0][:500].strip() or "Unknown artist"
    requests = []
    def add(route, **params):
        requests.append(dict(route=route, params=params))
    for zone in ZONES:
        for metric in ("ms", "plays"):
            add("stats", tz=zone, metric=metric)
    add("stats", year=latest, tz="Asia/Tokyo")
    add("stats", year=prior, tz="Europe/Paris", metric="plays")
    for zone in ZONES:
        for kind in ("history", "insights", "quality"):
            add("analysis", kind=kind, tz=zone)
    variants = [
        ("ranking-history", dict(type="tracks")),
        ("ranking-history", dict(type="artists", metric="plays")),
        ("ranking-history", dict(type="albums", scope="all")),
        ("ranking-history", dict(type="tracks", q=q)),
        ("multi-artists", dict(selected=json.dumps(artists, ensure_ascii=False))),
        ("search", dict(q=q)),
        ("recap", dict(start_a=start_a, end_a=end_a)),
        ("ranking-comparison", dict(start_a=start_b, end_a=end_b, start_b=start_a, end_b=end_a)),
        ("decades", dict(start_a=start_a, end_a=end_a)),
        ("entity", dict(type="artists", entity=artists[0])),
        ("archaeology", dict(mode="rediscovered")),
        ("time-machine", dict(start_a=dashboard["history_end"][:10])),
        *(("musical-profile", dict(mode=mode, type=type_)) for mode, type_ in
          (("eras", "eras"), ("eras", "transitions"), ("eras", "drift"), ("dna", "years"), ("dna", "persistent"), ("dna", "movement"))),
        ("musical-chaos", dict(mode="listening")),
        ("lifecycle", dict(mode="tracks", type="years")),
        ("lifecycle", dict(mode="artists", type="cohorts")),
        ("concentration", dict(mode="tracks", metric="ms")),
        ("concentration", dict(mode="artists", metric="plays")),
        ("collection-listening", dict(mode="outside")),
        ("classifications", dict(mode="listening", type="genre")),
        ("track-candidates", dict(mode="all")),
        ("playlist-diversity", dict(mode="entries")),
    ]
    for kind, params in variants:
        add("analysis", kind=kind, **params)
    return requests


def compare_private_editions(path, events, excluded, duplicates):
    """Call only against a disposable read-only PROD archive already imported."""
    from app import main
    from app.engine import NODE_HEAP_MIB
    if main.MODE != "prod":
        raise ValueError("Edition reconciliation requires read-only PROD mode")
    requests = request_matrix(main.stats())
    script = Path(__file__).with_name("private-edition-parity.mjs")
    def read(stream):
        line = stream.readline(MAX_LINE+1)
        if not line or len(line)>MAX_LINE:
            raise ValueError("Invalid private DEV response")
        return json.loads(line)
    # Temporary anonymous file bounds Python buffering to one response. The
    # child limits each line; neither raw records nor API results are printed.
    with tempfile.TemporaryFile(mode="w+b") as output:
        subprocess.run(["node", f"--max-old-space-size={NODE_HEAP_MIB}", str(script), str(path.resolve())],
                       input=json.dumps(requests, ensure_ascii=False).encode(), stdout=output,
                       stderr=subprocess.DEVNULL, timeout=300, check=True)
        output.seek(0)
        for plays, repeated in ((events, duplicates), (0, events+duplicates)):
            if read(output) != dict(plays=plays, excluded=excluded, duplicates=repeated, warnings=0):
                raise ValueError("DEV import reconciliation failed")
        for request in requests:
            params = request["params"]
            expected = read(output)
            actual = main.stats(**params) if request["route"] == "stats" else main.aggregate_analysis(**params)
            if actual != expected:
                # Never put a private query, title, identity or result in errors.
                raise ValueError("DEV/PROD response mismatch: "+params.get("kind", "stats"))
        if output.read(1):
            raise ValueError("Unexpected private DEV response")
    return len(requests)
