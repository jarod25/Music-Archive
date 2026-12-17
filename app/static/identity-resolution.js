// Derived, revision-local identity catalog. Source records, IDs used for event
// deduplication, and backups are never rewritten. The wire shape is shared with
// app/identity_resolution.py; tests exercise exact Python/browser parity.
export const MAX_ID_TRACKS=100000, MAX_ID_CHARS=16*1024*1024;
export const validSpotifyId=(v,kind)=>typeof v==="string"&&v.length===("spotify:"+kind+":").length+22&&v.startsWith("spotify:"+kind+":")&&/^[A-Za-z0-9]{22}$/.test(v.slice(-22));
const name=v=>typeof v==="string"&&v.length>0&&v.length<=2048?v:null;
const merge=(a,b)=>b===null?a:a===null?b:a===b?a:false;
const credit=(v,kind)=>validSpotifyId(v,kind)?v:v?false:null;
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const nameKey=v=>v&&(v.startsWith("spotify:artist:")||v.startsWith("name:"))?"name:"+v:v;
export const artistKey=t=>t.artist_id||nameKey(t.artist)||null;
export const albumKey=t=>t.album_id||JSON.stringify([artistKey(t)||"Unknown artist",t.album||"Unknown album"]);
export const identityKey=(type,t)=>type==="artists"?artistKey(t)||"Unknown artist":type==="albums"?albumKey(t):t.uri||JSON.stringify([t.artist||"Unknown artist",t.title]);
// A name is evidence only when linked to the same consistent Spotify ID in a
// collection, or explicitly confirmed by the owner. Matching names NEVER
// assign an ID to an unknown track URI, nor override conflicting/multi IDs.
export function buildIdentityWire(playlists,manual=[]){
    const tracks=new Map();let chars=0;
    const charge=n=>{chars+=n;if(chars>MAX_ID_CHARS)throw Error("Spotify identity catalog exceeds the metadata limit.");};
    function retain(set,v){if(v&&!set.has(v)){charge(v.length);set.add(v);}}
    for(const p of playlists)for(const t of p.tracks){
        if(!validSpotifyId(t.uri,"track"))continue;
        const a=credit(t.artist_uris,"artist"),b=credit(t.album_uri,"album");
        if(a===null&&b===null)continue;
        let r=tracks.get(t.uri);
        if(!r){
            if(tracks.size>=MAX_ID_TRACKS)throw Error("Spotify identity catalog exceeds the track limit.");
            charge(t.uri.length);r={artist:null,album:null,artists:new Set(),albums:new Set()};tracks.set(t.uri,r);
        }
        r.artist=merge(r.artist,a);r.album=merge(r.album,b);
        if(a&&r.artist){retain(r.artists,name(t.artist));}
        if(b&&r.album){retain(r.albums,name(t.album));}
        // Discard contradictory labels: they cannot seed aliases for other rows.
        if(r.artist===false&&r.artists.size){for(const n of r.artists)chars-=n.length;r.artists.clear();}
        if(r.album===false&&r.albums.size){for(const n of r.albums)chars-=n.length;r.albums.clear();}
    }
    const artists=new Map(),albums=new Map(),links=[];
    function add(map,id,names){
        if(!id)return;
        let target=map.get(id);if(!target){charge(id.length);target=new Set();map.set(id,target);}
        for(const n of names)retain(target,n);
    }
    for(const [uri,r] of tracks){
        if(r.artist||r.album)links.push([uri,r.artist||null,r.album||null]);
        add(artists,r.artist,r.artists);add(albums,r.album,r.albums);
    }
    const rows=map=>[...map].map(([id,names])=>{const sorted=[...names].sort(cmp);return [id,sorted[0]||null,sorted];});
    const artistRows=rows(artists);
    const byId=new Map(artistRows.map(r=>[r[0],r]));
    for(const r of manual){const target=byId.get(r.id);if(target&&!target[2].includes(r.name)){charge(r.name.length);target[2].push(r.name);}}
    for(const r of artistRows){r[2].sort(cmp);if(!r[1])r[1]=r[2][0]||null;}
    return {links,artists:artistRows,albums:rows(albums)};
}
export const IDENTITY_KINDS=new Set(["library","playlist-diversity","history","entity","ranking-comparison","ranking-history","multi-artists","search","recap","insights","collection-listening","archaeology","time-machine","musical-profile","musical-chaos","lifecycle","concentration"]);
export function identityResolver(wire){
    if(!wire?.links.length)return null;
    const artists=new Map(wire.artists.map(([id,label,names])=>[id,{label,names:new Set(names),search:names.join(" ")}]));
    const albums=new Map(wire.albums.map(([id,label,names])=>[id,{label,search:names.join(" ")}]));
    const links=new Map(wire.links.map(([uri,a,b])=>[uri,[a,artists.get(a),b,albums.get(b)]]));
    function project(t,collection=false){
        const r=links.get(t.uri);if(!r)return t;
        const [a,ar,b,al]=r;
        // A collection's credit is a track-artist credit; history supplies an
        // album-artist credit. Exact known names/approved aliases bridge them.
        const artistId=ar?.names.has(t.artist)?a:null;
        const albumId=b||null;
        if(!artistId&&!albumId)return t;
        // Compact DEV event rows use prototype getters, not own properties.
        // Never retain or mutate them. Only matched observations allocate.
        const out=collection?{...t}:{ts:t.ts,uri:t.uri,title:t.title,artist:t.artist,album:t.album,ms:t.ms,skipped:t.skipped,shuffle:t.shuffle,country:t.country,platform:t.platform};
        if(artistId){out.artist_id=artistId;out.artist=ar.label||t.artist;}
        if(albumId){out.album_id=albumId;out.album=al?.label||t.album;}
        return out;
    }
    return {project,aliases:id=>artists.get(id)?.search||albums.get(id)?.search||"",label:id=>artists.get(id)?.label||albums.get(id)?.label||(id?.startsWith("name:")?id.slice(5):id),
        *events(rows){for(const row of rows)yield project(row);},
        collections(rows){return rows.map(p=>({...p,tracks:p.tracks.map(t=>project(t,true))}));}};
}
