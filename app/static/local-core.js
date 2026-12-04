import {classifyPlatform} from "./platform.js";
import {playlistLabel} from "./playlist-name.js";
import {safeArtwork} from "./extras.js";
// Pure parsers and aggregations for the browser-local edition.
const MAX_MS = Number.MAX_SAFE_INTEGER;
const text = v => typeof v === "string" && v ? v : null;
export const number = v => {
    if(typeof v!=="string"&&typeof v!=="number"&&typeof v!=="boolean")return 0;
    if(typeof v==="string"&&v.trim()&&!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim()))return 0;
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(MAX_MS, Math.trunc(n))) : 0;
};
export function timestamp(v) {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
    const day=v.slice(0,10),check=new Date(day+"T00:00:00Z");
    if(day.startsWith("0000")||!Number.isFinite(check.getTime())||check.toISOString().slice(0,10)!==day)return null;
    const candidate = /(?:Z|[+-]\d{2}:\d{2})$/i.test(v) ? v : v + (v.length === 10 ? "T00:00:00Z" : "Z");
    const date = new Date(candidate);
    if(!Number.isFinite(date.getTime()))return null;
    const result=date.toISOString();return /^\d{4}-/.test(result)&&!result.startsWith("0000")?result:null;
}
const addedAt = v => { const t = timestamp(v); return t && !t.startsWith("1970") ? t : null; };
export function parseCsv(input) {
    const rows = [];
    let row = [], field = "", quoted = false, afterQuote = false;
    input = input.replace(/^\uFEFF/, "");
    const pushField = () => { row.push(field); field = ""; afterQuote = false; };
    const pushRow = () => { pushField(); if (row.some(Boolean)) rows.push(row); row = []; };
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
        else if (afterQuote) throw Error("Unexpected character after closing CSV quote");
        else field += c;
    }
    if (quoted) throw Error("Unclosed CSV quote");
    if (row.length || field || afterQuote) pushRow();
    const header = rows.shift() || [];
    return { header, rows: rows.map(r => Object.fromEntries(header.map((k,i)=>[k,r[i] ?? ""]))) };
}
const get = (r, ...keys) => keys.map(k=>r[k]).find(Boolean) || null;
const aliases = {
    uri:["Track URI","URI du titre"], title:["Track Name","Nom du titre"], artist:["Artist Name(s)","Nom(s) de l'artiste"],
    album:["Album Name","Nom de l'album"], duration:["Track Duration (ms)","Duration (ms)","Durée du titre (ms)"],
    added:["Added At","Ajouté le"], release:["Album Release Date","Date de sortie de l'album"],
    artwork:["Album Image URL","URL de l’image de l’album","URL de l'image de l'album"], isrc:["ISRC"], album_uri:["Album URI","URI de l'album"], artist_uris:["Artist URI(s)","URI(s) de l'artiste"]
};
export function parsePlaylist(name, input) {
    const {header,rows} = parseCsv(input);
    if (!aliases.title.some(k=>header.includes(k))) throw Error("Unrecognized Exportify CSV");
    const tracks = [];
    for (const r of rows) {
        const f = k => get(r,...aliases[k]);
        if (!f("uri") && !f("title")) continue;
        tracks.push({position:tracks.length,uri:f("uri"),title:f("title")||"Unknown track",artist:f("artist"),album:f("album"),duration:number(f("duration")),added:addedAt(f("added")),release_date:f("release"),isrc:f("isrc"),album_uri:f("album_uri"),artist_uris:f("artist_uris"),artwork:safeArtwork(f("artwork"))});
    }
    return {name:Array.from(name).slice(0,250).join(""),tracks};
}
export function parseAlbums(input) {
    const {header,rows}=parseCsv(input), uri=["Album URI","URI de l’album","URI de l'album"];
    if (!uri.some(k=>header.includes(k))) throw Error("Unrecognized album CSV");
    const albums=new Map();
    for(const r of rows){
        const id=get(r,...uri);
        if(id) albums.set(id,{uri:id,name:get(r,"Album Name","Nom de l'album"),artist:get(r,"Album Artist Name(s)","Nom(s) de l'artiste de l'album"),added:addedAt(get(r,"Added At","Ajouté le"))});
    }
    return [...albums.values()];
}
function historyArray(input){
    const data=JSON.parse(input);
    if(!Array.isArray(data)|| (data.length && !data.some(r=>r && typeof r==="object" && "ts" in r && "ms_played" in r))) throw Error("Expected an Extended Streaming History JSON array");
    return data;
}
// Intern repeated metadata, never timestamps, fingerprints or raw device identifiers.
// Bound the pool so unusually diverse archives do not create an unbounded second index.
export function metadataPool(){
    const strings=new Map();
    const intern=v=>{
        if(typeof v!=="string")return v;
        const old=strings.get(v);if(old!==undefined)return old;
        if(strings.size<200000&&v.length<=2048)strings.set(v,v);
        return v;
    };
    return {intern,clear:()=>strings.clear()};
}
function historyEvent(r,intern=v=>v){
    if(!r||typeof r!=="object")return null;
    const ts=timestamp(r.ts),title=text(r.master_metadata_track_name);
    if(!ts||!title)return null;
    const uri=text(r.spotify_track_uri),artist=text(r.master_metadata_album_artist_name),album=text(r.master_metadata_album_album_name),ms=number(r.ms_played);
    const skipped=typeof r.skipped==="boolean"?r.skipped:null,shuffle=typeof r.shuffle==="boolean"?r.shuffle:null,country=text(r.conn_country);
    // Keep the existing identity format for compatibility with earlier backups.
    const identity=JSON.stringify([ts,uri,title,artist,album,ms,skipped,shuffle,country,text(r.platform),text(r.reason_start),text(r.reason_end)]);
    return {identity,ts,uri:intern(uri),title:intern(title),artist:intern(artist),album:intern(album),ms,skipped,shuffle,country:intern(country),platform:classifyPlatform(r.platform)};
}
export function parseHistory(input){
    const data=historyArray(input),events=[];let excluded=0;
    for(const r of data){const e=historyEvent(r);if(e)events.push(e);else excluded++;}
    return {events,excluded};
}
const hex=Array.from({length:256},(_,i)=>i.toString(16).padStart(2,"0"));
async function hashBatch(batch,enc){
    return Promise.all(batch.map(async ({identity,...e})=>{
        const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(identity)));
        const id=typeof bytes.toHex==="function"?bytes.toHex():Array.from(bytes,b=>hex[b]).join("");
        return {...e,id};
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
// Normalize/hash bounded batches without materializing the entire raw record array.
// Stage only new IDs until this member has finished, preserving file-level atomicity.
export async function collectHistory(input,existing,report=()=>{},intern=metadataPool().intern){
    const {total,slices}=historyBatches(input),staged=new Map(),enriched=new Map(),enc=new TextEncoder();
    let excluded=0,duplicates=0,done=0,recognized=false;
    report({stage:"history",done:0,total});
    for(const [start,end] of slices){
        const data=JSON.parse("["+input.slice(start,end)+"]"),batch=[];
        for(const r of data){
            if(r&&typeof r==="object"&&"ts" in r&&"ms_played" in r)recognized=true;
            const e=historyEvent(r,intern);
            if(e)batch.push(e);else excluded++;
        }
        done+=data.length;
        for(const e of await hashBatch(batch,enc)){
            if(existing.has(e.id)||staged.has(e.id)){
                duplicates++;
                if(existing.has(e.id)&&!existing.get(e.id).platform&&e.platform)enriched.set(e.id,e.platform);
            }else staged.set(e.id,e);
        }
        if(done===total||done%8192===0)report({stage:"history",done,total});
    }
    if(done!==total||total&&!recognized)throw Error("Expected an Extended Streaming History JSON array");
    return {staged,enriched,excluded,duplicates};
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
export function playlistDetail(p,q="",limit=100,offset=0){
    const search=q.toLowerCase(),rows=p.tracks.filter(t=>!search||(t.title+" "+(t.artist||"")).toLowerCase().includes(search));
    const growth=new Map();
    for(const t of p.tracks) if(t.added)addCount(growth,t.added.slice(0,7),1);
    return {playlist:{id:p.id,name:p.name,display_name:p.display_name||null},tracks:rows.slice(offset,offset+limit),total:rows.length,
        growth:[...growth].sort(([a],[b])=>codeSort(a,b)).map(([month,count])=>({month,count}))};
}
export function stats(events,playlists=[],wrapped=[],savedAlbums=[],params={}){
    const {year="all",tz="UTC",metric="ms",until="",since=""}=params;
    if(year!=="all"&&(!/^\d{1,4}$/.test(year)||Number(year)<1))throw Error("Invalid year");
    if(!["ms","plays"].includes(metric))throw Error("Invalid metric");
    if(until&&(!/^\d{4}-\d{2}-\d{2}$/.test(until)||!timestamp(until)))throw Error("Invalid cutoff");
    if(since&&(!/^\d{4}-\d{2}-\d{2}$/.test(since)||!timestamp(since))||since&&until&&since>until)throw Error("Invalid start date");
    const formatter=new Intl.DateTimeFormat("en-GB",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hourCycle:"h23"});
    const artists=new Map(),tracks=new Map(),albums=new Map(),days=new Map(),months=new Map(),years=new Map(),weeks=new Map(),countries=new Map(),allYears=new Set();
    const heat=Array.from({length:7},()=>Array(24).fill(0));
    let total=0,count=0,positive=0,skips=0,known=0,start=null,end=null;
    const dayCache=new Map();
    function add(map,key,name,ms,artist=null){
        const v=map.get(key)||{key,name,artist,ms:0,plays:0};
        if(codeSort(name,v.name)<0||(name===v.name&&codeSort(artist||"",v.artist||"")<0)){v.name=name;v.artist=artist;}
        v.ms+=ms;v.plays++;map.set(key,v);
    }
    for(const r of events){
        if(!start||r.ts<start)start=r.ts;if(!end||r.ts>end)end=r.ts;
        let day,hour;
        if(tz==="UTC"){day=r.ts.slice(0,10);hour=Number(r.ts.slice(11,13));}
        else{
            let y,m,d,h;for(const {type,value} of formatter.formatToParts(new Date(r.ts))){if(type==="year")y=value;else if(type==="month")m=value;else if(type==="day")d=value;else if(type==="hour")h=value;}
            day=y.padStart(4,"0")+"-"+m+"-"+d;hour=Number(h);
        }
        const y=String(Number(day.slice(0,4)));
        allYears.add(y);
        if((year!=="all"&&Number(year)!==Number(y))||(until&&day>until)||(since&&day<since))continue;
        count++;total+=r.ms;
        if(r.skipped!==null&&r.skipped!==undefined){known++;if(r.skipped)skips++;}
        if(r.ms<=0)continue;
        positive++;
        const artist=r.artist||"Unknown artist",album=r.album||"Unknown album";
        add(artists,artist,artist,r.ms);add(tracks,r.uri||JSON.stringify([artist,r.title]),r.title,r.ms,artist);add(albums,JSON.stringify([artist,album]),album,r.ms,artist);
        if(!dayCache.has(day))dayCache.set(day,{week:isoWeek(day),weekday:(new Date(day+"T00:00:00Z").getUTCDay()+6)%7});
        const clock=dayCache.get(day);
        addCount(days,day,r.ms);addCount(months,day.slice(0,7),r.ms);addCount(years,y,r.ms);addCount(weeks,clock.week,r.ms);addCount(countries,r.country||"??",r.ms);
        heat[clock.weekday][hour]+=r.ms;
    }
    const top=m=>[...m.values()].sort((a,b)=>b[metric]-a[metric]||codeSort(a.name,b.name)||codeSort(a.key,b.key)).slice(0,100);
    const record=m=>{let best=null;for(const [label,ms] of m)if(!best||ms>best.ms||(ms===best.ms&&label<best.label))best={label,ms};return best;};
    const uris=new Set();let entries=0;
    for(const p of playlists)for(const t of p.tracks){entries++;if(t.uri)uris.add(t.uri);}
    return {wrapped:[...wrapped].sort((a,b)=>a.year-b.year),available_years:[...allYears].sort((a,b)=>Number(a)-Number(b)),
        events:count,positive_events:positive,total_ms:total,unique_tracks:tracks.size,unique_artists:artists.size,
        playlists:playlists.filter(p=>p.name.toLowerCase()!=="liked").length,library_tracks:[...uris].filter(x=>x.startsWith("spotify:track:")).length,
        local_tracks:[...uris].filter(x=>x.startsWith("spotify:local:")).length,library_entries:entries,saved_albums:savedAlbums.length,
        history_start:start,history_end:end,until,since,artists:top(artists),tracks:top(tracks),albums:top(albums),days:sortedSeries(days),
        months:sortedSeries(months),years:sortedSeries(years),countries:sortedSeries(countries),records:{day:record(days),week:record(weeks),month:record(months),year:record(years)},
        skip_rate:known?skips/known:null,heat,tz};
}
