import {validateWrappedDetails} from "./wrapped.js";
import {platformCategories} from "./platform.js";
import {sameSequence} from "./snapshots.js";
import {validatePlaylistLabel} from "./playlist-name.js";
import {safeArtwork} from "./extras.js";
import {timestamp} from "./local-core.js";
import {readBackupObject} from "./backup-reader.js";
import {validateNotes} from "./research-notes.js";
// Portable, normalized browser backup. Restore validates before replacing any store.
const FORMAT="music-archive-backup",VERSION=2,MAX=600*1024*1024;
const object=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const string=v=>typeof v==="string"&&v.length<=100000;
const maybe=v=>v===null||v===undefined||string(v);
const integer=v=>Number.isSafeInteger(v)&&v>=0;
const validDate=v=>string(v)&&timestamp(v)===v;
const fail=()=>{throw Error("Invalid or unsupported Music Archive backup.");};
const pick=(x,keys)=>Object.fromEntries(keys.map(k=>[k,x[k]??null]));
const arrayKeys=new Set(["playlists","events","wrapped","albums","snapshots","wrapped_details"]);
export function makeBackup(s){
    const data={format:FORMAT,version:VERSION,created_at:new Date().toISOString(),...s};
    const parts=[];let bytes=0,buffer=[],chars=0;
    function flush(){
        if(!buffer.length)return;
        const part=new Blob(buffer);bytes+=part.size;
        if(bytes>MAX)throw Error("Backup exceeds 600 MiB.");
        parts.push(part);buffer=[];chars=0;
    }
    function append(text){buffer.push(text);chars+=text.length;if(chars>=1024*1024)flush();}
    append("{");let firstKey=true;
    for(const [key,value] of Object.entries(data)){
        if(value===undefined)continue;
        if(!firstKey)append(",");firstKey=false;append(JSON.stringify(key)+":");
        if(Array.isArray(value)||(key==="events"&&value&&typeof value!=="string"&&typeof value[Symbol.iterator]==="function")){
            append("[");let first=true;
            for(const row of value){if(!first)append(",");first=false;append(JSON.stringify(row)??"null");}
            append("]");
        }else append(JSON.stringify(value)??"null");
    }
    append("}");flush();
    return new Blob(parts,{type:"application/json"});
}
export async function validateBackup(body,{asMap=false,intern=v=>v}={}){
    if(!(body instanceof Blob)||body.size>MAX)fail();
    const names=new Set(),ids=new Set(),years=new Set(),albumIds=new Set(),snapshotIds=new Set(),detailYears=new Set();
    const playlists=[],eventMap=new Map(),wrapped=[],albums=[],history=[],wrapped_details=[];
    const metadata=Object.create(null),present=new Set();
    const handlers={
        playlists(p){
            if(!object(p)||!integer(p.id)||p.id>=Number.MAX_SAFE_INTEGER||p.id<1||ids.has(p.id)||!string(p.name)||!p.name||Array.from(p.name).length>250||names.has(p.name)||!Array.isArray(p.tracks))fail();
            ids.add(p.id);names.add(p.name);
            const label=validatePlaylistLabel(p.display_name??null);
            playlists.push({id:p.id,name:p.name,...(label?{display_name:label}:{}),tracks:p.tracks.map((r,i)=>{
                if(!object(r)||!string(r.title)||!r.title||!integer(r.duration)||!["uri","artist","album","release_date","isrc","album_uri","artist_uris"].every(k=>maybe(r[k]))||(r.added!=null&&!validDate(r.added)))fail();
                return {...pick(r,["uri","title","artist","album","duration","added","release_date","isrc","album_uri","artist_uris"]),position:i,artwork:safeArtwork(r.artwork)};
            })});
        },
        events(r){
            if(!object(r)||typeof r.id!=="string"||!/^[0-9a-f]{64}$/.test(r.id)||eventMap.has(r.id)||!validDate(r.ts)||!string(r.title)||!r.title||!integer(r.ms)||!["uri","artist","album","country"].every(k=>maybe(r[k]))||!["skipped","shuffle"].every(k=>r[k]==null||typeof r[k]==="boolean"))fail();
            if(r.platform!=null&&!platformCategories.includes(r.platform))fail();
            eventMap.set(r.id,{id:r.id,ts:r.ts,uri:intern(r.uri??null),title:intern(r.title),artist:intern(r.artist??null),album:intern(r.album??null),ms:r.ms,skipped:r.skipped??null,shuffle:r.shuffle??null,country:intern(r.country??null),platform:r.platform??null});
        },
        wrapped(r){
            if(!object(r)||!integer(r.year)||r.year<1||r.year>9999||years.has(r.year)||!integer(r.minutes)||r.minutes>600000)fail();
            years.add(r.year);wrapped.push(pick(r,["year","minutes"]));
        },
        albums(r){
            if(!object(r)||!string(r.uri)||!r.uri||albumIds.has(r.uri)||!maybe(r.name)||!maybe(r.artist)||(r.added!=null&&!validDate(r.added)))fail();
            albumIds.add(r.uri);albums.push(pick(r,["uri","name","artist","added"]));
        },
        snapshots(h){
            if(!object(h)||!integer(h.playlist_id)||snapshotIds.has(h.playlist_id)||!Array.isArray(h.versions))fail();
            snapshotIds.add(h.playlist_id);
            history.push({playlist_id:h.playlist_id,versions:h.versions.map((v,i)=>{
                if(!object(v)||v.version!==i+1||(v.observed_at!==null&&!validDate(v.observed_at))||!Array.isArray(v.tracks))fail();
                return {version:v.version,observed_at:v.observed_at,tracks:v.tracks.map(t=>{if(!object(t)||!string(t.title)||!t.title||!maybe(t.uri)||!maybe(t.artist))fail();return pick(t,["uri","title","artist"]);})};
            })});
        },
        wrapped_details(v){
            const w=validateWrappedDetails(v);if(detailYears.has(w.year))fail();detailYears.add(w.year);wrapped_details.push(w);
        }
    };
    try{
        await readBackupObject(body,arrayKeys,key=>present.add(key),(key,row)=>handlers[key](row),(key,value)=>{
            if(arrayKeys.has(key)){if(key!=="wrapped_details"||value!==null)fail();}
            else if(key==="research_notes")metadata.research_notes=validateNotes(value);
            else if(key==="format"||key==="version")metadata[key]=value;
        });
    }catch{fail();}
    if(metadata.format!==FORMAT||![1,VERSION].includes(metadata.version)||!["playlists","events","wrapped","albums"].every(k=>present.has(k)))fail();
    const byId=new Map(playlists.map(p=>[p.id,p]));
    for(const h of history){if(!byId.has(h.playlist_id)||h.versions.length&&!sameSequence(h.versions.at(-1).tracks,byId.get(h.playlist_id).tracks))fail();}
    return {playlists,events:asMap?eventMap:[...eventMap.values()],wrapped,albums,snapshots:history,...(wrapped_details.length?{wrapped_details}:{}),...(metadata.research_notes?{research_notes:metadata.research_notes}:{})};
}
