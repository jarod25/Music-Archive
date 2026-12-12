"""Conservative semantic cache keys for explicitly audited research reducers.

Call after public request validation and internal page planning. Unknown kinds
retain their entire argument set. Never remove a parameter read by a reducer.
"""
_FIELDS = {
    "library": ("id",),
    "collection-listening": ("id", "mode", "q", "offset", "_page_size"),
    "genealogy": ("id", "mode", "q", "offset", "_page_size"),
    "track-candidates": ("id", "mode", "q", "offset", "_page_size"),
    "similar": ("id",),
    "compare": ("a", "b", "mode", "q", "offset"),
    "history": ("year", "tz", "until", "since", "id"),
    "insights": ("year", "tz", "until", "since"),
    "entity": ("type", "entity", "year", "tz", "until", "since"),
    "search": ("type", "q", "offset", "entity", "_page_size"),
    "ranking-history": ("type", "metric", "tz", "q", "entity", "sort", "scope", "limit", "offset", "from_year", "to_year", "_page_size"),
    "multi-artists": ("metric", "tz", "q", "entity", "sort", "scope", "limit", "offset", "from_year", "to_year", "selected"),
    "ranking-comparison": ("type", "metric", "tz", "limit", "start_a", "end_a", "start_b", "end_b"),
    "recap": ("start_a", "end_a", "tz", "metric", "limit"),
    "decades": ("start_a", "end_a", "tz"),
    "quality": ("tz",),
    "concentration": ("tz", "mode", "metric", "offset", "_page_size"),
    "lifecycle": ("tz", "mode", "type", "offset", "_page_size"),
    "track-lifecycle": ("entity",),
    "musical-profile": ("tz", "mode", "type", "offset", "_page_size"),
    "archaeology": ("limit", "mode", "type", "q", "offset", "_page_size"),
}


def semantic_analysis_params(params):
    kind = params["kind"]
    fields = _FIELDS.get(kind)
    if fields is None:
        return params
    result = {"kind": kind, **{field: params[field] for field in fields if field in params}}
    if kind in ("collection-listening", "genealogy", "track-candidates"):
        result["mode"] = result.get("mode") or {"collection-listening": "unobserved", "genealogy": "shared", "track-candidates": "all"}[kind]
    if kind == "compare":
        if result.get("mode") not in ("shared", "only_a", "only_b"):
            result["mode"] = "shared"
        result["offset"] = max(0, result.get("offset", 0))
    # Only reducers using tz || "UTC" accept an empty timezone as UTC.
    # Strict destructured timezone arguments must retain empty/invalid values.
    if kind in ("quality", "concentration", "lifecycle", "musical-profile", "insights"):
        result["tz"] = result.get("tz") or "UTC"
    if kind in ("concentration", "lifecycle"):
        result["mode"] = result.get("mode") or "tracks"
    if kind == "concentration":
        result["metric"] = result.get("metric") or "ms"
    if kind == "musical-profile":
        result["mode"] = result.get("mode") or "eras"
    if kind == "archaeology":
        result["mode"] = result.get("mode") or "rediscovered"
    return result


def analysis_params(kind, **overrides):
    """Shared defaults for validated HTTP arguments and offline preparation."""
    params = dict(kind=kind, year="all", tz="UTC", until="", since="", id="", a="", b="", mode="", q="", offset=0,
                  type="", entity="", metric="ms", limit=None, start_a="", end_a="", start_b="", end_b="",
                  from_year="", to_year="", sort="best", scope="top", selected="")
    params.update(overrides)
    params["type"] = params["type"] or ("all" if kind == "search" else "artists" if kind in ("ranking-comparison", "ranking-history") else "")
    if params["limit"] is None:
        params["limit"] = 5 if kind == "recap" else 180 if kind == "archaeology" else 25
    return params


def planned_analysis_key(params):
    from .research_paging import plan_page
    plan = plan_page(params["kind"], params["offset"])
    if plan:
        params = dict(params, offset=plan[1], _page_size=plan[2])
    return tuple(sorted(semantic_analysis_params(params).items())), plan
