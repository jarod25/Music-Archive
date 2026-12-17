import {artistKey} from "./identity-resolution.js";
// Compare playlist composition, not an inferred genre or listening-history score.
import {releaseDecade} from "./research.js";
import {playlistLabel} from "./playlist-name.js";
import {researchPage} from "./research-paging.js";
const music=t=>!t.uri||t.uri.startsWith("spotify:track:")||t.uri.startsWith("spotify:local:");
const key=t=>t.uri||JSON.stringify([t.artist||null,t.title]);
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const norm=v=>String(v??"").normalize("NFKC").toLowerCase().trim();
const inc=(m,k)=>m.set(k,(m.get(k)||0)+1);
function describe(p,identity){
    const artists=new Map(),decades=new Set(),tracks=new Set();
    let entries=0,knownArtists=0,dated=0,local=0,spotify=0;
    for(const t of p.tracks)if(music(t)){
        entries++;tracks.add(key(t));
        if(t.artist){knownArtists++;inc(artists,artistKey(t));}
        const decade=releaseDecade(t);if(decade!==null){dated++;decades.add(decade);}
        if(t.uri?.startsWith("spotify:local:"))local++;else if(t.uri?.startsWith("spotify:track:"))spotify++;
    }
    let top=null,squares=0,entropy=0;
    for(const [id,count] of artists){
        const name=identity?.label(id)||id,share=count/knownArtists;squares+=share*share;entropy-=share*Math.log(share);
        if(!top||count>top.count||count===top.count&&cmp(name,top.name)<0)top={name,count,share};
    }
    return {id:p.id,name:playlistLabel(p),entries,unique:tracks.size,duplicates:entries-tracks.size,duplicate_share:entries?(entries-tracks.size)/entries:null,
        artist_credits:artists.size,artist_coverage:entries?knownArtists/entries:null,effective_artists:knownArtists?1/squares:null,
        evenness:artists.size===0?null:artists.size===1?1:Math.max(0,Math.min(1,entropy/Math.log(artists.size))),
        top_artist:top,decades:decades.size,release_coverage:entries?dated/entries:null,local,spotify,metadata_only:entries-local-spotify};
}
export function playlistDiversity(playlists,params={}){
    const mode=params.mode||"entries",q=norm(params.q);
    const order={entries:r=>r.entries,unique:r=>r.unique,artists:r=>r.artist_credits,effective:r=>r.effective_artists,evenness:r=>r.evenness,duplicates:r=>r.duplicate_share,local:r=>r.local};
    if(!Object.hasOwn(order,mode))throw Error("Invalid research selection.");
    const rows=[];let entries=0,local=0,duplicates=0;
    for(const p of playlists){
        if(q&&!norm(playlistLabel(p)).includes(q))continue;
        const r=describe(p,params._identity);rows.push(r);entries+=r.entries;local+=r.local;duplicates+=r.duplicates;
    }
    rows.sort((a,b)=>(order[mode](b)??-1)-(order[mode](a)??-1)||cmp(a.name,b.name)||cmp(String(a.id),String(b.id)));
    return {mode,collections:rows.length,entries,local,duplicates,...researchPage(rows,params)};
}
