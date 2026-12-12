import {localClock as dateKey} from "./clock.js";
import {stableBestRows} from "./best-rows.js";
// Read-only analytics. No network calls, no persistence, no raw history response.
import {playlistLabel} from "./playlist-name.js";
import {consumeResearch,releaseDecade} from "./research.js";
const norm=v=>String(v??"").normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[_\s]+/g," ").trim();
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const uriKey=t=>t.uri||JSON.stringify([t.artist||"Unknown artist",t.title]);
const music=t=>!t.uri||t.uri.startsWith("spotify:track:")||t.uri.startsWith("spotify:local:");
export function safeArtwork(value){
    return typeof value==="string"&&/^https:\/\/i\.scdn\.co\/image\/[a-zA-Z0-9]+$/u.test(value)?value:null;
}

function valid(s){return /^\d{4}-\d{2}-\d{2}$/.test(s||"")&&Number.isFinite(Date.parse(s))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s;}
function range(params,normalized=false){
    const {start_a:start,end_a:end,tz="UTC"}=params;
    if(!valid(start)||!valid(end)||start>end)throw Error("Choose valid start and end dates.");
    return {start,end,dayOf:dateKey(tz,false,normalized)};
}
export function archiveSearch(playlists,events,params={},optimized=true,earlyFilter=true){return consumeResearch(searchReducer(playlists,params,optimized,earlyFilter),events);}
export function* searchReducer(playlists,params={},optimized=true,earlyFilter=true){
    const query=norm(params.q),kind=params.type||"all",offset=Math.max(0,Math.floor(Number(params.offset)||0)),selected=params.entity||"";
    const pageSize=Number(params._page_size)===100?100:25;
    if(!["all","artists","tracks","albums","playlists"].includes(kind))throw Error("Invalid search category.");
    if(!query&&!selected){for(let e=yield;e!==null;e=yield){}return {rows:[],total:0,offset,page_size:pageSize,detail:null};}
    const catalog=new Map(),parts=query.split(" ").filter(Boolean),matchCache=new Map(),labels=new Map(playlists.map(p=>[p.id,playlistLabel(p)]));
    let selectedType=null;try{selectedType=JSON.parse(selected)[0];}catch{}
    // Detailed date evidence is allocated only for the selected entity, not every search result.
    const datedDetail=selectedType==="tracks"||selectedType==="artists";
    const chronology=datedDetail?{first:null,last:null,first_added:null,additions:new Map(),release_dates:new Set()}:null;
    const iso=value=>{
        const at=Date.parse(value);
        return Number.isFinite(at)?new Date(at).toISOString():null;
    };
    function observeDate(t,source,p){
        if(!chronology||!t)return;
        if(source==="history"){
            const at=iso(t.ts);
            if(at){if(!chronology.first||at<chronology.first)chronology.first=at;if(!chronology.last||at>chronology.last)chronology.last=at;}
        }else if(p){
            const at=t.added&&!t.added.startsWith("1970")?iso(t.added):null;
            const prior=chronology.additions.get(p.id);
            if(at&&(!prior||at<prior))chronology.additions.set(p.id,at);
            if(at&&(!chronology.first_added||at<chronology.first_added))chronology.first_added=at;
            if(selectedType==="tracks"&&releaseDecade(t)!==null)chronology.release_dates.add(t.release_date);
        }
    }
    const includes=type=>kind==="all"||kind===type||selectedType===type;
    const matches=(name,artist="")=>{
        const k=name+"\u0000"+(artist||"");
        if(matchCache.has(k))return matchCache.get(k);
        const normalized=norm(name+" "+(artist||"")),ok=parts.every(p=>normalized.includes(p));
        if(matchCache.size<25000)matchCache.set(k,ok);
        return ok;
    };
    // A request with no selected detail cannot match a canonical JSON key
    // via its empty entity string. Reject nonmatching metadata before building
    // identities, without changing match-cache order or selected-detail rules.
    const fastReject=optimized&&earlyFilter&&!selected;
    function add(type,id,name,artist,source,ms=0,playlist=null,art=null,matched=false,evidence=null){
        if(!name)return;
        if(!includes(type))return;
        if(fastReject&&!matched&&!matches(name,artist))return;
        const key=JSON.stringify([type,id]);
        if(!fastReject&&key!==selected&&(!["all",type].includes(kind)||!matches(name,artist)))return;
        let r=catalog.get(key);
        if(!r){r={key,type,id,name,artist:artist||null,ms:0,plays:0,library:false,history:false,collections:optimized?null:new Map(),artwork:null};catalog.set(key,r);}
        if(source==="history"){r.history=true;r.ms+=ms;r.plays++;}
        else{r.library=true;if(playlist){if(!r.collections)r.collections=new Map();r.collections.set(playlist.id,labels.get(playlist.id));}}
        if(art&&!r.artwork)r.artwork=safeArtwork(art);
        if(chronology&&key===selected)observeDate(evidence,source,playlist);
    }
    function track(t,source,p=null){
        const artist=t.artist||"Unknown artist",album=t.album||"Unknown album";
        if(includes("artists"))add("artists",artist,artist,null,source,t.ms||0,p,null,false,t);
        if(includes("tracks")&&(!fastReject||t.title&&matches(t.title,artist)))add("tracks",uriKey(t),t.title,artist,source,t.ms||0,p,t.artwork,fastReject,t);
        if(includes("albums")&&(!fastReject||matches(album,artist)))add("albums",JSON.stringify([artist,album]),album,artist,source,t.ms||0,p,t.artwork,fastReject);
    }
    for(const p of playlists){
        add("playlists",String(p.id),labels.get(p.id),null,"library",0,p);
        for(const t of p.tracks)if(music(t))track(t,"library",p);
    }
    const includeHistory=kind!=="playlists"||(selectedType&&selectedType!=="playlists");
    for(let e=yield;e!==null;e=yield)if(includeHistory&&e.ms>0&&music(e))track(e,"history");
    const simplify=r=>{const {collections,...rest}=r;return {...rest,collection_count:collections?.size||0};};
    let rows,total;
    if(optimized){
        // Compute the normalized match score once per candidate, not on
        // every comparison. Retain only the requested shallow prefix.
        let count=0;
        function* candidates(){
            for(const r of catalog.values())if(["all",r.type].includes(kind)&&matches(r.name,r.artist)){
                const name=norm(r.name);count++;
                yield {r,score:name===query?0:name.startsWith(query)?1:2};
            }
        }
        const compare=(a,b)=>a.score-b.score||b.r.ms-a.r.ms||cmp(a.r.name,b.r.name)||cmp(a.r.key,b.r.key),end=offset+pageSize;
        const ranked=Number.isSafeInteger(end)&&end<=4096?stableBestRows(candidates(),compare,end):[...candidates()].sort(compare);
        rows=ranked.slice(offset,end).map(x=>x.r);total=count;
    }else{
        const score=r=>norm(r.name)===query?0:norm(r.name).startsWith(query)?1:2;
        const ranked=[...catalog.values()].filter(r=>["all",r.type].includes(kind)&&matches(r.name,r.artist)).sort((a,b)=>score(a)-score(b)||b.ms-a.ms||cmp(a.name,b.name)||cmp(a.key,b.key));
        rows=ranked.slice(offset,offset+pageSize);total=ranked.length;
    }
    const d=catalog.get(selected);
    const detail=d?{...simplify(d),collections:[...(d.collections||[])].map(([id,name])=>chronology?{id,name,added_at:chronology.additions.get(id)||null}:{id,name}).sort((a,b)=>cmp(a.name,b.name)).slice(0,100)}:null;
    if(detail&&chronology){
        const {first,last,first_added,release_dates}=chronology;
        detail.chronology={first,last,first_added,delay_days:d.type==="tracks"&&first&&first_added?(Date.parse(first_added)-Date.parse(first))/86400000:null,
            album_release_dates:[...release_dates].sort(cmp).slice(0,100),album_release_date_count:release_dates.size};
    }
    return {rows:rows.map(simplify),total,offset,page_size:pageSize,detail};
}
export function recap(events,params={}){return consumeResearch(recapReducer(params),events);}
export function* recapReducer(params={},normalized=false){
    const {start,end,dayOf}=range(params,normalized),metric=params.metric||"ms",limit=Number(params.limit||5);
    if(!["ms","plays"].includes(metric)||![5,10].includes(limit))throw Error("Invalid recap settings.");
    const artists=new Map(),tracks=new Map(),albums=new Map(),days=new Map();
    let ms=0,plays=0,first=null,last=null;
    const add=(m,key,name,artist,e)=>{const r=m.get(key)||{name,artist,ms:0,plays:0};r.ms+=e.ms;r.plays++;m.set(key,r);};
    for(let e=yield;e!==null;e=yield){
        const day=dayOf(e.ts);
        if(!first||day<first)first=day;if(!last||day>last)last=day;
        if(day<start||day>end||e.ms<=0)continue;
        ms+=e.ms;plays++;days.set(day,(days.get(day)||0)+e.ms);
        const artist=e.artist||"Unknown artist",album=e.album||"Unknown album";
        add(artists,artist,artist,null,e);add(tracks,uriKey(e),e.title,artist,e);add(albums,JSON.stringify([artist,album]),album,artist,e);
    }
    const top=m=>stableBestRows(m.values(),(a,b)=>b[metric]-a[metric]||cmp(a.name,b.name)||cmp(a.artist||"",b.artist||""),limit);
    let peak;for(const entry of days)if(!peak||entry[1]>peak[1]||entry[1]===peak[1]&&cmp(entry[0],peak[0])<0)peak=entry;
    return {start,end,tz:params.tz||"UTC",metric,limit,ms,plays,distinct_tracks:tracks.size,distinct_artists:artists.size,active_days:days.size,
        artists:top(artists),tracks:top(tracks),albums:top(albums),peak:peak?{day:peak[0],ms:peak[1]}:null,coverage_start:first,coverage_end:last,partial:!first||start<first||end>last};
}
export function listeningDecades(playlists,events,params={}){return consumeResearch(decadesReducer(playlists,params),events);}
export function* decadesReducer(playlists,params={},normalized=false){
    const {start,end,dayOf}=range(params,normalized),metadata=new Map();
    for(const p of playlists)for(const t of p.tracks){
        if(!t.uri?.startsWith("spotify:track:"))continue;
        const y=/^\d{4}(?:-|$)/.test(t.release_date||"")?Number(t.release_date.slice(0,4)):0;
        if(y>0){if(!metadata.has(t.uri))metadata.set(t.uri,new Set());metadata.get(t.uri).add(Math.floor(y/10)*10);}
    }
    const counts=new Map();let total=0,matched=0,unknown=0,ambiguous=0;
    for(let e=yield;e!==null;e=yield){
        if(e.ms<=0)continue;
        const day=dayOf(e.ts);if(day<start||day>end)continue;
        total+=e.ms;
        const set=metadata.get(e.uri);
        if(!set?.size){unknown+=e.ms;continue;}
        if(set.size>1){ambiguous+=e.ms;continue;}
        matched+=e.ms;const decade=[...set][0];const r=counts.get(decade)||{decade,ms:0,plays:0};r.ms+=e.ms;r.plays++;counts.set(decade,r);
    }
    return {total_ms:total,matched_ms:matched,unknown_ms:unknown,ambiguous_ms:ambiguous,decades:[...counts.values()].sort((a,b)=>a.decade-b.decade)};
}
// Spreadsheet formula injection is avoided for every text cell, including user-supplied names.
export function csvText(rows){
    return "\uFEFF"+rows.map(row=>row.map(v=>{
        let s=String(v??"");
        if(typeof v!=="number"&&/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/u.test(s))s="'"+s;
        return '"'+s.replace(/"/g,'""')+'"';
    }).join(",")).join("\r\n")+"\r\n";
}
