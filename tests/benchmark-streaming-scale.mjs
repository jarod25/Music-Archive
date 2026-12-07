// Stress the real iterable reducers without retaining a multi-million-row archive.
// This is not an import, browser heap, backup or SQLite end-to-end benchmark.
import assert from "node:assert/strict";
import {statsForMetrics} from "../app/static/local-core.js";
import {listeningConcentration} from "../app/static/concentration.js";

const count=Number(process.argv[2]||25000000);
if(!Number.isSafeInteger(count)||count<1||count>50000000)throw Error("Choose 1 to 50000000 streamed events");
const distinct=100000,artists=10000,start=Date.UTC(2019,0,1),interval=5000;
const metadata=Array.from({length:distinct},(_,i)=>({uri:"spotify:track:"+i,title:"Song "+i,artist:"Artist "+i%artists,album:"Album "+i%1000}));
let consumed=0;
function* events(){
    for(let i=0;i<count;i++){
        const m=metadata[i%distinct];
        consumed++;
        if(consumed%5000000===0)console.log("Streaming checkpoint "+JSON.stringify({consumed,rss_mib:Math.round(process.memoryUsage().rss/1048576),peak_rss_mib:Math.round(process.resourceUsage().maxRSS/1024)}));
        yield {ts:new Date(start+i*interval).toISOString(),uri:m.uri,title:m.title,artist:m.artist,album:m.album,ms:1000,skipped:false,country:"FR"};
    }
}
function measure(name,fn){
    consumed=0;
    globalThis.gc?.();
    const before=performance.now(),baseline=process.memoryUsage().rss;
    const result=fn(events());
    assert.equal(consumed,count);
    console.log("Streaming scale benchmark "+JSON.stringify({analysis:name,events:count,distinct_track_fixture:Math.min(count,distinct),event_interval_ms:interval,elapsed_ms:Math.round(performance.now()-before),baseline_rss_mib:Math.round(baseline/1048576),rss_mib:Math.round(process.memoryUsage().rss/1048576),process_peak_rss_mib:Math.round(process.resourceUsage().maxRSS/1024)}));
    return result;
}
const totals=measure("stats",rows=>statsForMetrics(rows,[],[],[],{tz:"UTC"},true,true,null,null,true));
for(const v of [totals.ms,totals.plays]){
    assert.equal(v.events,count);assert.equal(v.positive_events,count);assert.equal(v.total_ms,count*1000);
    assert.equal(v.unique_tracks,Math.min(count,distinct));assert.equal(v.unique_artists,Math.min(count,artists));
    assert.equal(v.skip_rate,0);assert.equal(v.history_start,new Date(start).toISOString());
    assert.equal(v.history_end,new Date(start+(count-1)*interval).toISOString());
    assert.equal(v.heat.flat().reduce((a,b)=>a+b,0),count*1000);
    assert.equal(v.tracks[0].plays,Math.ceil(count/distinct));
}
const concentration=measure("concentration",rows=>listeningConcentration(rows,{tz:"UTC",mode:"tracks",metric:"ms"}));
assert.equal(concentration.events,count);assert.equal(concentration.known_events,count);
assert.equal(concentration.weight,count*1000);assert.equal(concentration.known_weight,count*1000);
assert.equal(concentration.identities,Math.min(count,distinct));assert.equal(concentration.coverage,1);
if(count%distinct===0){
    assert.ok(Math.abs(concentration.effective_identities-distinct)<0.01);
    assert.equal(concentration.half_identities,distinct/2);
    assert.equal(concentration.eighty_identities,distinct*.8);
}
console.log("Streaming scale exact assertions passed for "+count+" events");
