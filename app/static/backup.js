import {validateAccountState} from "./account-data.js";
import {CompactEventStore,packDigest} from "./event-store.js";
import {validateWrappedDetails} from "./wrapped.js";
import {platformCategories} from "./platform.js";
import {sameSequence} from "./snapshots.js";
import {validatePlaylistLabel} from "./playlist-name.js";
import {safeArtwork} from "./extras.js";
import {timestamp} from "./local-core.js";
import {readBackupObject} from "./backup-reader.js";
import {validateNotes} from "./research-notes.js";
// Portable, normalized browser backup. Restore validates before replacing any store.
const FORMAT="music-archive-backup",VERSION=2,MAX=600*1024*1024,MAX_EXPANDED=2*1024*1024*1024;
const object=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const string=v=>typeof v==="string"&&v.length<=100000;
const maybe=v=>v===null||v===undefined||string(v);
const integer=v=>Number.isSafeInteger(v)&&v>=0;
const validDate=v=>string(v)&&timestamp(v)===v;
const fail=()=>{throw Error("Invalid or unsupported Music Archive backup.");};
const pick=(x,keys)=>Object.fromEntries(keys.map(k=>[k,x[k]??null]));
const arrayKeys=new Set(["playlists","events","wrapped","albums","snapshots","wrapped_details"]);
// Shared token generator; never stringify the complete event collection.
function* backupTokens(s){
    const data={format:FORMAT,version:s.account_data?3:VERSION,created_at:new Date().toISOString(),...s};
    yield "{";let firstKey=true;
    for(const [key,value] of Object.entries(data)){
        if(value===undefined)continue;
        if(!firstKey)yield ",";firstKey=false;yield JSON.stringify(key)+":";
        if(Array.isArray(value)||(key==="events"&&value&&typeof value!=="string"&&typeof value[Symbol.iterator]==="function")){
            yield "[";let first=true;
            for(const row of value){if(!first)yield ",";first=false;yield JSON.stringify(row)??"null";}
            yield "]";
        }else yield JSON.stringify(value)??"null";
    }
    yield "}";
}
function* backupChunks(s){
    let buffer=[],chars=0;
    for(const token of backupTokens(s)){
        buffer.push(token);chars+=token.length;
        if(chars>=1024*1024){yield buffer.join("");buffer=[];chars=0;}
    }
    if(buffer.length)yield buffer.join("");
}
export function makeBackup(s){
    const parts=[];let bytes=0;
    for(const chunk of backupChunks(s)){
        const part=new Blob([chunk]);bytes+=part.size;
        if(bytes>MAX)throw Error("Backup exceeds 600 MiB.");
        parts.push(part);
    }
    return new Blob(parts,{type:"application/json"});
}
export async function makeCompressedBackup(s){
    if(typeof CompressionStream!=="function")throw Error("Compressed backups are unavailable in this browser.");
    const encoder=new TextEncoder(),chunks=backupChunks(s);let expanded=0;
    const source=new ReadableStream({
        pull(controller){
            const next=chunks.next();
            if(next.done){controller.close();return;}
            const bytes=encoder.encode(next.value);expanded+=bytes.byteLength;
            if(expanded>MAX_EXPANDED)throw Error("Expanded backup exceeds 2 GiB.");
            controller.enqueue(bytes);
        },
        cancel(){chunks.return();}
    });
    const reader=source.pipeThrough(new CompressionStream("gzip")).getReader(),parts=[];
    let size=0,done=false;
    try{
        while(true){
            const r=await reader.read();if(r.done){done=true;break;}
            size+=r.value.byteLength;if(size>MAX)throw Error("Backup exceeds 600 MiB.");
            parts.push(r.value);
        }
        return new Blob(parts,{type:"application/gzip"});
    }finally{
        if(!done)await reader.cancel().catch(()=>{});
        reader.releaseLock();
    }
}
export async function validateBackup(body,{asMap=false,intern=v=>v,eventStore=new Map()}={}){
    if(!(body instanceof Blob)||body.size>MAX)fail();
    const magic=new Uint8Array(await body.slice(0,2).arrayBuffer()),gzip=magic[0]===0x1f&&magic[1]===0x8b;
    if(gzip&&typeof DecompressionStream!=="function")throw Error("Compressed backups are unavailable in this browser.");
    const stream=gzip?body.stream().pipeThrough(new DecompressionStream("gzip")):body.stream();
    const names=new Set(),ids=new Set(),years=new Set(),albumIds=new Set(),snapshotIds=new Set(),detailYears=new Set();
    const playlists=[],eventMap=eventStore,wrapped=[],albums=[],history=[],wrapped_details=[];
    const metadata=Object.create(null),present=new Set();
    const compact=eventMap instanceof CompactEventStore;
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
            if(!object(r)||typeof r.id!=="string"||r.id.length!==64||!/^[0-9a-f]{64}$/.test(r.id)||!validDate(r.ts)||!string(r.title)||!r.title||!integer(r.ms)||!["uri","artist","album","country"].every(k=>maybe(r[k]))||!["skipped","shuffle"].every(k=>r[k]==null||typeof r[k]==="boolean"))fail();
            if(r.platform!=null&&!platformCategories.includes(r.platform))fail();
            if(compact){
                // Pack once; append rejects duplicates before mutating the staging store.
                eventMap.appendRestored(packDigest(r.id),r.ts,intern(r.uri??null),intern(r.title),intern(r.artist??null),intern(r.album??null),r.ms,r.skipped??null,r.shuffle??null,intern(r.country??null),r.platform??null);
            }else{
                if(eventMap.has(r.id))fail();
                eventMap.set(r.id,{id:r.id,ts:r.ts,uri:intern(r.uri??null),title:intern(r.title),artist:intern(r.artist??null),album:intern(r.album??null),ms:r.ms,skipped:r.skipped??null,shuffle:r.shuffle??null,country:intern(r.country??null),platform:r.platform??null});
            }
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
        await readBackupObject(stream,arrayKeys,key=>present.add(key),(key,row)=>handlers[key](row),(key,value)=>{
            if(arrayKeys.has(key)){if(key!=="wrapped_details"||value!==null)fail();}
            else if(key==="research_notes")metadata.research_notes=validateNotes(value);
            else if(key==="account_data")metadata.account_data=value;
            else if(key==="format"||key==="version")metadata[key]=value;
        },gzip?MAX_EXPANDED:MAX);
    }catch{fail();}
    if(metadata.format!==FORMAT||![1,VERSION,3].includes(metadata.version)||!["playlists","events","wrapped","albums"].every(k=>present.has(k)))fail();
    const byId=new Map(playlists.map(p=>[p.id,p]));
    for(const h of history){if(!byId.has(h.playlist_id)||h.versions.length&&!sameSequence(h.versions.at(-1).tracks,byId.get(h.playlist_id).tracks))fail();}
    if(metadata.version===3&&!metadata.account_data||metadata.account_data&&metadata.version!==3)fail();
    let account_data;
    try{if(metadata.account_data)account_data=validateAccountState(metadata.account_data,eventMap,ids);}catch{fail();}
    return {...(account_data?{account_data}:{}),playlists,events:asMap?eventMap:[...eventMap.values()],wrapped,albums,snapshots:history,...(wrapped_details.length?{wrapped_details}:{}),...(metadata.research_notes?{research_notes:metadata.research_notes}:{})};
}
