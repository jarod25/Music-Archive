import {artistKey,albumKey} from "./identity-resolution.js";
import {classifyPlatform} from "./platform.js";
import {playlistLabel} from "./playlist-name.js";
import {safeArtwork} from "./extras.js";
import {localClock} from "./clock.js";
import {stagedCompactEvent} from "./event-store.js";
// Pure parsers and aggregations for the browser-local edition.
const MAX_MS = Number.MAX_SAFE_INTEGER;
const text = v => typeof v === "string" && v ? v : null;
export const number = v => {
    if(typeof v!=="string"&&typeof v!=="number"&&typeof v!=="boolean")return 0;
    if(typeof v==="string"&&v.trim()&&!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim()))return 0;
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(MAX_MS, Math.trunc(n))) : 0;
};
// Canonical Spotify UTC timestamps dominate history imports. Validate the
// Gregorian calendar and time fields directly before accepting the input.
// Non-canonical strings retain the existing Date-based normalization.
const canonicalUTC=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
export function timestamp(v) {
    if(typeof v!=="string")return null;
    if((v.length===20||v.length===24)&&canonicalUTC.test(v)){
        const pair=i=>(v.charCodeAt(i)-48)*10+v.charCodeAt(i+1)-48;
        const y=pair(0)*100+pair(2),m=pair(5),d=pair(8),hour=pair(11);
        const leap=y%4===0&&(y%100!==0||y%400===0);
        const max=m===2?(leap?29:28):m===4||m===6||m===9||m===11?30:31;
        if(!y||m<1||m>12||d<1||d>max||pair(14)>59||pair(17)>59)return null;
        if(hour<24)return v.length===24?v:v.slice(0,19)+".000Z";
        // Date accepts exactly 24:00:00 and normalizes to the next day.
        // Leave this uncommon case, and invalid hours, to the old path.
    }
    if (!/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
    const day=v.slice(0,10),check=new Date(day+"T00:00:00Z");
    if(day.startsWith("0000")||!Number.isFinite(check.getTime())||check.toISOString().slice(0,10)!==day)return null;
    const candidate = /(?:Z|[+-]\d{2}:\d{2})$/i.test(v) ? v : v + (v.length === 10 ? "T00:00:00Z" : "Z");
    const date = new Date(candidate);
    if(!Number.isFinite(date.getTime()))return null;
    const result=date.toISOString();return /^\d{4}-/.test(result)&&!result.startsWith("0000")?result:null;
}
// The bounds apply to playback-end local calendar dates, never to existing rows.
// Return null for the default unlimited path.
export function listeningImportRange(since="",until="",tz="UTC"){
    const valid=v=>v===""||typeof v==="string"&&v.length===10&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&timestamp(v+"T00:00:00Z")!==null;
    let clock;
    try{
        if(typeof tz!=="string"||!tz||tz.length>100)throw Error();
        clock=localClock(tz,false,true);
    }catch{throw Error("Invalid import time zone.");}
    if(!valid(since)||!valid(until)||since&&until&&since>until)throw Error("Invalid import date range.");
    if(!since&&!until)return null;
    const shifted=(day,delta)=>new Date(Date.parse(day+"T00:00:00Z")+delta*86400000).toISOString().slice(0,10);
    const before=since&&since!=="0001-01-01"?shifted(since,-1):since;
    const after=until&&until!=="9999-12-31"?shifted(until,1):until;
    return ts=>{
        const day=ts.slice(0,10);
        if(tz==="UTC")return (!since||day>=since)&&(!until||day<=until);
        if(since&&day<before||until&&day>after)return false;
        if((!since||day>since)&&(!until||day<until))return true;
        const local=clock(ts);return (!since||local>=since)&&(!until||local<=until);
    };
}
const addedAt = v => { const t = timestamp(v); return t && !t.startsWith("1970") ? t : null; };
// Visit rows while parsing; large CSVs need not retain an intermediate table.
function visitCsv(input,{strict=false,maxRows=Infinity}={},onHeader=()=>{},onRow=()=>{}) {
    let header=null,count=0;
    let row = [], field = "", quoted = false, afterQuote = false;
    input = input.replace(/^\uFEFF/, "");
    const pushField = () => { row.push(field); field = ""; afterQuote = false; };
    const pushRow = () => {
        pushField();
        if(row.some(Boolean)){
            if(strict&&header&&row.length!==header.length)throw Error("Invalid CSV row width");
            if(count>=maxRows+1)throw Error("Too many CSV records");
            if(header===null){header=row;onHeader(header);}else onRow(row,header);
            count++;
        }
        row=[];
    };
    for (let i = 0; i < input.length; i++) {
        const c = input[i];
        if (quoted) {
            if (c === '"' && input[i+1] === '"') { field += '"'; i++; }
            else if (c === '"') { quoted = false; afterQuote = true; }
            else field += c;
        } else if (c === "," ) pushField();
        else if (c === "\r" || c === "\n") {
            pushRow();
            if (c === "\r" && input[i+1] === "\n") i++;
        } else if (c === '"' && !field && !afterQuote) quoted = true;
        else if (afterQuote||strict&&c==='"') throw Error("Unexpected character after closing CSV quote");
        else field += c;
    }
    if (quoted) throw Error("Unclosed CSV quote");
    if (row.length || field || afterQuote) pushRow();
    header=header||[];
    if(strict&&new Set(header).size!==header.length)throw Error("Repeated CSV column");
    return header;
}
export function parseCsv(input,options={}){
    const rows=[];
    const header=visitCsv(input,options,undefined,(row,keys)=>rows.push(Object.fromEntries(keys.map((k,i)=>[k,row[i]??""]))));
    return {header,rows};
}
const get = (r, ...keys) => keys.map(k=>r[k]).find(Boolean) || null;
const aliases = {
    uri:["Track URI","URI du titre"], title:["Track Name","Nom du titre"], artist:["Artist Name(s)","Nom(s) de l'artiste"],
    album:["Album Name","Nom de l'album"], duration:["Track Duration (ms)","Duration (ms)","Durée du titre (ms)"],
    added:["Added At","Ajouté le"], release:["Album Release Date","Date de sortie de l'album"],
    artwork:["Album Image URL","URL de l’image de l’album","URL de l'image de l'album"], isrc:["ISRC"], album_uri:["Album URI","URI de l'album"], artist_uris:["Artist URI(s)","URI(s) de l'artiste"]
};
// Last duplicate column wins, matching Object.fromEntries in parseCsv.
function columnPlan(header,fields){
    const columns=new Map(header.map((name,i)=>[name,i]));
    return Object.fromEntries(Object.entries(fields).map(([field,keys])=>[field,keys.map(k=>columns.get(k)).filter(i=>i!==undefined)]));
}
function projected(row,indices){
    for(const i of indices)if(row[i])return row[i];
    return null;
}
function visitProjected(input,fields,consume,project=true){
    if(!project){
        const {header,rows}=parseCsv(input);
        for(const row of rows)consume(k=>get(row,...fields[k]));
        return header;
    }
    let plan;
    return visitCsv(input,{},header=>{plan=columnPlan(header,fields);},row=>consume(k=>projected(row,plan[k])));
}
export function parsePlaylist(name,input,project=true){
    const tracks=[];
    const header=visitProjected(input,aliases,f=>{
        const uri=f("uri"),title=f("title");
        if(!uri&&!title)return;
        tracks.push({position:tracks.length,uri,title:title||"Unknown track",artist:f("artist"),album:f("album"),duration:number(f("duration")),added:addedAt(f("added")),release_date:f("release"),isrc:f("isrc"),album_uri:f("album_uri"),artist_uris:f("artist_uris"),artwork:safeArtwork(f("artwork"))});
    },project);
    if(!aliases.title.some(k=>header.includes(k)))throw Error("Unrecognized Exportify CSV");
    return {name:Array.from(name).slice(0,250).join(""),tracks};
}
const albumAliases={uri:["Album URI","URI de l’album","URI de l'album"],name:["Album Name","Nom de l'album"],artist:["Album Artist Name(s)","Nom(s) de l'artiste de l'album"],added:["Added At","Ajouté le"]};
export function parseAlbums(input,project=true){
    const albums=new Map();
    const header=visitProjected(input,albumAliases,f=>{
        const id=f("uri");
        if(id)albums.set(id,{uri:id,name:f("name"),artist:f("artist"),added:addedAt(f("added"))});
    },project);
    if(!albumAliases.uri.some(k=>header.includes(k)))throw Error("Unrecognized album CSV");
    return [...albums.values()];
}
function historyArray(input){
    const data=JSON.parse(input);
    if(!Array.isArray(data)|| (data.length && !data.some(r=>r && typeof r==="object" && "ts" in r && "ms_played" in r))) throw Error("Expected an Extended Streaming History JSON array");
    return data;
}
// Intern repeated metadata, never timestamps, fingerprints or raw device identifiers.
// Bound the pool so unusually diverse archives do not create an unbounded second index.
// Bound both entry overhead and retained string payload. A full pool simply
// stops admitting new strings; the archive always retains the original value.
export function metadataPool({maxEntries=200000,maxChars=16*1024*1024,maxStringChars=2048}={}){
    const strings=new Map();let chars=0;
    const intern=v=>{
        if(typeof v!=="string"||v.length>maxStringChars)return v;
        const old=strings.get(v);if(old!==undefined)return old;
        if(strings.size<maxEntries&&v.length<=maxChars-chars){
            strings.set(v,v);chars+=v.length;
        }
        return v;
    };
    return {intern,clear(){strings.clear();chars=0;},usage:()=>({entries:strings.size,chars})};
}
// Reuse only the last short platform string within a member. Raw device
// metadata is never interned, written to the archive or shared across imports.
function memberPlatform(){
    let previous,category=null;
    return raw=>{
        if(typeof raw!=="string")return null;
        if(raw.length>256){previous=undefined;return classifyPlatform(raw);}
        if(raw!==previous){previous=raw;category=classifyPlatform(raw);}
        return category;
    };
}
function historyEvent(r,intern=v=>v,identities=null,compactRows=false,platformOf=classifyPlatform,inRange=null){
    if(!r||typeof r!=="object")return null;
    const ts=timestamp(r.ts),title=text(r.master_metadata_track_name);
    if(!ts||!title)return null;
    if(inRange&&!inRange(ts))return false;
    const uri=text(r.spotify_track_uri),artist=text(r.master_metadata_album_artist_name),album=text(r.master_metadata_album_album_name),ms=number(r.ms_played);
    const skipped=typeof r.skipped==="boolean"?r.skipped:null,shuffle=typeof r.shuffle==="boolean"?r.shuffle:null,country=text(r.conn_country);
    // Keep the existing identity format for compatibility with earlier backups.
    const identity=JSON.stringify([ts,uri,title,artist,album,ms,skipped,shuffle,country,text(r.platform),text(r.reason_start),text(r.reason_end)]);
    if(identities){
        // Only these freshly allocated import rows can be updated by hashing.
        identities.push(identity);
        if(compactRows)return stagedCompactEvent(ts,intern(uri),intern(title),intern(artist),intern(album),ms,skipped,shuffle,intern(country),platformOf(r.platform));
        return {ts,uri:intern(uri),title:intern(title),artist:intern(artist),album:intern(album),ms,skipped,shuffle,country:intern(country),platform:platformOf(r.platform),id:null};
    }
    return {identity,ts,uri:intern(uri),title:intern(title),artist:intern(artist),album:intern(album),ms,skipped,shuffle,country:intern(country),platform:platformOf(r.platform)};
}
export function parseHistory(input){
    const data=historyArray(input),events=[];let excluded=0;
    for(const r of data){const e=historyEvent(r);if(e)events.push(e);else excluded++;}
    return {events,excluded};
}
const hex=Array.from({length:256},(_,i)=>i.toString(16).padStart(2,"0"));
// Web Crypto snapshots the BufferSource synchronously on digest invocation.
// Each invocation can therefore reuse this private buffer while digests run
// concurrently; oversized UTF-8 inputs retain the original encoding path.
function hashIdentity(identity,enc,scratch){
    if(scratch&&identity.length<=scratch.length){
        const {read,written}=enc.encodeInto(identity,scratch);
        if(read===identity.length)return crypto.subtle.digest("SHA-256",scratch.subarray(0,written));
    }
    return crypto.subtle.digest("SHA-256",enc.encode(identity));
}
function digestId(buffer,packed){
    const bytes=new Uint8Array(buffer);
    if(packed)return String.fromCharCode(...bytes);
    if(typeof bytes.toHex==="function")return bytes.toHex();
    const parts=new Array(bytes.length);
    for(let i=0;i<bytes.length;i++)parts[i]=hex[bytes[i]];
    return parts.join("");
}
async function hashBatch(batch,enc,packed=false,identities=null,scratch=null,compactRows=false,joinDigests=true,reuseAdjacent=true,profile=null){
    if(identities&&joinDigests){
        // Owned rows already exist. Join the Web Crypto promises once, then fill
        // their exact IDs synchronously instead of allocating an async wrapper
        // promise and continuation for every event.
        let previousIdentity=null,previousPromise=null,reused=0;
        const pending=identities.map(identity=>{
            // Compare the complete canonical identity, never a truncated hash,
            // and keep the reuse confined to this bounded batch.
            if(reuseAdjacent&&identity===previousIdentity){reused++;return previousPromise;}
            previousIdentity=identity;
            try{previousPromise=hashIdentity(identity,enc,scratch);}
            catch(error){previousPromise=Promise.reject(error);}
            return previousPromise;
        });
        if(profile){profile.digest_calls+=pending.length-reused;profile.digest_reuses+=reused;}
        const digests=await Promise.all(pending);
        let previousBuffer=null,previousId=null;
        for(let i=0;i<batch.length;i++){
            const buffer=digests[i],id=buffer===previousBuffer?previousId:digestId(buffer,packed);
            previousBuffer=buffer;previousId=id;
            if(compactRows)batch[i].digest=id;else batch[i].id=id;
        }
        return batch;
    }
    if(profile)profile.digest_calls+=batch.length;
    return Promise.all(batch.map(async (e,i)=>{
        const id=digestId(await hashIdentity(identities?identities[i]:e.identity,enc,scratch),packed);
        if(identities){if(compactRows)e.digest=id;else e.id=id;return e;}
        // Public fingerprint() still returns independent rows without mutating its input.
        return {ts:e.ts,uri:e.uri,title:e.title,artist:e.artist,album:e.album,ms:e.ms,skipped:e.skipped,shuffle:e.shuffle,country:e.country,platform:e.platform,id};
    }));
}
export async function fingerprint(events){
    const enc=new TextEncoder(),result=[];
    for(let i=0;i<events.length;i+=512)result.push(...await hashBatch(events.slice(i,i+512),enc));
    return result;
}
// Index only batch boundaries, not every record. JSON.parse remains the syntax
// validator for each batch; quoted strings and nested structures are never split.
function historyBatches(input,size=512){
    const white=c=>c===32||c===9||c===10||c===13;
    let i=0;
    while(white(input.charCodeAt(i)))i++;
    if(input.charCodeAt(i++)!==91)throw Error("Expected an Extended Streaming History JSON array");
    let start=i,depth=0,quoted=false,hasValue=false,total=0;
    const slices=[];
    for(;i<input.length;i++){
        const c=input.charCodeAt(i);
        if(quoted){
            if(c===92)i++;
            else if(c===34)quoted=false;
            continue;
        }
        if(c===34){quoted=true;hasValue=true;continue;}
        if(c===91||c===123){depth++;hasValue=true;continue;}
        if(depth){
            if(c===93||c===125)depth--;
            continue;
        }
        if(c===44||c===93){
            if(!hasValue){
                if(c!==93||total!==0)throw Error("Invalid JSON array element");
            }else{
                total++;
                if(c===93||total%size===0){slices.push([start,i]);start=i+1;}
            }
            if(c===93){
                for(i++;i<input.length;i++)if(!white(input.charCodeAt(i)))throw Error("Unexpected data after JSON array");
                return {total,slices};
            }
            hasValue=false;
        }else if(c===125)throw Error("Invalid JSON array");
        else if(!white(c))hasValue=true;
    }
    throw Error("Incomplete JSON array");
}
// Small members can use native JSON.parse directly, avoiding a JS character scan
// and repeated JSON parsing. The cap bounds transient raw records independently
// of the size of the whole archive. Large members retain the bounded scanner.
const NATIVE_HISTORY_CHARS=8*1024*1024;
// Browser capability hints are deliberately conservative. They are advisory,
// not measurements of available RAM or of the Web Crypto thread pool.
// Keep the previously tested default when hints are missing or unreliable.
export function importBudget({hardwareConcurrency,deviceMemory}={}){
    const cores=Number.isFinite(hardwareConcurrency)&&hardwareConcurrency>=1?Math.floor(hardwareConcurrency):null;
    const memory=Number.isFinite(deviceMemory)&&deviceMemory>0?deviceMemory:null;
    if((cores!==null&&cores<=2)||(memory!==null&&memory<=1))
        return {batchSize:128,nativeLimit:1024*1024,zipAhead:false};
    if((cores!==null&&cores<=4)||(memory!==null&&memory<=2))
        return {batchSize:256,nativeLimit:4*1024*1024,zipAhead:false};
    return {batchSize:512,nativeLimit:NATIVE_HISTORY_CHARS,zipAhead:true};
}
function historySource(input,nativeLimit,batchSize){
    if(input.length<=nativeLimit){
        const data=historyArray(input);
        return {total:data.length,*batches(){
            for(let i=0;i<data.length;i+=batchSize){
                const end=Math.min(i+batchSize,data.length),batch=data.slice(i,end);
                // Release already processed raw records, including ignored private fields.
                data.fill(null,i,end);
                yield batch;
            }
        }};
    }
    const {total,slices}=historyBatches(input,batchSize);
    return {total,*batches(){for(const [start,end] of slices)yield JSON.parse("["+input.slice(start,end)+"]");}};
}
// Normalize/hash bounded batches; stage only new IDs until this member has
// finished, preserving file-level atomicity. The final parameter allows parity
// and same-run reference benchmarks of parsing, row allocation and encoding.
export async function collectHistory(input,existing,report=()=>{},intern=metadataPool().intern,nativeLimit=NATIVE_HISTORY_CHARS,reuseRows=true,reuseBuffer=true,{batchSize=512,profile=null,compactRows=false,joinDigests=true,cachePlatform=true,reuseAdjacent=true,inRange=null}={}){
    // Diagnostic knobs are bounded, internal-only; the production default stays 512.
    if(![128,256,512,1024,2048].includes(batchSize))throw Error("Invalid history batch size");
    const now=profile?()=>performance.now():null;
    let phase=now?now():0;
    if(profile)Object.assign(profile,{source_ms:0,parse_ms:0,normalize_ms:0,hash_ms:0,stage_ms:0,batches:0,digest_calls:0,digest_reuses:0});
    const packed=typeof existing.getPacked==="function";
    if(compactRows&&(!packed||!reuseRows))throw Error("Compact staging requires an owned packed event store");
    const lookup=packed?id=>existing.getPacked(id):id=>existing.get(id);
    const {total,batches}=historySource(input,nativeLimit,batchSize),staged=new Map(),enriched=new Map(),enc=new TextEncoder();
    if(profile){const t=now();profile.source_ms=t-phase;phase=t;}
    const scratch=reuseBuffer&&typeof enc.encodeInto==="function"?new Uint8Array(4096):null;
    const platformOf=cachePlatform?memberPlatform():classifyPlatform;
    let excluded=0,duplicates=0,done=0,recognized=false,outsideRange=0;
    report({stage:"history",done:0,total});
    if(profile)phase=now();
    for(const data of batches()){
        if(profile){const t=now();profile.parse_ms+=t-phase;profile.batches++;phase=t;}
        const batch=[],identities=reuseRows?[]:null;
        for(const r of data){
            if(r&&typeof r==="object"&&"ts" in r&&"ms_played" in r)recognized=true;
            const e=historyEvent(r,intern,identities,compactRows,platformOf,inRange);
            if(e)batch.push(e);else if(e===false)outsideRange++;else excluded++;
        }
        done+=data.length;
        if(profile){const t=now();profile.normalize_ms+=t-phase;phase=t;}
        const hashed=await hashBatch(batch,enc,packed,identities,scratch,compactRows,joinDigests,reuseAdjacent,profile);
        if(profile){const t=now();profile.hash_ms+=t-phase;phase=t;}
        for(const e of hashed){
            const id=compactRows?e.digest:e.id,previous=lookup(id);
            if(previous||staged.has(id)){
                duplicates++;
                if(previous&&!previous.platform&&e.platform)enriched.set(id,e.platform);
            }else staged.set(id,e);
        }
        if(profile){const t=now();profile.stage_ms+=t-phase;}
        if(done===total||done%8192===0)report({stage:"history",done,total});
        if(profile)phase=now();
    }
    if(done!==total||total&&!recognized)throw Error("Expected an Extended Streaming History JSON array");
    return {staged,enriched,excluded,duplicates,...(inRange?{outsideRange}:{})};
}
const sortedSeries = m => [...m].sort(([a],[b])=>a.localeCompare(b)).map(([label,ms])=>({label,ms}));
const addCount=(m,k,n)=>m.set(k,(m.get(k)||0)+n);
const trackKey=t=>t.uri||JSON.stringify([t.artist||null,t.title]);
const codeSort=(a,b)=>a<b?-1:a>b?1:0;
const isoWeek=day=>{
    const d=new Date(day+"T00:00:00Z");
    d.setUTCDate(d.getUTCDate()+4-(d.getUTCDay()||7));
    const year=d.getUTCFullYear(),start=new Date(d);
    start.setUTCMonth(0,1);
    const week=Math.ceil(((d-start)/86400000+1)/7);
    return year+"-W"+String(week).padStart(2,"0");
};
export function playlistSummary(playlists){
    const groups=new Map(), sets=new Map();
    for(const p of playlists){
        const keys=[...new Set(p.tracks.map(trackKey))].sort(codeSort);
        const signature=JSON.stringify(keys);
        sets.set(p.id,signature);
        if(keys.length){if(!groups.has(signature))groups.set(signature,[]);groups.get(signature).push(p);}
    }
    return playlists.map(p=>({
        id:p.id,name:p.name,display_name:p.display_name||null,tracks:p.tracks.length,duration:p.tracks.reduce((s,t)=>s+t.duration,0),
        first_added:p.tracks.reduce((min,t)=>t.added&&(!min||t.added<min)?t.added:min,null),
        kind:p.name.toLowerCase()==="liked"?"liked":"playlist",
        same_content:(groups.get(sets.get(p.id))||[]).filter(q=>q.id!==p.id).map(q=>q.name),
        same_content_labels:(groups.get(sets.get(p.id))||[]).filter(q=>q.id!==p.id).map(playlistLabel)
    })).sort((a,b)=>b.tracks-a.tracks||codeSort(a.name,b.name));
}
export function playlistGrowth(p){
    const growth=new Map();
    for(const t of p.tracks)if(t.added)addCount(growth,t.added.slice(0,7),1);
    return [...growth].sort(([a],[b])=>codeSort(a,b)).map(([month,count])=>({month,count}));
}
export function playlistDetail(p,q="",limit=100,offset=0,knownGrowth=null){
    const search=q.toLowerCase();
    const matches=t=>(t.title+" "+(t.artist||"")).toLowerCase().includes(search);
    let tracks,total;
    if(search&&Number.isSafeInteger(offset)&&offset>=0&&Number.isSafeInteger(limit)&&limit>=0){
        // Count every match but retain only the requested page, not a filtered
        // reference array proportional to the entire collection.
        tracks=[];total=0;
        for(const t of p.tracks)if(matches(t)){
            if(total>=offset&&tracks.length<limit)tracks.push(t);
            total++;
        }
    }else{
        const rows=search?p.tracks.filter(matches):p.tracks;
        tracks=rows.slice(offset,offset+limit);total=rows.length;
    }
    return {playlist:{id:p.id,name:p.name,display_name:p.display_name||null},tracks,total,
        growth:knownGrowth??playlistGrowth(p)};
}
export function stats(events,playlists=[],wrapped=[],savedAlbums=[],params={}){
    return aggregateStats(events,playlists,wrapped,savedAlbums,params,false);
}
export function statsForMetrics(events,playlists=[],wrapped=[],savedAlbums=[],params={},reuseDay=true,normalized=false,knownLibrary=null,knownHistory=null,chronological=false,calendarRefs=true,identity=null){
    return aggregateStats(events,playlists,wrapped,savedAlbums,params,true,reuseDay,normalized,knownLibrary,knownHistory,chronological,calendarRefs,identity);
}
// Bounded max-heap of the best k rows; comparator has exactly the old rank/tie semantics.
function bestRows(values,compare,k=100){
    const heap=[];
    for(const value of values){
        if(heap.length<k){
            let i=heap.length;heap.push(value);
            while(i>0){const parent=(i-1)>>1;if(compare(heap[parent],value)>=0)break;heap[i]=heap[parent];i=parent;}
            heap[i]=value;
        }else if(compare(value,heap[0])<0){
            let i=0;
            while(i*2+1<heap.length){
                let child=i*2+1;
                if(child+1<heap.length&&compare(heap[child+1],heap[child])>0)child++;
                if(compare(value,heap[child])>=0)break;
                heap[i]=heap[child];i=child;
            }
            heap[i]=value;
        }
    }
    return heap.sort(compare);
}
// Membership count includes every row; only exact Spotify track/local
// prefixes participate in the unique URI counts. No temporary filtered arrays.
export function libraryCounts(playlists){
    const tracks=new Set(),locals=new Set();let entries=0,playlistCount=0;
    for(const p of playlists){
        if(p.name.toLowerCase()!=="liked")playlistCount++;
        for(const t of p.tracks){
            entries++;
            if(t.uri?.startsWith("spotify:track:"))tracks.add(t.uri);
            else if(t.uri?.startsWith("spotify:local:"))locals.add(t.uri);
        }
    }
    return {playlists:playlistCount,library_tracks:tracks.size,local_tracks:locals.size,library_entries:entries};
}
function aggregateStats(events,playlists,wrapped,savedAlbums,params,both,reuseDay=true,normalized=false,knownLibrary=null,knownHistory=null,chronological=false,calendarRefs=true,identity=null){
    const {year="all",tz="UTC",metric="ms",until="",since=""}=params;
    if(year!=="all"&&(!/^\d{1,4}$/.test(year)||Number(year)<1))throw Error("Invalid year");
    if(!["ms","plays"].includes(metric))throw Error("Invalid metric");
    if(until&&(!/^\d{4}-\d{2}-\d{2}$/.test(until)||!timestamp(until)))throw Error("Invalid cutoff");
    if(since&&(!/^\d{4}-\d{2}-\d{2}$/.test(since)||!timestamp(since))||since&&until&&since>until)throw Error("Invalid start date");
    const clockOf=localClock(tz,true,normalized);
    const artists=new Map(),tracks=new Map(),albums=new Map(),days=new Map(),months=new Map(),years=new Map(),weeks=new Map(),countries=new Map(),allYears=new Set();
    const heat=Array.from({length:7},()=>Array(24).fill(0));
    let total=0,count=0,positive=0,skips=0,known=0,start=null,end=null;
    const dayCache=new Map(),yearFilter=year==="all"?null:Number(year);
    const direct=normalized&&reuseDay&&calendarRefs;
    // Calendar counters are private to this calculation. A day holds direct
    // references to its week, month and year counters, not copied totals.
    // Each counter still receives every addition in the original event order.
    function counter(map,key){let v=map.get(key);if(!v){v={ms:0};map.set(key,v);}return v;}
    // Reuse composite album keys without retaining a second unbounded identity map.
    let prevArtist,prevAlbum,prevAlbumKey;
    // Keep only the most recent local day's metadata on the hot path.
    // Unordered archives still use the same exact per-day lookup.
    let previousDay,previousYear,previousClock,previousSelected;
    function add(map,key,name,ms,artist=null){
        let v=map.get(key);
        if(!v){v={key,name,artist,ms:0,plays:0};map.set(key,v);}
        else if((name!==v.name&&codeSort(name,v.name)<0)||(name===v.name&&artist!==v.artist&&codeSort(artist||"",v.artist||"")<0)){v.name=name;v.artist=artist;}
        v.ms+=ms;v.plays++;
    }
    // Global bounds and local years are independent of the requested scope.
    // With a trusted revision summary, skip irrelevant UTC dates before
    // converting them; keep original iteration order and exact local filters.
    const summary=normalized?knownHistory:null;
    let coarseStart="",coarseEnd="";
    if(summary){
        start=summary.history_start;end=summary.history_end;
        for(const y of summary.available_years)allYears.add(y);
        if(tz==="UTC"||(start&&end&&start>="0002-01-01"&&end<"9999-01-01")){
            coarseStart=since;coarseEnd=until;
            if(yearFilter!==null){
                const y=String(yearFilter).padStart(4,"0"),first=y+"-01-01",last=y+"-12-31";
                if(!coarseStart||coarseStart<first)coarseStart=first;
                if(!coarseEnd||coarseEnd>last)coarseEnd=last;
            }
            if(tz!=="UTC"){
                if(coarseStart)coarseStart=coarseStart==="0001-01-01"?"":new Date(Date.parse(coarseStart+"T00:00:00Z")-86400000).toISOString().slice(0,10);
                if(coarseEnd)coarseEnd=coarseEnd==="9999-12-31"?"":new Date(Date.parse(coarseEnd+"T00:00:00Z")+86400000).toISOString().slice(0,10);
            }
        }
    }
    // Canonical timestamps compare lexically against date boundaries.
    // A trusted ascending store can stop at the first out-of-range upper
    // bound, without allocating an index or changing the aggregation order.
    const upperBound=coarseEnd?coarseEnd+"T\uffff":"";
    for(let r of events){
        if(!summary){
            if(!start||r.ts<start)start=r.ts;if(!end||r.ts>end)end=r.ts;
        }else{
            if(upperBound&&r.ts>upperBound){if(chronological)break;continue;}
            if(coarseStart&&r.ts<coarseStart)continue;
        }
        const local=clockOf(r.ts),day=local.slice(0,10);
        if(!reuseDay||day!==previousDay){
            const yearNumber=Number(day.slice(0,4));
            previousDay=day;previousYear=String(yearNumber);previousClock=undefined;
            if(!summary)allYears.add(previousYear);
            previousSelected=(yearFilter===null||yearFilter===yearNumber)&&(!until||day<=until)&&(!since||day>=since);
        }
        if(!previousSelected)continue;
        const y=previousYear;
        count++;total+=r.ms;
        if(r.skipped!==null&&r.skipped!==undefined){known++;if(r.skipped)skips++;}
        if(r.ms<=0)continue;
        positive++;
        if(identity)r=identity.project(r);
        const artist=r.artist||"Unknown artist",album=r.album||"Unknown album";
        const ak=artistKey(r)||"Unknown artist";
        if(!r.album_id&&(ak!==prevArtist||album!==prevAlbum)){prevArtist=ak;prevAlbum=album;prevAlbumKey=albumKey(r);}
        add(artists,ak,artist,r.ms);add(tracks,r.uri||JSON.stringify([artist,r.title]),r.title,r.ms,artist);add(albums,r.album_id||prevAlbumKey,album,r.ms,artist);
        let clock=previousClock||(direct?days:dayCache).get(day);
        if(!clock){
            const week=isoWeek(day),weekday=(new Date(day+"T00:00:00Z").getUTCDay()+6)%7,month=day.slice(0,7);
            if(direct){clock={ms:0,weekday,monthCounter:counter(months,month),yearCounter:counter(years,y),weekCounter:counter(weeks,week)};days.set(day,clock);}
            else{clock={week,weekday,month};dayCache.set(day,clock);}
        }
        if(reuseDay)previousClock=clock;
        if(direct){clock.ms+=r.ms;clock.monthCounter.ms+=r.ms;clock.yearCounter.ms+=r.ms;clock.weekCounter.ms+=r.ms;}
        else{addCount(days,day,r.ms);addCount(months,clock.month,r.ms);addCount(years,y,r.ms);addCount(weeks,clock.week,r.ms);}
        addCount(countries,r.country||"??",r.ms);
        heat[clock.weekday][Number(local.slice(11,13))]+=r.ms;
    }
    const top=(m,rank)=>bestRows(m.values(),(a,b)=>b[rank]-a[rank]||codeSort(a.name,b.name)||codeSort(a.key,b.key));
    const calendarSeries=m=>direct?[...m].sort(([a],[b])=>a.localeCompare(b)).map(([label,v])=>({label,ms:v.ms})):sortedSeries(m);
    const record=m=>{let best=null;for(const [label,v] of m){const ms=direct?v.ms:v;if(!best||ms>best.ms||(ms===best.ms&&label<best.label))best={label,ms};}return best;};
    const library=knownLibrary??libraryCounts(playlists);
    const common={wrapped:[...wrapped].sort((a,b)=>a.year-b.year),available_years:[...allYears].sort((a,b)=>Number(a)-Number(b)),
        events:count,positive_events:positive,total_ms:total,unique_tracks:tracks.size,unique_artists:artists.size,
        ...library,saved_albums:savedAlbums.length,
        history_start:start,history_end:end,until,since,days:calendarSeries(days),
        months:calendarSeries(months),years:calendarSeries(years),countries:sortedSeries(countries),records:{day:record(days),week:record(weeks),month:record(months),year:record(years)},
        skip_rate:known?skips/known:null,heat,tz};
    const ranked=rank=>({...common,artists:top(artists,rank),tracks:top(tracks,rank),albums:top(albums,rank)});
    return both?{ms:ranked("ms"),plays:ranked("plays")}:ranked(metric);
}
