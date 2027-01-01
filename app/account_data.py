"""Allowlisted Spotify Account Data projections; no credentials or personal account fields."""
import hashlib
import json
import re
from collections import Counter
from datetime import datetime, timezone
from urllib.parse import unquote_plus

MAX_ITEMS = 200_000
MAX_TEXT = 2048


def kind_for(name):
    if re.fullmatch(r"StreamingHistory_music_\d+", name, re.I):
        return "music"
    if re.fullmatch(r"Playlist\d+", name, re.I):
        return "playlists"
    if name.casefold() == "yourlibrary":
        return "library"
    if re.fullmatch(r"Wrapped\d{4}", name, re.I):
        return "wrapped"
    if name.casefold() == "yoursoundcapsule":
        return "capsule"
    if name.casefold() == "searchqueries":
        return "search"
    return None


def text(v):
    return v if isinstance(v, str) and 0 < len(v) <= MAX_TEXT else None


def uint(v):
    return v if type(v) is int and 0 <= v <= 2**53-1 else None


def utc(v):
    if isinstance(v,str):
        v=v.removesuffix("[UTC]")
    if not isinstance(v, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?Z?)?", v):
        return None
    try:
        return datetime.fromisoformat(v.removesuffix("Z")).replace(tzinfo=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z")
    except ValueError:
        return None


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def rows(v):
    if not isinstance(v, list) or len(v) > MAX_ITEMS:
        raise ValueError("Invalid or oversized Spotify Account Data array")
    return v


def obj(v):
    if not isinstance(v, dict):
        raise ValueError("Invalid Spotify Account Data object")
    return v


def uri(v, kind):
    return v if isinstance(v, str) and re.fullmatch(r"spotify:"+kind+r":[A-Za-z0-9]{22}", v) else None


def track_item(item):
    if not isinstance(item, dict):
        return None
    if isinstance(item.get("track"), dict):
        t = item["track"]
        u, title, artist, album = uri(t.get("trackUri"), "track"), text(t.get("trackName")), text(t.get("artistName")), text(t.get("albumName"))
    elif isinstance(item.get("episode"), dict):
        t = item["episode"]
        u, title, artist, album = uri(t.get("episodeUri"), "episode"), text(t.get("episodeName")), text(t.get("showName")), None
    elif isinstance(item.get("localTrack"), dict):
        u = text(item["localTrack"].get("uri"))
        if not u or not u.startswith("spotify:local:"):
            return None
        parts = u.split(":")
        artist, album, title = (text(unquote_plus(x)) for x in (parts[2:5] + ["","",""])[:3])
    else:
        return None
    if not u or not title:
        return None
    added = utc(item.get("addedDate"))
    return dict(uri=u, title=title, artist=artist, album=album, duration=0, added=added if added and not added.startswith("1970") else None,
                release_date=None,isrc=None,album_uri=None,artist_uris=None,artwork=None)


def history_events(data):
    rows(data)
    if data and not any(isinstance(r,dict) and {"endTime","trackName","msPlayed"} <= r.keys() for r in data):
        raise ValueError("Unrecognized Account Data music history")
    out, counts, excluded = [], Counter(), 0
    for r in rows(data):
        if not isinstance(r,dict):
            excluded += 1
            continue
        tm = r.get("endTime")
        ts = utc(tm) if isinstance(tm,str) and re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}",tm) else None
        title, artist, ms = text(r.get("trackName")), text(r.get("artistName")), uint(r.get("msPlayed"))
        if not ts or not title or ms is None or not artist:
            excluded += 1
            continue
        key = (ts,artist,title,ms)
        ordinal = counts[key]
        counts[key] += 1
        out.append(dict(id=digest(["account-minute",*key,ordinal]),ts=ts,title=title,artist=artist,ms=ms,uri=None,album=None,skipped=None,shuffle=None,country=None,platform=None))
    return out,excluded


