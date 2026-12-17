"""Explicit owner annotations; no automatic merging or classifier inference."""
import json
import re

NOTE_BYTES = 16 * 1024 * 1024
MAX_MANUAL_NOTES = 2000
MAX_CLASSIFICATIONS = 60000
FORMAT = "music-archive-research-notes"
STATUSES = ("same-recording", "different-recording", "related-version", "uncertain")


def empty_notes():
    return dict(format=FORMAT, version=1, eras=[], reviews=[], classifications=[])


def _text(value, size):
    return isinstance(value, str) and 0 < len(value) <= size and not re.search(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff]", value)


def _month(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9]{4}-(?:0[1-9]|1[0-2])", value) and not value.startswith("0000")


def validate_notes(value):
    def fail():
        raise ValueError("Invalid research annotations.")
    if not isinstance(value, dict) or value.get("format") != FORMAT or type(value.get("version")) is not int or value["version"] != 1:
        fail()
    eras, reviews = value.get("eras"), value.get("reviews")
    if not isinstance(eras, list) or not isinstance(reviews, list) or len(eras) + len(reviews) > MAX_MANUAL_NOTES:
        fail()
    classifications = value.get("classifications", [])
    if not isinstance(classifications, list) or len(classifications) > MAX_CLASSIFICATIONS:
        fail()
    result, era_keys, pair_keys = empty_notes(), set(), set()
    for row in eras:
        if not isinstance(row, dict):
            fail()
        tz, start, end, label = (row.get(k) for k in ("tz", "start", "end", "label"))
        if not _text(tz, 100) or not re.fullmatch(r"[A-Za-z0-9_+/-]+", tz) or not _month(start) or not _month(end) or start > end or not _text(label, 120) or not label.strip():
            fail()
        key = (tz, start, end)
        if key in era_keys:
            fail()
        era_keys.add(key)
        result["eras"].append(dict(tz=tz, start=start, end=end, label=label))
    for row in reviews:
        if not isinstance(row, dict):
            fail()
        a, b, status = (row.get(k) for k in ("a", "b", "status"))
        if not _text(a, 2048) or not _text(b, 2048) or a == b or status not in STATUSES:
            fail()
        a, b = sorted((a, b), key=lambda s: s.encode("utf-16-be"))
        if (a,b) in pair_keys:
            fail()
        pair_keys.add((a,b))
        result["reviews"].append(dict(a=a,b=b,status=status))
    tag_keys = set()
    for row in classifications:
        if not isinstance(row, dict):
            fail()
        identity, dimension, label, source = (row.get(k) for k in ("identity", "dimension", "label", "source"))
        if not _text(identity, 2048) or dimension not in ("genre", "subgenre", "language") or not _text(label, 120) or not label.strip() or not _text(source, 500) or not source.strip():
            fail()
        key = (identity, dimension)
        if key in tag_keys:
            fail()
        tag_keys.add(key)
        result["classifications"].append(dict(identity=identity,dimension=dimension,label=label,source=source))
    aliases = value.get("artist_aliases", [])
    if not isinstance(aliases, list) or len(aliases) > MAX_MANUAL_NOTES:
        fail()
    alias_keys = set()
    for row in aliases:
        if not isinstance(row, dict):
            fail()
        ident, name = row.get("id"), row.get("name")
        if not isinstance(ident, str) or not re.fullmatch(r"spotify:artist:[A-Za-z0-9]{22}", ident) or not _text(name, 500) or not name.strip() or (ident, name) in alias_keys:
            fail()
        alias_keys.add((ident, name))
        result.setdefault("artist_aliases", []).append(dict(id=ident, name=name))
    if len(json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > NOTE_BYTES:
        fail()
    return result
