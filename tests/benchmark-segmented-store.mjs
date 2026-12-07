// Prototype benchmark: actual JSON normalization, digest deduplication and
// retained event-store rows. Not the public DEV memory API or browser session.
import assert from "node:assert/strict";
import {CompactEventStore,sortJournalRows} from "../app/static/event-store.js";
import {collectHistory,metadataPool,importBudget,statsForMetrics} from "../app/static/local-core.js";
import {listeningJournal} from "../app/static/analytics.js";
import {listeningConcentration} from "../app/static/concentration.js";
const count=Number(process.argv[2]||1000000),mode=process.argv[3]||"segmented";
const reducersOnly=process.argv[4]==="reducers-only";
if(!["compact","segmented","columnar"].includes(mode)||!Number.isSafeInteger(count)||count<1||count>(mode==="compact"?10000000:50000000)||reducersOnly&&mode!=="columnar")throw Error("Invalid event count, backend or analysis selection");
const store=new CompactEventStore({segmented:mode==="segmented",columnar:mode==="columnar"}),pool=metadataPool(),budget=importBudget(globalThis.navigator);
const chunk=25000,distinct=100000,artists=10000,start=Date.UTC(2019,0,1),interval=10000;
const stamp=i=>new Date(start+i*interval).toISOString();
function rawAt(offset){
    return JSON.stringify(Array.from({length:Math.min(chunk,count-offset)},(_,j)=>{
        const i=offset+j;
        return {ts:stamp(i),ms_played:1000,master_metadata_track_name:"Song "+i%distinct,master_metadata_album_artist_name:"Artist "+i%artists,master_metadata_album_album_name:"Album",spotify_track_uri:"spotify:track:"+i%distinct,conn_country:"JP",skipped:false};
    }));
}
const parse=raw=>collectHistory(raw,store,undefined,pool.intern,budget.nativeLimit,true,true,{compactRows:true,batchSize:budget.batchSize});
const rss=()=>{const m=process.memoryUsage();return {rss_mib:Math.round(m.rss/1048576),heap_mib:Math.round(m.heapUsed/1048576),array_buffers_mib:Math.round(m.arrayBuffers/1048576),external_mib:Math.round(m.external/1048576),peak_rss_mib:Math.round(process.resourceUsage().maxRSS/1024)};};
const rssLimit=mode==="columnar"&&count>25000000?12*1024:Infinity;
function guard(){if(process.memoryUsage().rss>rssLimit*1048576){globalThis.gc?.();if(process.memoryUsage().rss>rssLimit*1048576)throw Error("Retained store exceeded guarded RSS budget: "+JSON.stringify(rss()));}}
let imported=0,parseMs=0,commitMs=0,bytes=0;
const baseline=rss(),started=performance.now();
for(let offset=0;offset<count;offset+=chunk){
    const raw=rawAt(offset);bytes+=Buffer.byteLength(raw);
    const t=performance.now(),got=await parse(raw);parseMs+=performance.now()-t;
    assert.equal(got.staged.size,Math.min(chunk,count-offset));assert.equal(got.duplicates,0);assert.equal(got.excluded,0);
    imported+=got.staged.size;
    const u=performance.now();store.commitStaged(got.staged);commitMs+=performance.now()-u;
    assert.equal(store.size,imported);guard();
    if(imported%1000000===0||imported===count)console.log("Retained store checkpoint "+JSON.stringify({mode,events:imported,elapsed_ms:Math.round(performance.now()-started),...rss()}));
}
assert.equal(store.size,count);assert.equal(store.chronological,true);
globalThis.gc?.();
const retained=rss(),importElapsed=performance.now()-started;
const duplicateStart=performance.now(),dup=await parse(rawAt(0)),duplicateMs=performance.now()-duplicateStart;
assert.equal(dup.staged.size,0);assert.equal(dup.duplicates,Math.min(chunk,count));
function timed(name,fn){
    globalThis.gc?.();guard();
    const t=performance.now(),result=fn(),ms=Math.round(performance.now()-t);guard();
    console.log("Retained store analysis "+JSON.stringify({mode,name,events:count,ms,...rss()}));
    return {result,ms};
}
const st=timed("stats",()=>statsForMetrics(store.values(),[],[],[],{tz:"UTC"},true,true,null,null,store.chronological));
for(const v of [st.result.ms,st.result.plays]){
    assert.equal(v.events,count);assert.equal(v.total_ms,count*1000);assert.equal(v.unique_tracks,Math.min(count,distinct));
    assert.equal(v.unique_artists,Math.min(count,artists));assert.equal(v.history_start,stamp(0));assert.equal(v.history_end,stamp(count-1));
    assert.equal(v.heat.flat().reduce((a,b)=>a+b,0),count*1000);
}
const conc=timed("concentration",()=>listeningConcentration(store.values(),{mode:"tracks",tz:"UTC"}));
assert.equal(conc.result.events,count);assert.equal(conc.result.known_weight,count*1000);assert.equal(conc.result.identities,Math.min(count,distinct));
function journal(){
    const index=sortJournalRows([...store.values()],store.chronological);
    const first=listeningJournal(index,{},true,true),offset=Math.max(0,count-50),last=listeningJournal(index,{offset},true,true);
    assert.equal(first.total,count);assert.equal(last.total,count);assert.equal(first.rows[0].ts,stamp(count-1));assert.equal(last.rows.at(-1).ts,stamp(0));
    return true;
}
// A materialized array of 50M row views is not part of the streaming reducer stress.
const jr=reducersOnly?null:timed("journal",journal);
console.log("Retained store benchmark "+JSON.stringify({mode,events:count,distinct_track_fixture:Math.min(count,distinct),bytes,import_ms:Math.round(importElapsed),parse_ms:Math.round(parseMs),commit_ms:Math.round(commitMs),duplicate_ms:Math.round(duplicateMs),stats_ms:st.ms,concentration_ms:conc.ms,journal_ms:jr?.ms??null,reducers_only:reducersOnly,baseline,retained,peak_rss_mib:rss().peak_rss_mib,total_ms:Math.round(performance.now()-started)}));
store.clear();pool.clear();