def operation_history(v):
    out=[]
    for h in rows(v):
        if not isinstance(h,dict) or not (ts:=utc(h.get("timestamp"))):
            continue
        for o in rows(h.get("operations",[])):
            if not isinstance(o,dict) or o.get("kind") not in ("add","remove","update_list_attributes"):
                continue
            kind=o["kind"]
            if kind=="update_list_attributes":
                # Attribute names only, never collaborator identity or description contents.
                attrs=[a for a in rows(o.get("changedAttributes",[])) if a in ("name","description","collaborative","public")]
                out.append(dict(ts=ts,kind=kind,items=[],attributes=attrs))
            else:
                items=[{k:t[k] for k in ("uri","title","artist")} for i in rows(o.get("items",[])) if (t:=track_item(i))]
                out.append(dict(ts=ts,kind=kind,items=items,attributes=[]))
    return sorted(out,key=lambda x:x["ts"])


def parse_playlists(data):
    out=[]
    for p in rows(obj(data).get("playlists")):
        obj(p)
        label=text(p.get("name"))
        if not label:
            raise ValueError("Invalid Spotify playlist name")
        tracks=[t for i in rows(p.get("items")) if (t:=track_item(i))]
        history=operation_history(p.get("history",[]))
        # No playlist URI is exported. Use a normalized snapshot signature,
        # never a name alone. Changed snapshots remain separate until a stable
        # identity can be established; exact reimports are idempotent.
        identity=digest(["account-playlist",label,[[t["uri"],t["added"]] for t in tracks],history])
        out.append(dict(name="spotify-account:"+identity,display_name=label[:250],tracks=tracks,history=history))
    return out


def parse_library(data):
    d=obj(data)
    tracks=[]
    for r in rows(d.get("tracks")):
        obj(r)
        t=track_item({"track":{"trackUri":r.get("uri"),"trackName":r.get("track"),"artistName":r.get("artist"),"albumName":r.get("album")}})
        if t:
            tracks.append(t)
    albums=[]
    for r in rows(d.get("albums")):
        obj(r)
        if u:=uri(r.get("uri"),"album"):
            albums.append(dict(uri=u,name=text(r.get("album")),artist=text(r.get("artist")),added=None))
    artists=[]
    for r in rows(d.get("artists",[])):
        obj(r)
        if (u:=uri(r.get("uri"),"artist")) and (n:=text(r.get("name"))):
            artists.append(dict(uri=u,name=n))
    return dict(tracks=tracks,albums=albums,artists=artists)


def parse_wrapped(data,year):
    if not 1<=year<=9999:
        raise ValueError("Invalid Wrapped year")
    d=obj(data)
    ms=uint(obj(d.get("yearlyMetrics",{})).get("totalMsListened"))
    if ms is None or ms>600000*60000:
        raise ValueError("Invalid Wrapped total")
    a,t,b,g=(obj(d.get(k,{})) for k in ("topArtists","topTracks","topAlbums","topGenres"))
    top_artists=[u for x in rows(a.get("topArtistUris",[])) if (u:=uri(x,"artist"))][:10]
    top_tracks=[dict(uri=u,count=uint(x.get("count")),ms=uint(x.get("msPlayed"))) for x in rows(t.get("topTracks",[])) if isinstance(x,dict) and (u:=uri(x.get("trackUri"),"track"))][:10]
    top_albums=[u for x in rows(b.get("topAlbums",[])) if (u:=uri(x,"album"))][:10]
    top_genres=[x for x in rows(g.get("topGenres",[])) if text(x)][:10]
    percentile=a.get("topNPercentileFan")
    return dict(year=year,ms=ms,minutes=(ms+30000)//60000,top_artists=top_artists,top_tracks=top_tracks,top_albums=top_albums,top_genres=top_genres,
                unique_artists=uint(a.get("numUniqueArtists")),unique_tracks=uint(t.get("numUniqueTracks")),
                percentile=percentile if type(percentile) in (int,float) and 0<=percentile<=100 else None)


