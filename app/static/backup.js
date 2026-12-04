import {validateWrappedDetails} from "./wrapped.js";
import {platformCategories} from "./platform.js";
import {sameSequence} from "./snapshots.js";
import {validatePlaylistLabel} from "./playlist-name.js";
import {safeArtwork} from "./extras.js";
// Portable, normalized browser backup. Restore validates before replacing any store.
import {timestamp} from "./local-core.js";
const FORMAT="music-archive-backup",VERSION=2,MAX=600*1024*1024;
const object=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const string=v=>typeof v==="string"&&v.length<=100000;
const maybe=v=>v===null||v===undefined||string(v);
const integer=v=>Number.isSafeInteger(v)&&v>=0;
const validDate=v=>string(v)&&timestamp(v)===v;
const fail=()=>{throw Error("Invalid or unsupported Music Archive backup.");};
const pick=(x,keys)=>Object.fromEntries(keys.map(k=>[k,x[k]??null]));
export function makeBackup(s){
    const payload=JSON.stringify({format:FORMAT,version:VERSION,created_at:new Date().toISOString(),...s});
    const blob=new Blob([payload],{type:"application/json"});
    if(blob.size>MAX)throw Error("Backup exceeds 600 MiB.");
    return blob;
}
export async function validateBackup(body){
    if(!(body instanceof Blob)||body.size>MAX)fail();
    let s;try{s=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await body.arrayBuffer()));}catch{fail();}
    if(!object(s)||s.format!==FORMAT||![1,VERSION].includes(s.version)||!["playlists","events","wrapped","albums"].every(k=>Array.isArray(s[k])))fail();
    const names=new Set(),ids=new Set(),playIds=new Set(),years=new Set(),albumIds=new Set();
    const playlists=s.playlists.map(p=>{
        if(!object(p)||!integer(p.id)||p.id>=Number.MAX_SAFE_INTEGER||p.id<1||ids.has(p.id)||!string(p.name)||!p.name||Array.from(p.name).length>250||names.has(p.name)||!Array.isArray(p.tracks))fail();
        ids.add(p.id);names.add(p.name);
        const label=validatePlaylistLabel(p.display_name??null);
        return {id:p.id,name:p.name,...(label?{display_name:label}:{}),tracks:p.tracks.map((r,i)=>{
            if(!object(r)||!string(r.title)||!r.title||!integer(r.duration)||!["uri","artist","album","release_date","isrc","album_uri","artist_uris"].every(k=>maybe(r[k]))||(r.added!=null&&!validDate(r.added)))fail();
            return {...pick(r,["uri","title","artist","album","duration","added","release_date","isrc","album_uri","artist_uris"]),position:i,artwork:safeArtwork(r.artwork)};
        })};
    });
    const events=s.events.map(r=>{
        if(!object(r)||typeof r.id!=="string"||!/^[0-9a-f]{64}$/.test(r.id)||playIds.has(r.id)||!validDate(r.ts)||!string(r.title)||!r.title||!integer(r.ms)||!["uri","artist","album","country"].every(k=>maybe(r[k]))||!["skipped","shuffle"].every(k=>r[k]==null||typeof r[k]==="boolean"))fail();
        if(r.platform!=null&&!platformCategories.includes(r.platform))fail();
        playIds.add(r.id);return pick(r,["id","ts","uri","title","artist","album","ms","skipped","shuffle","country","platform"]);
    });
    const wrapped=s.wrapped.map(r=>{if(!object(r)||!integer(r.year)||r.year<1||r.year>9999||years.has(r.year)||!integer(r.minutes)||r.minutes>600000)fail();years.add(r.year);return pick(r,["year","minutes"]);});
    const albums=s.albums.map(r=>{if(!object(r)||!string(r.uri)||!r.uri||albumIds.has(r.uri)||!maybe(r.name)||!maybe(r.artist)||(r.added!=null&&!validDate(r.added)))fail();albumIds.add(r.uri);return pick(r,["uri","name","artist","added"]);});
    const snapshotIds=new Set(),byId=new Map(playlists.map(p=>[p.id,p]));
    const snapshots=s.snapshots===undefined?[]:s.snapshots;
    if(!Array.isArray(snapshots))fail();
    const history=snapshots.map(h=>{
        if(!object(h)||!ids.has(h.playlist_id)||snapshotIds.has(h.playlist_id)||!Array.isArray(h.versions))fail();snapshotIds.add(h.playlist_id);
        return {playlist_id:h.playlist_id,versions:h.versions.map((v,i)=>{
            if(!object(v)||v.version!==i+1||(v.observed_at!==null&&!validDate(v.observed_at))||!Array.isArray(v.tracks))fail();
            return {version:v.version,observed_at:v.observed_at,tracks:v.tracks.map(t=>{if(!object(t)||!string(t.title)||!t.title||!maybe(t.uri)||!maybe(t.artist))fail();return pick(t,["uri","title","artist"]);})};
        })};
    });
    for(const h of history){if(h.versions.length&&!sameSequence(h.versions.at(-1).tracks,byId.get(h.playlist_id).tracks))fail();}
    const details=s.wrapped_details??[],detailYears=new Set();
    if(!Array.isArray(details))fail();
    const wrapped_details=details.map(v=>{const w=validateWrappedDetails(v);if(detailYears.has(w.year))fail();detailYears.add(w.year);return w;});
    return {playlists,events,wrapped,albums,snapshots:history,...(wrapped_details.length?{wrapped_details}:{})};
}
