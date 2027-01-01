// Spotify Account Data: only music-related, explicitly allowlisted fields.
import {timestamp} from "./local-core.js";
const MAX_ITEMS=200000;
const text=v=>typeof v==="string"&&v.length>0&&Array.from(v).length<=2048?v:null;
const uint=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const obj=v=>{if(!v||typeof v!=="object"||Array.isArray(v))throw Error("Invalid Spotify Account Data object");return v;};
const rows=v=>{if(!Array.isArray(v)||v.length>MAX_ITEMS)throw Error("Invalid or oversized Spotify Account Data array");return v;};
const utc=v=>{
    if(typeof v!=="string")return null;
    v=v.replace(/\[UTC\]$/,"");
    if(!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?Z?)?$/.test(v)||/^[^T ]+[T ]24:/.test(v))return null;
    return timestamp(v.replace(" ","T"));
};
const uri=(v,k)=>typeof v==="string"&&new RegExp("^spotify:"+k+":[A-Za-z0-9]{22}$").test(v)?v:null;
export async function accountDigest(v){
    const hash=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(v))));
    return [...hash].map(x=>x.toString(16).padStart(2,"0")).join("");
}
export function accountKind(name){
    if(/^StreamingHistory_music_\d+$/i.test(name))return "music";
    if(/^Playlist\d+$/i.test(name))return "playlists";
    if(/^YourLibrary$/i.test(name))return "library";
    if(/^Wrapped\d{4}$/i.test(name))return "wrapped";
    if(/^YourSoundCapsule$/i.test(name))return "capsule";
    if(/^SearchQueries$/i.test(name))return "search";
    return null;
}
export const accountFolder=path=>path.replace(/\\/g,"/").split("/").slice(0,-1).some(x=>x.toLowerCase()==="spotify account data");
function item(i){
    if(!i||typeof i!=="object")return null;
    let u,title,artist,album;
    if(i.track&&typeof i.track==="object"){
        const t=i.track;u=uri(t.trackUri,"track");title=text(t.trackName);artist=text(t.artistName);album=text(t.albumName);
    }else if(i.episode&&typeof i.episode==="object"){
        const t=i.episode;u=uri(t.episodeUri,"episode");title=text(t.episodeName);artist=text(t.showName);album=null;
    }else if(i.localTrack&&typeof i.localTrack==="object"){
        u=text(i.localTrack.uri);if(!u?.startsWith("spotify:local:"))return null;
        const decode=x=>{try{return text(decodeURIComponent((x||"").replace(/\+/g," ")));}catch{return null;}};
        [artist,album,title]=u.split(":").slice(2,5).map(decode);
    }else return null;
    if(!u||!title)return null;
    const added=utc(i.addedDate);
    return {uri:u,title,artist:artist??null,album:album??null,duration:0,added:added&&!added.startsWith("1970")?added:null,release_date:null,isrc:null,album_uri:null,artist_uris:null,artwork:null};
}
export async function accountEvents(data,inRange=null){
    rows(data);if(data.length&&!data.some(r=>r&&typeof r==="object"&&["endTime","trackName","msPlayed"].every(k=>Object.hasOwn(r,k))))throw Error("Unrecognized Account Data music history");
    const counts=new Map(),events=[];let excluded=0,outsideRange=0;
    // Bounded digest batches (no Promise per entire archive).
    let batch=[];
    const flush=async()=>{for(const r of await Promise.all(batch))events.push(r);batch=[];};
    for(const r of rows(data)){
        const ts=typeof r?.endTime==="string"&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(r.endTime)?utc(r.endTime):null;
        const title=text(r?.trackName),artist=text(r?.artistName),ms=uint(r?.msPlayed);
        if(!ts||!title||!artist||ms===null){excluded++;continue;}
        if(inRange&&!inRange(ts)){outsideRange++;continue;}
        const key=[ts,artist,title,ms],k=JSON.stringify(key),ordinal=counts.get(k)||0;
        counts.set(k,ordinal+1);
        batch.push(accountDigest(["account-minute",...key,ordinal]).then(id=>({id,ts,title,artist,ms,uri:null,album:null,skipped:null,shuffle:null,country:null,platform:null})));
        if(batch.length===512)await flush();
    }
    if(batch.length)await flush();return {events,excluded,...(inRange?{outsideRange}:{})};
}
function operationHistory(v){
    const out=[];
    for(const h of rows(v)){
        const ts=utc(h?.timestamp);if(!ts)continue;
        for(const o of rows(h.operations??[])){
            const kind=o?.kind;if(!["add","remove","update_list_attributes"].includes(kind))continue;
            if(kind==="update_list_attributes")out.push({ts,kind,items:[],attributes:rows(o.changedAttributes??[]).filter(a=>["name","description","collaborative","public"].includes(a))});
            else out.push({ts,kind,items:rows(o.items??[]).map(item).filter(Boolean).map(({uri,title,artist})=>({uri,title,artist})),attributes:[]});
        }
    }
    return out.sort((a,b)=>a.ts.localeCompare(b.ts));
}
const positioned=tracks=>tracks.map((t,position)=>({...t,position}));
export async function accountPlaylists(data){
    const out=[];
    for(const p of rows(obj(data).playlists)){
        const label=text(obj(p).name);if(!label)throw Error("Invalid Spotify playlist name");
        const tracks=positioned(rows(p.items).map(item).filter(Boolean)),history=operationHistory(p.history??[]);
        const identity=await accountDigest(["account-playlist",label,tracks.map(t=>[t.uri,t.added]),history]);
        out.push({name:"spotify-account:"+identity,display_name:Array.from(label).slice(0,250).join(""),tracks,history});
    }
    return out;
}
export function accountLibrary(data){
    const d=obj(data);
    const tracks=positioned(rows(d.tracks).map(r=>{obj(r);return item({track:{trackUri:r.uri,trackName:r.track,artistName:r.artist,albumName:r.album}});}).filter(Boolean));
    const albums=rows(d.albums).map(r=>{obj(r);const u=uri(r.uri,"album");return u?{uri:u,name:text(r.album),artist:text(r.artist),added:null}:null;}).filter(Boolean);
    const artists=rows(d.artists??[]).map(r=>{obj(r);const u=uri(r.uri,"artist"),name=text(r.name);return u&&name?{uri:u,name}:null;}).filter(Boolean);
    return {tracks,albums,artists};
}
export function accountWrapped(data,year){
    if(!Number.isInteger(year)||year<1||year>9999)throw Error("Invalid Wrapped year");
    const d=obj(data),ms=uint(obj(d.yearlyMetrics??{}).totalMsListened);
    if(ms===null||ms>600000*60000)throw Error("Invalid Wrapped total");
    const a=obj(d.topArtists??{}),t=obj(d.topTracks??{}),b=obj(d.topAlbums??{}),g=obj(d.topGenres??{});
    const top_artists=rows(a.topArtistUris??[]).map(x=>uri(x,"artist")).filter(Boolean).slice(0,10);
    const top_tracks=rows(t.topTracks??[]).map(x=>{const u=uri(x?.trackUri,"track");return u?{uri:u,count:uint(x.count),ms:uint(x.msPlayed)}:null;}).filter(Boolean).slice(0,10);
    const top_albums=rows(b.topAlbums??[]).map(x=>uri(x,"album")).filter(Boolean).slice(0,10);
    const top_genres=rows(g.topGenres??[]).filter(text).slice(0,10),percentile=a.topNPercentileFan;
    return {year,ms,minutes:Math.floor((ms+30000)/60000),top_artists,top_tracks,top_albums,top_genres,unique_artists:uint(a.numUniqueArtists),unique_tracks:uint(t.numUniqueTracks),percentile:typeof percentile==="number"&&Number.isFinite(percentile)&&percentile>=0&&percentile<=100?percentile:null};
}
export function accountCapsule(data){
    const out=new Map();
    for(const r of rows(obj(data).stats??[])){
        obj(r);const ts=utc(r.date),streams=uint(r.streamCount),seconds=uint(r.secondsPlayed);
        if(ts&&streams!==null&&seconds!==null){
            const tops=k=>rows(r[k]??[]).filter(x=>text(x?.name)).slice(0,10).map(x=>({name:x.name,streams:uint(x.streamCount),seconds:uint(x.secondsPlayed)}));
            out.set(ts.slice(0,10),{date:ts.slice(0,10),streams,seconds,top_tracks:tops("topTracks"),top_artists:tops("topArtists"),top_genres:tops("topGenres")});
        }
    }
    return [...out.values()].sort((a,b)=>a.date.localeCompare(b.date));
}
export function accountSearch(data){
    const counts=new Map();
    for(const r of rows(data)){const ts=utc(r?.searchTime);if(ts){const month=ts.slice(0,7);counts.set(month,(counts.get(month)||0)+1);}}
    return [...counts].sort(([a],[b])=>a.localeCompare(b)).map(([month,count])=>({month,count}));
}
export function operationsPage(history,offset=0){
    if(!Number.isSafeInteger(offset)||offset<0||offset>2**31-1)throw Error("Invalid playlist operations page");
    const counts={add:0,remove:0,update_list_attributes:0},page=[];let total=0;
    for(let i=history.length-1;i>=0;i--){
        const x=history[i];counts[x.kind]+=x.kind==="update_list_attributes"?1:x.items.length;
        for(const item of x.items.length?x.items:[null]){
            if(total>=offset&&total<offset+100)page.push({ts:x.ts,kind:x.kind,item,attributes:x.attributes});
            total++;
        }
    }
    return {counts,total,offset,rows:page};
}
// Backups preserve provenance and only projected fields; validation is strict
// and excludes arbitrary raw account data even from a hand-edited backup.
export function validateAccountState(value,eventMap,playlistIds){
    const d=obj(value),ids=new Set(),facts=new Map();
    for(const id of rows(d.play_ids)){
        const e=eventMap.get(id);
        if(typeof id!=="string"||!e||ids.has(id)||e.uri!=null||e.album!=null||e.skipped!=null||e.shuffle!=null||e.country!=null||e.platform!=null||!e.ts.endsWith(":00.000Z"))throw Error("Invalid account provenance");
        ids.add(id);
    }
    const nonnegative=v=>{if(uint(v)===null)throw Error("Invalid Account Data fact");return v;};
    const string=v=>{if(!text(v))throw Error("Invalid Account Data fact");return v;};
    for(const f of rows(d.facts)){
        if(!Array.isArray(f)||f.length!==2||typeof f[0]!=="string"||facts.has(f[0]))throw Error("Invalid Account Data fact");
        const [k,v]=f;
        if(k==="artists"){
            facts.set(k,rows(v).map(r=>{obj(r);if(!uri(r.uri,"artist"))throw Error("Invalid artist URI");return {uri:r.uri,name:string(r.name)};}));
        }else if(k==="search"){
            facts.set(k,rows(v).map(r=>{if(!/^\d{4}-\d{2}$/.test(r?.month)||!utc(r.month+"-01"))throw Error("Invalid search month");return {month:r.month,count:nonnegative(r.count)};}));
        }else if(/^capsule:\d{4}-\d{2}-\d{2}$/.test(k)){
            if(v?.date!==k.slice(8)||!utc(v.date))throw Error("Invalid capsule date");
            const tops=k=>rows(v[k]??[]).slice(0,10).map(x=>({name:string(x.name),streams:x.streams==null?null:nonnegative(x.streams),seconds:x.seconds==null?null:nonnegative(x.seconds)}));
            facts.set(k,{date:v.date,streams:nonnegative(v.streams),seconds:nonnegative(v.seconds),top_tracks:tops("top_tracks"),top_artists:tops("top_artists"),top_genres:tops("top_genres")});
        }else if(/^wrapped:\d{4}$/.test(k)){
            if(v?.year!==Number(k.slice(8))||uint(v.ms)===null||v.ms>600000*60000)throw Error("Invalid Wrapped data");
            // Re-validate through the same allowlisted projection.
            facts.set(k,accountWrapped({yearlyMetrics:{totalMsListened:v.ms},topArtists:{topArtistUris:v.top_artists,numUniqueArtists:v.unique_artists,topNPercentileFan:v.percentile},topTracks:{topTracks:rows(v.top_tracks).map(t=>({trackUri:t.uri,count:t.count,msPlayed:t.ms})),numUniqueTracks:v.unique_tracks},topAlbums:{topAlbums:v.top_albums},topGenres:{topGenres:v.top_genres}},v.year));
        }else if(/^playlist:\d+$/.test(k)&&playlistIds.has(Number(k.slice(9)))){
            facts.set(k,rows(v).map(x=>{
                if(!x||utc(x.ts)!==x.ts||!["add","remove","update_list_attributes"].includes(x.kind))throw Error("Invalid playlist operation");
                return {ts:x.ts,kind:x.kind,items:rows(x.items).map(i=>{if(!i||!(uri(i.uri,"track")||uri(i.uri,"episode")||text(i.uri)?.startsWith("spotify:local:")))throw Error("Invalid playlist item");return {uri:i.uri,title:string(i.title),artist:i.artist==null?null:string(i.artist)};}),attributes:rows(x.attributes).filter(a=>["name","description","collaborative","public"].includes(a))};
            }));
        }else throw Error("Invalid Account Data fact");
    }
    return {ids,facts};
}
