"""Narrow collection queries only where the analytics contract permits it."""
import re


def _id(value):
    # Match the JS engine's exact String(id) semantics, not SQLite coercion.
    if not isinstance(value, str) or not re.fullmatch(r"0|-?[1-9][0-9]{0,18}", value):
        return None
    number = int(value)
    return number if -(2**63) <= number < 2**63 else None


def collection_scope(params):
    """Return (IDs or None for all, fallback to all if empty, include entries)."""
    kind, mode = params["kind"], params.get("mode", "")
    selected = params.get("id", "")
    if kind == "search" and params.get("type") == "playlists" and not params.get("entity"):
        return None, False, False
    if kind == "history":
        ident = _id(selected)
        return (ident,) if ident is not None else (), False, True
    if kind == "compare":
        values = (_id(params.get("a")), _id(params.get("b")))
        return tuple(dict.fromkeys(v for v in values if v is not None)), False, True
    if kind == "library" and selected:
        ident = _id(selected)
        return (ident,) if ident is not None else (), True, True
    if kind in ("collection-listening", "track-candidates") and selected or kind == "musical-chaos" and mode in ("", "playlist") or kind == "classifications" and mode == "playlist":
        ident = _id(selected)
        return (ident,) if ident is not None else (), False, True
    return None, False, True


# Private column contracts for reducers that have been audited. Keep names
# and ordering of playlist containers unchanged; only project entry fields.
ENTRY_PROJECTIONS = {
    "search": ("uri", "title", "artist", "album", "artwork"),
    "search-detail": ("uri", "title", "artist", "album", "artwork", "added", "release_date"),
    "similar": ("uri", "title", "artist"),
    "library": ("uri", "title", "artist", "album", "album_uri", "duration", "added", "release_date", "isrc"),
    "compare": ("uri", "title", "artist", "album", "duration", "release_date", "isrc"),
    "decades": ("uri", "release_date"),
    "history": ("uri",),
    "quality": ("uri", "artist", "album", "duration", "added", "release_date", "isrc"),
    "collection-listening": ("uri", "title", "artist", "added"),
    "genealogy": ("uri", "title", "artist", "added"),
    "track-candidates": ("uri", "title", "artist", "added", "isrc"),
    "musical-chaos-listening": ("uri", "release_date"),
    "musical-chaos-playlist": ("uri", "title", "artist", "release_date"),
    "classifications-playlist": ("uri", "title", "artist"),
    "playlist-diversity": ("uri", "title", "artist", "release_date"),
}


def entry_projection_for(params):
    kind, mode = params["kind"], params.get("mode")
    # Only a selected detail needs addition and release evidence.
    if kind == "search" and params.get("entity"):
        return "search-detail"
    if kind == "musical-chaos":
        return "musical-chaos-listening" if mode == "listening" else "musical-chaos-playlist" if mode in ("", None, "playlist") else None
    if kind == "classifications":
        return "classifications-playlist" if mode == "playlist" else None
    return kind if kind in ENTRY_PROJECTIONS else None