def parse_capsule(data):
    out={}
    for r in rows(obj(data).get("stats",[])):
        obj(r)
        ts=utc(r.get("date"))
        count,seconds=uint(r.get("streamCount")),uint(r.get("secondsPlayed"))
        if ts and count is not None and seconds is not None:
            def tops(key):
                return [dict(name=x["name"],streams=uint(x.get("streamCount")),seconds=uint(x.get("secondsPlayed")))
                        for x in rows(r.get(key,[])) if isinstance(x,dict) and text(x.get("name"))][:10]
            out[ts[:10]]=dict(date=ts[:10],streams=count,seconds=seconds,top_tracks=tops("topTracks"),top_artists=tops("topArtists"),top_genres=tops("topGenres"))
    return sorted(out.values(),key=lambda r:r["date"])


def parse_search(data):
    # Search queries themselves are private; retain only observed month counts.
    months=Counter()
    for r in rows(data):
        if isinstance(r,dict) and (ts:=utc(r.get("searchTime"))):
            months[ts[:7]]+=1
    return [dict(month=k,count=v) for k,v in sorted(months.items())]


def store_fact(c,key,value):
    c.execute("INSERT OR REPLACE INTO account_facts VALUES (?,?)",(key,json.dumps(value,ensure_ascii=False,separators=(",",":"))))


def extended_bounds(c):
    row=c.execute("SELECT MIN(ts),MAX(ts) FROM plays WHERE NOT EXISTS (SELECT 1 FROM account_play_ids a WHERE a.id=plays.id)").fetchone()
    return (row[0][:16],row[1][:16]) if row[0] else (None,None)


def reconcile(c):
    if not c.execute("SELECT 1 FROM account_play_ids LIMIT 1").fetchone():
        return 0
    lo,hi=extended_bounds(c)
    if lo is None:
        return 0
    ids=[r[0] for r in c.execute("SELECT p.id FROM plays p JOIN account_play_ids a ON a.id=p.id WHERE substr(p.ts,1,16) BETWEEN ? AND ?",(lo,hi))]
    c.executemany("DELETE FROM plays WHERE id=?",((i,) for i in ids))
    c.executemany("DELETE FROM account_play_ids WHERE id=?",((i,) for i in ids))
    return len(ids)


