// Read-only evidence-based research. No network or mutation of source identities.
import {localClock} from "./clock.js";
import {playlistLabel} from "./playlist-name.js";
import {researchPage,rankedResearchPage} from "./research-paging.js";
import {stableBestRows} from "./best-rows.js";
const cmp=(a,b)=>a<b?-1:a>b?1:0,DAY=86400000;
const key=t=>t.uri||JSON.stringify([t.artist||null,t.title]);
const music=t=>!t.uri||t.uri.startsWith("spotify:track:")||t.uri.startsWith("spotify:local:");
const norm=s=>String(s||"").normalize("NFKC").toLowerCase().replace(/\s+/gu," ").trim();
const isrc=t=>/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test((t.isrc||"").toUpperCase())?t.isrc.toUpperCase():null;
export function releaseDecade(t){
    const s=t.release_date||"";
    if(!/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(s)||Number(s.slice(0,4))<1)return null;
    if(s.length>=7&&(Number(s.slice(5,7))<1||Number(s.slice(5,7))>12))return null;
    if(s.length===10&&(!Number.isFinite(Date.parse(s))||new Date(s+"T00:00:00Z").toISOString().slice(0,10)!==s))return null;
    return Math.floor(Number(s.slice(0,4))/10)*10;
}
const addition=t=>t.added&&!t.added.startsWith("1970")?t.added:null;
const row=t=>({id:key(t),uri:t.uri||null,title:t.title,artist:t.artist||null});
const search=(r,q)=>!q||norm(r.title+" "+(r.artist||"")).includes(q);
const pick=(p,id)=>p.find(x=>String(x.id)===String(id));
function scope(p,s){if(!s.id)return p;const x=pick(p,s.id);if(!x)throw Error("Playlist not found");return [x];}
const page=researchPage;
function catalog(p){
    const map=new Map();
    for(const c of p)for(const t of c.tracks)if(music(t)){
        const id=key(t),a=addition(t);let r=map.get(id);
        if(!r){r={...row(t),added:a,entries:0};map.set(id,r);}
        r.entries++;if(a&&(!r.added||a<r.added))r.added=a;
    }
    return map;
}
// Generator reducers share exactly the same calculation in synchronous DEV and streamed PROD.
// null is an internal end-of-input sentinel, never an archive event.
export function consumeResearch(reducer,events){reducer.next();for(const e of events)reducer.next(e);return reducer.next(null).value;}
export function quality(p,events,s={},normalized=false){return consumeResearch(qualityReducer(p,s,normalized),events);}
export function* qualityReducer(p,s={},normalized=false){
    const c={entries:0,spotify_uri:0,local_uri:0,fallback:0,artist:0,album:0,isrc:0,release:0,addition:0,duration:0};
    for(const a of p)for(const t of a.tracks)if(music(t)){
        c.entries++;c[t.uri?.startsWith("spotify:track:")?"spotify_uri":t.uri?.startsWith("spotify:local:")?"local_uri":"fallback"]++;
        if(t.artist)c.artist++;if(t.album)c.album++;if(isrc(t))c.isrc++;
        if(releaseDecade(t)!==null)c.release++;
        if(addition(t))c.addition++;if(t.duration>0)c.duration++;
    }
    const h={events:0,positive:0,spotify_uri:0,local_uri:0,artist:0,album:0,shuffle:0,platform:0,first:null,last:null};
    const months=new Set(),dayOf=localClock(s.tz||"UTC",false,normalized);
    for(let e=yield;e!==null;e=yield)if(music(e)){
        h.events++;if(e.ms>0)h.positive++;if(e.uri?.startsWith("spotify:track:"))h.spotify_uri++;if(e.uri?.startsWith("spotify:local:"))h.local_uri++;
        if(e.artist)h.artist++;if(e.album)h.album++;if(e.shuffle!=null)h.shuffle++;if(e.platform)h.platform++;
        const d=dayOf(e.ts);months.add(d.slice(0,7));if(!h.first||d<h.first)h.first=d;if(!h.last||d>h.last)h.last=d;
    }
    const observed=[...months].sort(cmp),idx=m=>Number(m.slice(0,4))*12+Number(m.slice(5,7)),gaps=[];let missing=0;
    for(let i=1;i<observed.length;i++){const a=observed[i-1],b=observed[i],n=idx(b)-idx(a)-1;if(n>0){missing+=n;gaps.push({after:a,before:b,months:n});}}
    return {collection:c,history:h,observed_months:observed.length,unobserved_months:missing,gaps:gaps.slice(0,100),gap_count:gaps.length,genres_available:false,languages_available:false};
}
export function collectionListening(p,events,s={},bounded=true,compactOutside=true){return consumeResearch(collectionReducer(p,s,bounded,compactOutside),events);}
export function* collectionReducer(p,s={},bounded=true,compactOutside=true){
    const items=catalog(scope(p,s)),heard=new Map(),addedAt=new Map(),additionDays=new Map();
    let history_events=0,history_ms=0;
    // Earliest dated current membership within the selected scope, not a reconstruction of past removals.
    for(const [id,t] of items)if(t.added){
        const at=Date.parse(t.added);
        if(Number.isFinite(at)){
            addedAt.set(id,at);
            const day=new Date(at).toISOString().slice(0,10);
            additionDays.set(day,(additionDays.get(day)||0)+1);
        }
    }
    const retainOutside=!compactOutside||s.mode==="outside";
    for(let e=yield;e!==null;e=yield)if(e.ms>0&&music(e)){
        history_events++;history_ms+=e.ms;const id=key(e);
        // Matched and unobserved pages need the exact outside distinct count,
        // but never the outside identities' metadata or listening totals.
        if(!retainOutside&&!items.has(id)){if(!heard.has(id))heard.set(id,null);continue;}
        let r=heard.get(id);
        if(!r){r={...row(e),first:e.ts,last:e.ts,ms:0,plays:0,before_added:0};heard.set(id,r);}
        if(e.ts<r.first)r.first=e.ts;if(e.ts>r.last)r.last=e.ts;r.ms+=e.ms;r.plays++;
        const added=addedAt.get(id);
        if(added!==undefined&&Date.parse(e.ts)<added)r.before_added++;
    }
    const mode=s.mode||"unobserved",q=norm(s.q);if(!["unobserved","matched","outside"].includes(mode))throw Error("Invalid research selection.");
    let matched=0,matched_ms=0,delaySum=0,added_before_observed=0,entries=0,postSum=0,plays_before_addition=0;
    const delays=[],postDelays=[];
    const utcDay=at=>new Date(at).toISOString().slice(0,10);
    function* candidates(){
    for(const [id,t] of items){
        entries+=t.entries;const h=heard.get(id),at=addedAt.get(id);let delay=null;
        if(h){
            matched++;matched_ms+=h.ms;
            if(at!==undefined){
                const diff=at-Date.parse(h.first);
                delay=diff/DAY;delays.push(delay);delaySum+=delay;
                if(diff<0)added_before_observed++;
                else{postDelays.push(delay);postSum+=delay;}
                plays_before_addition+=h.before_added;
            }
        }
        if((mode==="matched"&&h||mode==="unobserved"&&!h)&&search(t,q))yield {...t,added:at===undefined?null:utcDay(at),first:h?.first?.slice(0,10)||null,last:h?.last?.slice(0,10)||null,delay_days:delay,plays_before_addition:at===undefined?null:h?.before_added||0,ms:h?.ms||0,plays:h?.plays||0};
    }
    if(mode==="outside")for(const [id,h] of heard)if(!items.has(id)&&search(h,q)){
        const {before_added,...r}=h;
        yield {...r,first:h.first.slice(0,10),last:h.last.slice(0,10),added:null,delay_days:null,plays_before_addition:null,entries:0};
    }
    }
    const resultPage=rankedResearchPage(candidates(),(a,b)=>b.ms-a.ms||cmp(a.title,b.title)||cmp(a.id,b.id),s,bounded);
    const median=values=>{
        if(!values.length)return null;
        values.sort((a,b)=>a-b);
        const mid=Math.floor(values.length/2);
        return values.length%2?values[mid]:(values[mid-1]+values[mid])/2;
    };
    const largest_addition_days=stableBestRows([...additionDays].map(([day,tracks])=>({day,tracks})),(a,b)=>b.tracks-a.tracks||cmp(a.day,b.day),20);
    return {entries,collection_tracks:items.size,history_tracks:heard.size,history_events,history_ms,matched,matched_ms,unobserved:items.size-matched,outside:heard.size-matched,
        dated_matches:delays.length,mean_signed_delay_days:delays.length?delaySum/delays.length:null,median_signed_delay_days:median(delays),added_before_observed,
        nonnegative_dated_matches:postDelays.length,mean_post_listen_delay_days:postDelays.length?postSum/postDelays.length:null,median_post_listen_delay_days:median(postDelays),
        plays_before_addition,dated_collection_tracks:addedAt.size,addition_day_count:additionDays.size,largest_addition_days,...resultPage};
}
export function genealogy(p,s={}){
    const selected=pick(p,s.id);if(!selected)return {selected:null,unique:0,exclusive:0,shared:0,relations:[],relation_count:0,...page([],s)};
    const items=catalog([selected]),members=new Map(),relations=[];
    for(const a of p){
        if(a.id===selected.id)continue;const seen=new Set();let shared=0;
        for(const t of a.tracks)if(music(t)){const id=key(t);if(seen.has(id))continue;seen.add(id);if(items.has(id)){shared++;members.set(id,(members.get(id)||0)+1);}}
        if(shared)relations.push({id:a.id,name:playlistLabel(a),shared,selected_coverage:shared/items.size,other_coverage:shared/seen.size,jaccard:shared/(items.size+seen.size-shared)});
    }
    const topRelations=stableBestRows(relations,(a,b)=>b.shared-a.shared||b.jaccard-a.jaccard||cmp(a.name,b.name)||a.id-b.id,100);
    const mode=s.mode||"shared",q=norm(s.q);if(!["shared","exclusive"].includes(mode))throw Error("Invalid research selection.");
    function* matching(){for(const [id,t] of items){const n=members.get(id)||0;if((mode==="shared"?n>0:n===0)&&search(t,q))yield {...t,collections:n+1};}}
    return {selected:{id:selected.id,name:playlistLabel(selected)},unique:items.size,exclusive:items.size-members.size,shared:members.size,relations:topRelations,relation_count:relations.length,...rankedResearchPage(matching(),(a,b)=>b.collections-a.collections||cmp(a.title,b.title)||cmp(a.id,b.id),s)};
}
const suffix=/\s*(?:\(([^()]*)\)|\[([^\[\]]*)\]|[-–—]\s+([^()\[\]]+))\s*$/u;
const variants=/\b(?:remix|mix|live|acoustic|instrumental|slowed|sped[\s-]*up|remaster(?:ed)?|radio edit|extended version|demo|version)\b/iu;
function baseTitle(t,title){const m=suffix.exec(t);return m&&variants.test(m[1]||m[2]||m[3]||"")?(norm(t.slice(0,m.index))||title):title;}
export function candidates(p,s={}){
    const selected=scope(p,s),identities=new Map(),groups=new Map();let repeated_identities=0;
    // Most groups contain a single identity. Allocate their member map only
    // upon a distinct collision; keep source references until results are needed.
    function add(reason,k,id,t){
        const gkey=JSON.stringify([reason,k]);let g=groups.get(gkey);
        if(!g){groups.set(gkey,{reason,key:gkey,firstId:id,first:t,ids:null});return;}
        if(g.ids){if(!g.ids.has(id))g.ids.set(id,t);}
        else if(g.firstId!==id)g.ids=new Map([[g.firstId,g.first],[id,t]]);
    }
    for(const a of selected)for(const t of a.tracks)if(music(t)){
        const id=key(t),repeated=identities.get(id);
        if(repeated===undefined)identities.set(id,false);
        else if(!repeated){identities.set(id,true);repeated_identities++;}
        const artist=norm(t.artist),title=norm(t.title),code=isrc(t);
        if(code)add("isrc",code,id,t);
        if(artist&&title){add("metadata",JSON.stringify([artist,title]),id,t);add("family",JSON.stringify([artist,baseTitle(t.title,title)]),id,t);}
    }
    const mode=s.mode||"all",q=norm(s.q);if(!["all","isrc","metadata","family","local"].includes(mode))throw Error("Invalid research selection.");
    const rows=[],counts={isrc:0,metadata:0,family:0,local:0};
    for(const g of groups.values()){
        if(!g.ids)continue;const members=[...g.ids.values()];
        if(g.reason==="family"&&new Set(members.map(t=>norm(t.title))).size<2)continue;
        const local=members.some(t=>t.uri?.startsWith("spotify:local:"))&&members.some(t=>t.uri?.startsWith("spotify:track:"));
        counts[g.reason]++;if(local)counts.local++;
        if(mode!=="all"&&mode!==g.reason&&!(mode==="local"&&local)||q&&!members.some(t=>search(t,q)))continue;
        const publicMembers=members.map(t=>({...row(t),isrc:isrc(t)}));
        publicMembers.sort((a,b)=>cmp(a.title,b.title)||cmp(a.id,b.id));rows.push({reason:g.reason,key:g.key,title:publicMembers[0].title,artist:publicMembers[0].artist,identities:publicMembers.length,local_match:local,members:publicMembers.slice(0,20)});
    }
    rows.sort((a,b)=>b.identities-a.identities||cmp(a.title,b.title)||cmp(a.key,b.key));
    return {identities:identities.size,repeated_identities,isrc_groups:counts.isrc,metadata_groups:counts.metadata,family_groups:counts.family,local_groups:counts.local,...page(rows,s)};
}
// Only the internal adapter marks an iterable whose order it has established.
const orderedViews=new WeakSet();
export function chronologicalView(iterable){
    const view={[Symbol.iterator]:()=>iterable[Symbol.iterator]()};
    orderedViews.add(view);return view;
}
export function chronological(events){
    if(orderedViews.has(events))return events;
    if(Array.isArray(events)){let ready=true;for(let i=1;i<events.length;i++)if(events[i].ts<events[i-1].ts){ready=false;break;}if(ready)return events;}
    const rows=[...events];let ready=true;for(let i=1;i<rows.length;i++)if(rows[i].ts<rows[i-1].ts){ready=false;break;}if(!ready)rows.sort((a,b)=>cmp(a.ts,b.ts));return rows;
}
export function archaeology(events,s={},bounded=true){return consumeResearch(archaeologyReducer(s,bounded),chronological(events));}
export function* archaeologyReducer(s={},bounded=true){
    const days=Number(s.limit||180),mode=s.mode||"rediscovered",q=norm(s.q),artistMode=s.type==="artists";
    if(![90,180,365,730].includes(days)||!["rediscovered","inactive"].includes(mode))throw Error("Invalid research selection.");
    const map=new Map();let first=null,last=null;
    for(let e=yield;e!==null;e=yield)if(e.ms>0&&music(e)){
        const at=Date.parse(e.ts);if(first===null)first=at;last=at;
        const id=artistMode?e.artist:key(e);if(!id)continue;
        let r=map.get(id);if(!r){r={id,title:artistMode?e.artist:e.title,artist:artistMode?null:e.artist||null,first:at,last:at,plays:0,ms:0,gap:0,gap_end:null,returns:0};map.set(id,r);}
        const gap=at-r.last;if(gap>=days*DAY){r.returns++;if(gap>r.gap){r.gap=gap;r.gap_end=at;}}
        r.last=at;r.plays++;r.ms+=e.ms;
    }
    const date=ms=>ms===null?null:new Date(ms).toISOString().slice(0,10);let rediscovered=0,inactive=0;
    function* candidates(){
    for(const r of map.values()){
        const absence=Math.floor((last-r.last)/DAY);if(r.returns)rediscovered++;if(absence>=days)inactive++;
        if((mode==="rediscovered"?r.returns>0:absence>=days)&&search(r,q))yield {id:r.id,title:r.title,artist:r.artist,first:date(r.first),last:date(r.last),plays:r.plays,ms:r.ms,returns:r.returns,gap_days:Math.floor(r.gap/DAY),gap_end:date(r.gap_end),inactive_days:absence};
    }
    }
    const resultPage=rankedResearchPage(candidates(),(a,b)=>(mode==="rediscovered"?b.gap_days-a.gap_days:b.inactive_days-a.inactive_days)||cmp(a.title,b.title)||cmp(a.id,b.id),s,bounded);
    return {threshold_days:days,first:date(first),last:date(last),identities:map.size,rediscovered,inactive,...resultPage};
}
export function timeMachine(events,s={}){return consumeResearch(timeMachineReducer(s),events);}
export function* timeMachineReducer(s={},normalized=false){
    const day=s.start_a||"",tz=s.tz||"UTC";
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day+"T00:00:00Z").toISOString().slice(0,10)!==day)throw Error("Choose a valid calendar date.");
    const suffix=day.slice(5),dayOf=localClock(tz,false,normalized),years=new Map();let first=null,last=null;
    for(let e=yield;e!==null;e=yield)if(music(e)){
        const d=dayOf(e.ts);if(!first||d<first)first=d;if(!last||d>last)last=d;
        if(d.slice(5)!==suffix)continue;
        let y=years.get(d);if(!y){y={day:d,events:0,positive:0,ms:0,artists:new Map(),tracks:new Map()};years.set(d,y);}
        y.events++;if(e.ms<=0)continue;y.positive++;y.ms+=e.ms;
        for(const [map,id,title,artist] of [[y.artists,e.artist,e.artist,null],[y.tracks,key(e),e.title,e.artist||null]]){
            if(!id)continue;let r=map.get(id);if(!r){r={id,title,artist,ms:0,plays:0};map.set(id,r);}r.ms+=e.ms;r.plays++;
        }
    }
    const top=m=>[...m.values()].sort((a,b)=>b.ms-a.ms||cmp(a.title,b.title)||cmp(a.id,b.id)).slice(0,5);
    const rows=[...years.values()].sort((a,b)=>cmp(b.day,a.day)).map(y=>({day:y.day,events:y.events,positive:y.positive,ms:y.ms,artists:top(y.artists),tracks:top(y.tracks)}));
    return {month_day:suffix,first,last,observed_years:rows.length,...page(rows,s)};
}
