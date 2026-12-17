"""Bounded derived identity evidence; wire parity with identity-resolution.js."""
import re

MAX_ID_TRACKS = 100_000
MAX_ID_CHARS = 16 * 1024 * 1024
IDENTITY_KINDS = frozenset(("library", "playlist-diversity", "history", "entity", "ranking-comparison",
                            "ranking-history", "multi-artists", "search", "recap", "insights",
                            "collection-listening", "archaeology", "time-machine", "musical-profile",
                            "musical-chaos", "lifecycle", "concentration"))


def valid_id(value, kind):
    return isinstance(value, str) and re.fullmatch(r"spotify:" + kind + r":[A-Za-z0-9]{22}", value) is not None


def units(value):
    return len(value.encode("utf-16-le", errors="surrogatepass")) // 2


def name(value):
    return value if isinstance(value, str) and value and units(value) <= 2048 else None


def merge(a, b):
    return a if b is None else b if a is None else a if a == b else False


def credit(value, kind):
    return value if valid_id(value, kind) else False if value else None


def name_key(value):
    return "name:" + value if value and value.startswith(("spotify:artist:", "name:")) else value


def build_wire(rows, manual=()):
    tracks, chars = {}, 0

    def charge(n):
        nonlocal chars
        chars += n
        if chars > MAX_ID_CHARS:
            raise ValueError("Spotify identity catalog exceeds the metadata limit.")

    def retain(target, value):
        if value and value not in target:
            charge(units(value))
            target.add(value)

    for uri, artist_name, album_name, artist_uri, album_uri in rows:
        if not valid_id(uri, "track"):
            continue
        a, b = credit(artist_uri, "artist"), credit(album_uri, "album")
        if a is None and b is None:
            continue
        r = tracks.get(uri)
        if r is None:
            if len(tracks) >= MAX_ID_TRACKS:
                raise ValueError("Spotify identity catalog exceeds the track limit.")
            charge(units(uri))
            r = tracks[uri] = [None, None, set(), set()]
        r[0], r[1] = merge(r[0], a), merge(r[1], b)
        if a and r[0]:
            retain(r[2], name(artist_name))
        if b and r[1]:
            retain(r[3], name(album_name))
        for i in (0, 1):
            if r[i] is False and r[i+2]:
                chars -= sum(map(units, r[i+2]))
                r[i+2].clear()

    links, artists, albums = [], {}, {}

    def add(target, ident, names):
        if not ident:
            return
        if ident not in target:
            charge(units(ident))
            target[ident] = set()
        for value in names:
            retain(target[ident], value)

    for uri, (a, b, an, bn) in tracks.items():
        if a or b:
            links.append([uri, a or None, b or None])
        add(artists, a, an)
        add(albums, b, bn)

    def export(mapping):
        result = []
        for ident, names in mapping.items():
            sorted_names = sorted(names, key=lambda x: x.encode("utf-16-be", errors="surrogatepass"))
            result.append([ident, sorted_names[0] if sorted_names else None, sorted_names])
        return result

    arows = export(artists)
    by_id = {row[0]: row for row in arows}
    for r in manual:
        target = by_id.get(r["id"])
        if target is not None and r["name"] not in target[2]:
            charge(units(r["name"]))
            target[2].append(r["name"])
    for r in arows:
        r[2].sort(key=lambda x: x.encode("utf-16-be", errors="surrogatepass"))
        if r[1] is None and r[2]:
            r[1] = r[2][0]
    return dict(links=links, artists=arows, albums=export(albums))


class IdentityResolver:
    def __init__(self, wire):
        artists = {ident: (label, frozenset(names)) for ident, label, names in wire["artists"]}
        albums = {ident: label for ident, label, names in wire["albums"]}
        self.links = {uri: (a, artists.get(a), b, albums.get(b)) for uri, a, b in wire["links"]}

    def resolve(self, uri, artist, album):
        r = self.links.get(uri)
        key = name_key(artist) or "Unknown artist"
        if r is None:
            return key, artist or "Unknown artist", (key, album or "Unknown album"), album or "Unknown album"
        aid, a, bid, blabel = r
        if a and artist in a[1]:
            key, artist = aid, a[0] or artist
        return key, artist or "Unknown artist", bid or (key, album or "Unknown album"), blabel or album or "Unknown album"


def identity_entity_clause(wire, kind, key):
    """Indexed candidate superset; JS applies the exact resolved identity."""
    import json
    from .query_scope import entity_clause

    def raw_name(value):
        return value.removeprefix("name:") if value.startswith("name:") else value

    def linked(ident, field):
        uris = [row[0] for row in (wire or {}).get("links", []) if row[field] == ident]
        return " WHERE ms>0 AND uri IN (SELECT value FROM json_each(?))", (json.dumps(uris, separators=(",", ":")),)

    if kind == "artists":
        if valid_id(key, "artist"):
            return linked(key, 1)
        return entity_clause(kind, raw_name(key))
    if kind == "albums":
        if valid_id(key, "album"):
            return linked(key, 2)
        try:
            pair = json.loads(key)
        except (ValueError, RecursionError):
            return entity_clause(kind, key)
        if isinstance(pair, list) and len(pair) == 2 and all(isinstance(v, str) for v in pair):
            if valid_id(pair[0], "artist"):
                return linked(pair[0], 1)
            return entity_clause(kind, json.dumps([raw_name(pair[0]), pair[1]], ensure_ascii=False))
    return entity_clause(kind, key)
