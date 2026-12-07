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
