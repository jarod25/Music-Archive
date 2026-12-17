import {artistKey} from "./identity-resolution.js";
// Observed listening cohorts. Censor follow-up at the last positive archive record.
import {localClock} from "./clock.js";
import {orderedYearSweep} from "./ordered-year.js";
import {chronological,consumeResearch} from "./research.js";
import {researchPage} from "./research-paging.js";
const DAY=86400000,HORIZONS=[7,30,90,365];
const music=t=>!t.uri||t.uri.startsWith("spotify:track:")||t.uri.startsWith("spotify:local:");
const identity=t=>t.uri||JSON.stringify([t.artist||null,t.title]);
const cmp=(a,b)=>a<b?-1:a>b?1:0;
function horizonRows(){return HORIZONS.map(days=>({days,eligible:0,returned:0}));}
export function listeningLifecycle(events,params={},normalized=false){
    return consumeResearch(lifecycleReducer(params,normalized,normalized),chronological(events));
}
export function* lifecycleReducer(params={},normalized=false,streamYears=false){
    const dayOf=localClock(params.tz||"UTC",false,normalized),mode=params.mode||"tracks";
    if(!["tracks","artists"].includes(mode))throw Error("Invalid research selection.");
    const identities=new Map(),years=new Map();let first=null,last=null,events=0,ms=0,unknown=0;
    const annual=[];
    const finalizeYear=y=>annual.push({year:y.year,events:y.events,ms:y.ms,active:y.active.size,new_identities:y.new_identities,returning_identities:y.active.size-y.new_identities,first_year_ms:y.first_ms,previous_year_ms:y.return_ms,first_year_share:y.ms?y.first_ms/y.ms:null});
    const sweep=streamYears?orderedYearSweep(years,finalizeYear):null;
    for(let e=yield;e!==null;e=yield)if(e.ms>0&&music(e)){
        const at=Date.parse(e.ts),year=dayOf(e.ts).slice(0,4);
        if(first===null)first=at;last=at;
        events++;ms+=e.ms;
        const id=mode==="artists"?artistKey(e):identity(e);
        if(!id){unknown++;continue;}
        let r=identities.get(id),fresh=!r;
        if(!r){r={first:at,second:null,year};identities.set(id,r);}
        else if(r.second===null&&at>r.first)r.second=at;
        if(sweep)sweep(e.ts);
        let y=years.get(year);
        if(!y){y={year,events:0,ms:0,first_ms:0,return_ms:0,active:new Set(),new_identities:0};years.set(year,y);}
        y.events++;y.ms+=e.ms;y.active.add(id);
        // New-to-year identities include all plays in their first observed local calendar year.
        if(r.year===year){y.first_ms+=e.ms;if(fresh)y.new_identities++;}
        else y.return_ms+=e.ms;
    }
    const cohorts=new Map(),all=horizonRows();let repeat=0,one=0,secondSum=0;
    const buckets=[{label:"same-day",count:0},{label:"1-7",count:0},{label:"8-30",count:0},{label:"31-90",count:0},{label:"91-365",count:0},{label:"over-365",count:0}];
    for(const r of identities.values()){
        let c=cohorts.get(r.year);if(!c){c={year:r.year,identities:0,repeated:0,horizons:horizonRows()};cohorts.set(r.year,c);}
        c.identities++;
        const delay=r.second===null?null:r.second-r.first;
        if(delay===null)one++;
        else{repeat++;c.repeated++;secondSum+=delay;const d=delay/DAY;const idx=d<1?0:d<=7?1:d<=30?2:d<=90?3:d<=365?4:5;buckets[idx].count++;}
        for(let i=0;i<HORIZONS.length;i++)if(last-r.first>=HORIZONS[i]*DAY){
            all[i].eligible++;c.horizons[i].eligible++;
            if(delay!==null&&delay<=HORIZONS[i]*DAY){all[i].returned++;c.horizons[i].returned++;}
        }
    }
    const decorate=(h,n)=>h.map(x=>({...x,censored:n-x.eligible,rate:x.eligible?x.returned/x.eligible:null}));
    for(const y of years.values())finalizeYear(y);
    annual.sort((a,b)=>cmp(a.year,b.year));
    const cohortRows=[...cohorts.values()].sort((a,b)=>cmp(a.year,b.year)).map(c=>({...c,horizons:decorate(c.horizons,c.identities)}));
    const rows=params.type==="cohorts"?cohortRows:annual;
    const date=t=>t===null?null:new Date(t).toISOString().slice(0,10);
    return {mode,events,ms,unknown,identities:identities.size,observed_return:repeat,no_observed_return:one,mean_second_delay_ms:repeat?secondSum/repeat:null,first:date(first),last:date(last),horizons:decorate(all,identities.size),delay_buckets:buckets,...researchPage(rows,params)};
}
