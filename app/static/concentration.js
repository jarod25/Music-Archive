import {artistKey} from "./identity-resolution.js";
// Exact observed music identities, no inferred popularity or genre.
import {localClock} from "./clock.js";
import {orderedYearSweep} from "./ordered-year.js";
import {consumeResearch} from "./research.js";
import {researchPage} from "./research-paging.js";
const music=t=>!t.uri||t.uri.startsWith("spotify:track:")||t.uri.startsWith("spotify:local:");
const identity=t=>t.uri||JSON.stringify([t.artist||null,t.title]);
const bucket=()=>({events:0,weight:0,known_events:0,known_weight:0,identities:new Map()});
function add(b,id,w){
    b.events++;b.weight+=w;if(!id)return;
    b.known_events++;b.known_weight+=w;b.identities.set(id,(b.identities.get(id)||0)+w);
}
export function concentrationSummary(b){
    const sorted=[...b.identities.values()].sort((a,b)=>b-a),n=sorted.length,total=b.known_weight;
    const top=[1,5,10,25].map(percent=>({percent,count:Math.ceil(n*percent/100),share:total?0:null}));
    let hhi=0,entropy=0,weightedRank=0,cumulative=0,half=null,eighty=null,top10=0;
    for(let i=0;i<n;i++){
        const p=sorted[i]/total;
        cumulative+=sorted[i];hhi+=p*p;entropy-=p*Math.log(p);weightedRank+=(i+1)*p/n;
        if(half===null&&cumulative>=total*.5)half=i+1;
        if(eighty===null&&cumulative>=total*.8)eighty=i+1;
        if(i<10)top10+=sorted[i];
        for(const row of top)if(i+1===row.count)row.share=cumulative/total;
    }
    const unit=x=>Math.min(1,Math.max(0,x));
    return {events:b.events,weight:b.weight,known_events:b.known_events,known_weight:total,identities:n,coverage:b.weight?total/b.weight:null,top,
        top10_share:n?top10/total:null,effective_identities:n?1/hhi:null,entropy_evenness:n?(n===1?1:unit(entropy/Math.log(n))):null,
        gini:n?unit((n+1)/n-2*weightedRank):null,half_identities:half,eighty_identities:eighty};
}
export function listeningConcentration(events,params={},normalized=false){
    return consumeResearch(concentrationReducer(params,normalized),events);
}
export function* concentrationReducer(params={},normalized=false,streamYears=false){
    const mode=params.mode||"tracks",metric=params.metric||"ms";
    if(!["tracks","artists"].includes(mode)||!["ms","plays"].includes(metric))throw Error("Invalid research selection.");
    const dayOf=localClock(params.tz||"UTC",false,normalized),all=bucket(),years=new Map(),rows=[];
    const finalizeYear=(b,year)=>rows.push({year,...concentrationSummary(b)});
    const sweep=streamYears?orderedYearSweep(years,finalizeYear):null;
    for(let e=yield;e!==null;e=yield)if(e.ms>0&&music(e)){
        const id=mode==="artists"?artistKey(e):identity(e),weight=metric==="plays"?1:e.ms,year=dayOf(e.ts).slice(0,4);
        if(sweep)sweep(e.ts);
        let b=years.get(year);if(!b){b=bucket();years.set(year,b);}
        add(all,id,weight);add(b,id,weight);
    }
    const summary=concentrationSummary(all);
    for(const [year,b] of years)finalizeYear(b,year);
    rows.sort((a,b)=>a.year<b.year?-1:a.year>b.year?1:0);
    return {mode,metric,...summary,...researchPage(rows,params)};
}