def import_music(c,data,normalize_ts, *, in_range=None):
    events,excluded=history_events(data)
    lo,hi=extended_bounds(c)
    inserted=overlap=duplicates=outside_range=0
    for r in events:
        if in_range is not None and not in_range(r["ts"]):
            outside_range+=1
            continue
        if lo is not None and lo<=r["ts"][:16]<=hi:
            overlap+=1
            continue
        cur=c.execute("INSERT OR IGNORE INTO plays (id,ts,uri,title,artist,album,ms,skipped,shuffle,country,platform) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                      (r["id"],normalize_ts(r["ts"]),None,r["title"],r["artist"],None,r["ms"],None,None,None,None))
        if cur.rowcount:
            inserted+=1
            c.execute("INSERT INTO account_play_ids VALUES (?)",(r["id"],))
        else:
            duplicates+=1
    result=dict(plays=inserted,excluded=excluded,account_overlap=overlap,duplicates=duplicates,account_members=1)
    if in_range is not None:
        result["outside_range"]=outside_range
    return result


def store_collection(c,p,normalize_ts,capture_snapshot):
    old=c.execute("SELECT id,display_name FROM playlists WHERE name=?",(p["name"],)).fetchone()
    c.execute("INSERT OR IGNORE INTO playlists(name,display_name) VALUES (?,?)",(p["name"],p.get("display_name")))
    pid=c.execute("SELECT id FROM playlists WHERE name=?",(p["name"],)).fetchone()[0]
    # Enrich official liked membership with already imported CSV metadata,
    # keyed only by exact URI; never copy an unrelated track's metadata.
    if p["name"]=="liked" and old:
        prior={r["uri"]:dict(r) for r in c.execute("SELECT * FROM entries WHERE playlist_id=?",(pid,)) if r["uri"]}
        for t in p["tracks"]:
            if t["uri"] in prior:
                for k in ("duration","added","release_date","isrc","album_uri","artist_uris","artwork"):
                    t[k]=prior[t["uri"]][k]
    if old and not c.execute("SELECT 1 FROM playlist_snapshots WHERE playlist_id=?",(pid,)).fetchone():
        capture_snapshot(c,pid,[dict(r) for r in c.execute("SELECT uri,title,artist FROM entries WHERE playlist_id=? ORDER BY position",(pid,))],None)
    capture_snapshot(c,pid,[{k:t[k] for k in ("uri","title","artist")} for t in p["tracks"]],datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z"))
    c.execute("DELETE FROM entries WHERE playlist_id=?",(pid,))
    cols=("uri","title","artist","album","duration","added","release_date","isrc","album_uri","artist_uris","artwork")
    c.executemany("INSERT INTO entries (playlist_id,position,uri,title,artist,album,duration,added,release_date,isrc,album_uri,artist_uris,artwork) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                  ((pid,i,*(normalize_ts(t[k]) if k=="added" and t[k] else t[k] for k in cols)) for i,t in enumerate(p["tracks"])))
    if "history" in p:
        store_fact(c,f"playlist:{pid}",p["history"])
    return pid


def import_member(c,name,data,normalize_ts,capture_snapshot, *, in_range=None):
    k=kind_for(name)
    if k=="music":
        return import_music(c,data,normalize_ts,in_range=in_range)
    if k=="playlists":
        ps=parse_playlists(data)
        for p in ps:
            store_collection(c,p,normalize_ts,capture_snapshot)
        return dict(playlists=len(ps),entries=sum(len(p["tracks"]) for p in ps),account_members=1)
    if k=="library":
        d=parse_library(data)
        store_collection(c,dict(name="liked",tracks=d["tracks"]),normalize_ts,capture_snapshot)
        prior={r["uri"]:r["added"] for r in c.execute("SELECT uri,added FROM saved_albums")}
        c.execute("DELETE FROM saved_albums")
        c.executemany("INSERT OR REPLACE INTO saved_albums VALUES (?,?,?,?)",((a["uri"],a["name"],a["artist"],prior.get(a["uri"])) for a in d["albums"]))
        store_fact(c,"artists",d["artists"])
        return dict(entries=len(d["tracks"]),saved_albums=len(d["albums"]),account_members=1)
    if k=="wrapped":
        w=parse_wrapped(data,int(name[-4:]))
        store_fact(c,f"wrapped:{w['year']}",w)
        c.execute("INSERT OR REPLACE INTO wrapped VALUES (?,?)",(w["year"],w["minutes"]))
    elif k=="capsule":
        for row in parse_capsule(data):
            store_fact(c,"capsule:"+row["date"],row)
    elif k=="search":
        store_fact(c,"search",parse_search(data))
    else:
        raise ValueError("Unsupported Spotify Account Data file")
    return dict(account_members=1)


def summary(c):
    if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_facts'").fetchone():
        return dict(supplemental_events=0,supplemental_ms=0,artists=[],wrapped=[],capsule=[],search=[])
    n,ms=c.execute("SELECT count(*),COALESCE(sum(p.ms),0) FROM plays p JOIN account_play_ids a ON p.id=a.id").fetchone()
    result=dict(supplemental_events=n,supplemental_ms=ms,artists=[],wrapped=[],capsule=[],search=[])
    for key,value in c.execute("SELECT key,data FROM account_facts WHERE key NOT LIKE 'playlist:%' ORDER BY key"):
        v=json.loads(value)
        if key in ("artists","search"):
            result[key]=v
        elif key.startswith("wrapped:"):
            result["wrapped"].append(v)
        elif key.startswith("capsule:"):
            result["capsule"].append(v)
    return result


def playlist_operations(c,pid):
    if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_facts'").fetchone():
        return []
    row=c.execute("SELECT data FROM account_facts WHERE key=?",(f"playlist:{pid}",)).fetchone()
    return json.loads(row[0]) if row else []
