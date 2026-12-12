// Explicit exact-identity classifications only. Missing labels remain unknown.
import {consumeResearch,chronological} from "./research.js";
import {observedOrder} from "./observed-order.js";
import {dimensions} from "./research-notes.js";
import {localClock} from "./clock.js";
import {researchPage} from "./research-paging.js";
const identity=t=>t.uri||JSON.stringify([t.artist||null,t.title]);
const music=t=>!t.uri||t.uri.startsWith("spotify:track:")||t.uri.startsWith("spotify:local:");
const cmp=(a,b)=>a<b?-1:a>b?1:0;
export function classify(playlists,events,params={},notes={}){
    return consumeResearch(classificationReducer(playlists,params,notes),params.mode==="playlist"?[]:chronological(events));
}
export function* classificationReducer(playlists,params={},notes={},normalized=false){
    const mode=params.mode||"listening",dimension=params.type||"genre";
    if(!["playlist","listening"].includes(mode)||!dimensions.includes(dimension))throw Error("Invalid research selection.");
    const assigned=new Map((notes.classifications||[]).filter(r=>r.dimension===dimension).map(r=>[r.identity,r]));
    const labels=new Map(),periods=new Map(),matched=new Set(),dayOf=localClock(params.tz||"UTC",false,normalized);
    let entries=0,weight=0,knownEntries=0,knownWeight=0,pairs=0,knownPairs=0,changes=0;
    let exclusions={ambiguous:0,overlap:0,session_breaks:0};
    function observe(t){
        const w=mode==="playlist"?1:t.ms;entries++;weight+=w;
        const key=identity(t),r=assigned.get(key),day=mode==="listening"?dayOf(t.ts):null,year=day?.slice(0,4)||null;
        let y=null;if(year){y=periods.get(year);if(!y){y={year,weight:0,known:0,labels:new Map()};periods.set(year,y);}y.weight+=w;}
        if(!r)return;
        matched.add(key);knownEntries++;knownWeight+=w;
        let l=labels.get(r.label);if(!l){l={label:r.label,entries:0,weight:0,identities:new Set(),first_observed_day:null,last_observed_day:null};labels.set(r.label,l);}
        l.entries++;l.weight+=w;l.identities.add(key);
        if(day){if(!l.first_observed_day||day<l.first_observed_day)l.first_observed_day=day;if(!l.last_observed_day||day>l.last_observed_day)l.last_observed_day=day;}
        if(y){y.known+=w;y.labels.set(r.label,(y.labels.get(r.label)||0)+w);}
    }
    function pair(a,b){pairs++;const x=assigned.get(identity(a)),y=assigned.get(identity(b));if(x&&y){knownPairs++;if(x.label!==y.label)changes++;}}
    if(mode==="playlist"){
        const p=playlists.find(x=>String(x.id)===String(params.id));let prev=null;
        for(const t of p?.tracks||[]){if(!music(t)){prev=null;continue;}observe(t);if(prev)pair(prev,t);prev=t;}
        yield;
    }else{
        const order=observedOrder(pair);
        for(let e=yield;e!==null;e=yield)if(e.ms>0&&music(e)){observe(e);order.add(e);}
        exclusions=order.finish();
    }
    const rows=[...labels.values()].sort((a,b)=>b.weight-a.weight||cmp(a.label,b.label)).map(r=>({label:r.label,entries:r.entries,weight:r.weight,identities:r.identities.size,share_known:knownWeight?r.weight/knownWeight:null,share_all:weight?r.weight/weight:null,...(mode==="listening"?{first_observed_day:r.first_observed_day,last_observed_day:r.last_observed_day}:{})}));
    const years=[...periods.values()].sort((a,b)=>cmp(a.year,b.year)).map(y=>({year:y.year,weight:y.weight,known:y.known,coverage:y.weight?y.known/y.weight:null,top:[...y.labels].sort((a,b)=>b[1]-a[1]||cmp(a[0],b[0])).slice(0,5).map(([label,w])=>({label,weight:w,share_known:y.known?w/y.known:null}))}));
     return {mode,dimension,entries,weight,known_entries:knownEntries,known_weight:knownWeight,coverage:weight?knownWeight/weight:null,annotated_identities:assigned.size,matched_identities:matched.size,transitions:pairs,known_pairs:knownPairs,changes,change_rate:knownPairs?changes/knownPairs:null,...exclusions,...researchPage(rows,params),years:years.slice(-100),year_count:years.length};
}
