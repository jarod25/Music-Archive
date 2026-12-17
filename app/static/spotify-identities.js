import {stableBestRows} from "./best-rows.js";
// Evidence-only identity resolution. Never alter an event, fingerprint or source
// credit: Extended Streaming History supplies album-artist names, whereas
// Exportify supplies track artist IDs (which may include collaborators).
const valid = (value,kind) => typeof value==="string" &&
    value.length===("spotify:"+kind+":").length+22 &&
    value.startsWith("spotify:"+kind+":") && /^[A-Za-z0-9]{22}$/.test(value.slice(-22));
const MAX_TRACKS=100000;
const MAX_METADATA_CHARS=16*1024*1024;
const validName=v=>typeof v==="string"&&v.length>0&&v.length<=2048?v:null;
const cmp=(a,b)=>a<b?-1:a>b?1:0;

// null means no evidence; false means conflicting evidence. Missing metadata
// never overrides positive evidence, but conflicting IDs cannot be resolved.
const merge=(old,next)=>next===null?old:old===null?next:old===next?old:false;
const nameMerge=(old,next)=>next===null?old:old===null||cmp(next,old)<0?next:old;
export function identityIndex({maxTracks=MAX_TRACKS,maxChars=MAX_METADATA_CHARS}={}){
    const tracks=new Map();let chars=0;
    function add(t){
        if(!valid(t.uri,"track"))return;
        const artist=valid(t.artist_uris,"artist")?t.artist_uris:null;
        // Multiple artist URIs cannot establish an album artist. Treat a
        // nonempty invalid/multi-ID credit as ambiguous, not as absence.
        const credit=artist??(t.artist_uris?false:null);
        const album=valid(t.album_uri,"album")?t.album_uri:t.album_uri?false:null;
        if(credit===null&&album===null)return;
        const artistName=artist?validName(t.artist):null,albumName=album?validName(t.album):null;
        let row=tracks.get(t.uri);
        if(!row){
            if(tracks.size>=maxTracks)throw Error("Spotify identity audit exceeds the track limit.");
            row={artist:null,album:null,artistName:null,albumName:null,artistNamesDiffer:false};
            tracks.set(t.uri,row);chars+=t.uri.length;
        }
        const oldChars=(row.artist?.length||0)+(row.album?.length||0)+(row.artistName?.length||0)+(row.albumName?.length||0);
        row.artist=merge(row.artist,credit);row.album=merge(row.album,album);
        if(row.artistName&&artistName&&row.artistName!==artistName)row.artistNamesDiffer=true;
        row.artistName=nameMerge(row.artistName,artistName);row.albumName=nameMerge(row.albumName,albumName);
        chars+=(row.artist?.length||0)+(row.album?.length||0)+(row.artistName?.length||0)+(row.albumName?.length||0)-oldChars;
        if(chars>maxChars)throw Error("Spotify identity audit exceeds the metadata limit.");
    }
    function resolve(t){
        const row=tracks.get(t.uri);
        if(!row)return null;
        return row;
    }
    return {add,resolve,size:()=>tracks.size};
}

// Preview aggregate coverage only. Neither metadata differences nor identical
// names prove that an album artist and a track artist are the same entity.
export function identityAudit(){
    const index=identityIndex();
    const counters=()=>({matching_credit:{events:0,ms:0},candidate:{events:0,ms:0},ambiguous:{events:0,ms:0},missing:{events:0,ms:0}});
    const artist=counters(),album=counters(),track={events:0,ms:0};let events=0,ms=0;
    const artists=new Map(),albums=new Map();
    function group(map,id,name,bucket,duration){
        if(!id)return;
        let item=map.get(id);
        if(!item){item={id,name:null,events:0,ms:0,candidate_events:0,candidate_ms:0};map.set(id,item);}
        item.name=nameMerge(item.name,name);
        count(item,duration);
        if(bucket==="candidate"){item.candidate_events++;item.candidate_ms+=duration;}
    }
    const top=map=>stableBestRows(map.values(),(a,b)=>b.ms-a.ms||cmp(a.name||"",b.name||"")||cmp(a.id,b.id),20);
    const count=(bucket,duration)=>{bucket.events++;bucket.ms+=duration;};
    function observe(e){
        if(e.ms<=0)return;
        events++;ms+=e.ms;
        if(valid(e.uri,"track"))count(track,e.ms);
        const r=index.resolve(e);
        const a=r?.artist===false?"ambiguous":!r?.artist?"missing":
            r.artistNamesDiffer||!r.artistName||e.artist!==r.artistName?"candidate":"matching_credit";
        const b=r?.album===false?"ambiguous":!r?.album?"missing":
            r.albumName&&e.album===r.albumName?"matching_credit":"candidate";
        count(artist[a],e.ms);count(album[b],e.ms);
        // Candidate aggregation is an explicit preview, not a ranking
        // migration. Same names with different IDs get separate rows.
        if(r?.artist)group(artists,r.artist,r.artistName,a,e.ms);
        if(r?.album)group(albums,r.album,r.albumName,b,e.ms);
    }
    return {add:t=>index.add(t),observe,result:()=>({events,ms,track,artist,album,indexed_tracks:index.size(),artist_ids:artists.size,album_ids:albums.size,artist_preview:top(artists),album_preview:top(albums)})};
}
export function auditIdentities(playlists,events){
    const audit=identityAudit();
    for(const p of playlists)for(const t of p.tracks)audit.add(t);
    for(const e of events)audit.observe(e);
    return audit.result();
}
