// Actual memory-backed JSON import benchmark, not just an aggregation benchmark.
// The Node process peak RSS includes fixture generation, parsing, hashing, storage and stats.
import assert from "node:assert/strict";
import {memoryApi,clearMemory} from "../app/static/memory-api.js";
import {timestamp,collectHistory,statsForMetrics} from "../app/static/local-core.js";
const count=Number(process.argv[2]||100000),chunkSize=25000,distinct=Number(process.argv[3]||3000);
if(![3000,100000].includes(distinct))throw Error("Choose 3000 or 100000 track identities");
const artistCount=distinct===3000?500:10000;
const stress=process.argv[4]==="dense";
if(!Number.isSafeInteger(count)||count<1||count>(stress?10000000:5000000))throw Error("Choose 1 to 5000000 events, or up to 10000000 with dense mode");
const eventInterval=stress?30000:600000,eventsPerDay=86400000/eventInterval;
const start=Date.UTC(2015,0,1);
function referenceTimestamp(v){
    if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}/.test(v))return null;
    const day=v.slice(0,10),check=new Date(day+"T00:00:00Z");
    if(day.startsWith("0000")||!Number.isFinite(check.getTime())||check.toISOString().slice(0,10)!==day)return null;
    const candidate=/(?:Z|[+-]\d{2}:\d{2})$/i.test(v)?v:v+(v.length===10?"T00:00:00Z":"Z"),date=new Date(candidate);
    if(!Number.isFinite(date.getTime()))return null;
    const result=date.toISOString();return /^\d{4}-/.test(result)&&!result.startsWith("0000")?result:null;
}
// Compare the previous and current parser with the same input on this runner.
const timestamps=Array.from({length:25000},(_,i)=>new Date(start+i*600000).toISOString());
function measure(fn){let n=0,t=performance.now();for(let i=0;i<8;i++)for(const ts of timestamps)n+=fn(ts).length;return {ms:Math.round(performance.now()-t),n};}
measure(timestamp);measure(referenceTimestamp);
const legacy=measure(referenceTimestamp),current=measure(timestamp);assert.equal(legacy.n,current.n);
console.log("Timestamp benchmark "+JSON.stringify({normalizations:timestamps.length*8,previous_ms:legacy.ms,current_ms:current.ms}));

import {rankingComparison} from "../app/static/analytics.js";
{

const rankFixture=Array.from({length:250000},(_,i)=>({
    ts:new Date(start+i*1200000).toISOString(),ms:i%11===0?0:i%200000,
    title:"Track "+i%10000,artist:i%19===0?null:"Artist "+i%1000,
    album:i%17===0?null:"Album "+i%4000,uri:i%13===0?null:"spotify:track:"+i%10000
}));
for(const [profile,dates] of Object.entries({
    narrow:["2015-04-01","2015-04-30","2024-01-01","2024-01-31"],
    wide:["2015-01-01","2024-12-31","2016-01-01","2023-12-31"]
})){
    const [start_a,end_a,start_b,end_b]=dates;
    const p={type:"albums",metric:"ms",start_a,end_a,start_b,end_b,limit:25,tz:"UTC"};
    const timings={legacy:[],scoped:[]},cpu={legacy:[],scoped:[]};
    for(const order of [[false,true],[true,false]]){
        const results=[];
        for(const enabled of order){
            const k=enabled?"scoped":"legacy",t=performance.now(),before=process.cpuUsage();
            results.push(rankingComparison(rankFixture,p,enabled));
            const usage=process.cpuUsage(before);
            timings[k].push(performance.now()-t);cpu[k].push((usage.user+usage.system)/1000);
        }
        assert.deepEqual(results[0],results[1]);
    }
    console.log("Ranking comparison window benchmark "+JSON.stringify({profile,events:rankFixture.length,wall_ms:timings,cpu_ms:cpu}));
}
}
const baseline=process.memoryUsage().rss,t0=performance.now();
let imported=0,bytes=0,importMs=0,duplicateMs=0,changedDuplicateMs=0;
for(let i=0;i<count;i+=chunkSize){
    const records=Array.from({length:Math.min(chunkSize,count-i)},(_,j)=>{
        const n=i+j;return {ts:new Date(start+n*eventInterval).toISOString(),ms_played:1000,master_metadata_track_name:"Song "+n%distinct,master_metadata_album_artist_name:"Artist "+n%artistCount,master_metadata_album_album_name:"Album",spotify_track_uri:"spotify:track:"+n%distinct,skipped:false,conn_country:"FR"};
    });
    const blob=new Blob([JSON.stringify(records)]);bytes+=blob.size;
    const before=performance.now(),a=await memoryApi("import?filename=history.json",{method:"POST",body:blob});importMs+=performance.now()-before;
    imported+=a.plays;assert.equal(a.plays,records.length);
    if(stress&&(imported%1000000===0||imported===count))console.log("Stress import checkpoint "+JSON.stringify({events:imported,elapsed_ms:Math.round(importMs),rss_mib:Math.round(process.memoryUsage().rss/1048576),heap_mib:Math.round(process.memoryUsage().heapUsed/1048576),peak_rss_mib:Math.round(process.resourceUsage().maxRSS/1024)}));
    if(i===0){
        const t=performance.now(),b=await memoryApi("import?filename=history.json",{method:"POST",body:blob});duplicateMs=performance.now()-t;assert.equal(b.plays,0);assert.equal(b.duplicates,records.length);
        const differentBytes=new Blob([blob,"\n"]),u=performance.now(),d=await memoryApi("import?filename=history.json",{method:"POST",body:differentBytes});changedDuplicateMs=performance.now()-u;assert.equal(d.plays,0);assert.equal(d.duplicates,records.length);
    }
}
const before=performance.now(),stats=await memoryApi("stats"),statsMs=performance.now()-before;
assert.equal(imported,count);assert.equal(stats.events,count);assert.equal(stats.total_ms,count*1000);
const importPeak=Math.round(process.resourceUsage().maxRSS/1024),importRetained=Math.round(process.memoryUsage().rss/1048576);
async function timed(path,check){const t=performance.now(),value=await memoryApi(path);check(value);const ms=Math.round(performance.now()-t);if(stress)console.log("Stress analysis checkpoint "+JSON.stringify({path,ms,rss_mib:Math.round(process.memoryUsage().rss/1048576),heap_mib:Math.round(process.memoryUsage().heapUsed/1048576),peak_rss_mib:Math.round(process.resourceUsage().maxRSS/1024)}));return ms;}
// Reimport changed bytes with identical normalized events after computing stats.
const noOpBefore=await memoryApi("stats");
const noOpStart=performance.now();
const noOpResult=await memoryApi("import?filename=empty.json",{method:"POST",body:new Blob(["[ ]"])});
assert.equal(noOpResult.plays,0);
const noOpImportMs=performance.now()-noOpStart;
const noOpStatsMs=await timed("stats",v=>assert.strictEqual(v,noOpBefore));
const tokyoMs=await timed("stats?tz=Asia%2FTokyo",v=>assert.equal(v.total_ms,count*1000));
const metricSwitchMs=await timed("stats?metric=plays&tz=Asia%2FTokyo",v=>assert.equal(v.total_ms,count*1000));
const parisMs=await timed("stats?tz=Europe%2FParis",v=>assert.equal(v.total_ms,count*1000));
const journalMs=await timed("analysis?kind=journal",v=>{assert.equal(v.total,count);assert.equal(v.rows.length,Math.min(count,50));});
const journalPageMs=await timed("analysis?kind=journal&offset=50",v=>assert.equal(v.total,count));
const journalFarPageMs=await timed("analysis?kind=journal&offset="+Math.max(0,count-50),v=>assert.equal(v.total,count));
const firstYearCount=Math.min(count,365*eventsPerDay);
const journalYearMs=await timed("analysis?kind=journal&year=2015",v=>assert.equal(v.total,firstYearCount));
const journalYearPageMs=await timed("analysis?kind=journal&year=2015&offset=50",v=>assert.equal(v.total,firstYearCount));
const journalDayMs=await timed("analysis?kind=journal&since=2015-01-01&until=2015-01-01",v=>assert.equal(v.total,Math.min(count,eventsPerDay)));
const journalSearchMs=await timed("analysis?kind=journal&q=Song",v=>assert.equal(v.total,count));
const journalSearchPageMs=await timed("analysis?kind=journal&q=Song&offset=50",v=>assert.equal(v.total,count));
const tokyoFirstDay=Math.min(count,eventsPerDay*15/24);
const journalTokyoMs=await timed("analysis?kind=journal&tz=Asia%2FTokyo&since=2015-01-01&until=2015-01-01",v=>assert.equal(v.total,tokyoFirstDay));
const journalTokyoPageMs=await timed("analysis?kind=journal&tz=Asia%2FTokyo&since=2015-01-01&until=2015-01-01&offset=50",v=>assert.equal(v.total,tokyoFirstDay));
const insightsMs=await timed("analysis?kind=insights",v=>assert.equal(v.plays,count));
const qualityMs=await timed("analysis?kind=quality",v=>assert.equal(v.history.events,count));
const collectionMs=await timed("analysis?kind=collection-listening&mode=outside",v=>assert.equal(v.history_events,count));
const archaeologyMs=await timed("analysis?kind=archaeology&limit=180",v=>assert.equal(v.identities,Math.min(count,distinct)));
const profileMs=await timed("analysis?kind=musical-profile&mode=eras",v=>assert.ok(v.observed_months>0));
const chaosMs=await timed("analysis?kind=musical-chaos&mode=listening",v=>{assert.equal(v.entries,count);assert.equal(v.transitions,count-1);});
const lifecycleMs=await timed("analysis?kind=lifecycle&mode=tracks",v=>{assert.equal(v.events,count);assert.equal(v.identities,Math.min(count,distinct));});
const concentrationMs=await timed("analysis?kind=concentration&mode=tracks",v=>{assert.equal(v.events,count);assert.equal(v.identities,Math.min(count,distinct));});
console.log("Import benchmark "+JSON.stringify({events:count,distinct_track_fixture:distinct,event_interval_ms:eventInterval,bytes,import_ms:Math.round(importMs),first_chunk_reimport_ms:Math.round(duplicateMs),first_chunk_changed_bytes_reimport_ms:Math.round(changedDuplicateMs),stats_ms:Math.round(statsMs),noop_import_ms:noOpImportMs,noop_stats_ms:noOpStatsMs,tokyo_stats_ms:tokyoMs,tokyo_metric_switch_ms:metricSwitchMs,paris_stats_ms:parisMs,journal_ms:journalMs,journal_page_ms:journalPageMs,journal_far_page_ms:journalFarPageMs,journal_year_ms:journalYearMs,journal_year_page_ms:journalYearPageMs,journal_day_ms:journalDayMs,journal_search_ms:journalSearchMs,journal_search_page_ms:journalSearchPageMs,journal_tokyo_ms:journalTokyoMs,journal_tokyo_page_ms:journalTokyoPageMs,insights_ms:insightsMs,quality_ms:qualityMs,collection_ms:collectionMs,archaeology_ms:archaeologyMs,profile_ms:profileMs,chaos_ms:chaosMs,lifecycle_ms:lifecycleMs,concentration_ms:concentrationMs,total_ms:Math.round(performance.now()-t0),baseline_rss_mib:Math.round(baseline/1048576),peak_rss_mib:importPeak,retained_rss_mib:importRetained,all_queries_peak_rss_mib:Math.round(process.resourceUsage().maxRSS/1024)}));
clearMemory();
// Isolate the 10M full-session stress measurement from the microbenchmarks.
if(stress)process.exit(0);

// Compare the two parser paths on the same input after reporting full-import RSS.
const sample=JSON.stringify(Array.from({length:25000},(_,i)=>({ts:new Date(start+i*600000).toISOString(),ms_played:1000,master_metadata_track_name:"Song "+i%distinct,master_metadata_album_artist_name:"Artist "+i%artistCount,spotify_track_uri:"spotify:track:"+i%distinct})));
async function parserTrial(limit){
    const t=performance.now(),r=await collectHistory(sample,new Map(),undefined,undefined,limit);
    assert.equal(r.staged.size,25000);return {ms:Math.round(performance.now()-t),ids:[...r.staged.keys()]};
}
const boundedTrial=await parserTrial(0),nativeTrial=await parserTrial(undefined);
assert.deepEqual(nativeTrial.ids,boundedTrial.ids);
console.log("History parser benchmark "+JSON.stringify({events:25000,characters:sample.length,bounded_ms:boundedTrial.ms,native_ms:nativeTrial.ms}));

// Same input and parser: isolate the freshly owned row allocation path.
async function allocationTrial(reuseRows){
    const t=performance.now(),r=await collectHistory(sample,new Map(),undefined,undefined,undefined,reuseRows);
    assert.equal(r.staged.size,25000);return {ms:Math.round(performance.now()-t),ids:[...r.staged.keys()]};
}
const copiedRows=await allocationTrial(false),ownedRows=await allocationTrial(true);
assert.deepEqual(ownedRows.ids,copiedRows.ids);
console.log("History row allocation benchmark "+JSON.stringify({events:25000,copied_ms:copiedRows.ms,owned_ms:ownedRows.ms}));

// Same input and owned rows, alternate encoding variants to reduce order bias.
async function encodingTrial(reuseBuffer){
    const t=performance.now(),r=await collectHistory(sample,new Map(),undefined,undefined,undefined,true,reuseBuffer);
    assert.equal(r.staged.size,25000);return {ms:Math.round(performance.now()-t),ids:[...r.staged.keys()]};
}
const freshTimes=[],reusedTimes=[];
for(const modes of [[false,true],[true,false]]){
    const a=await encodingTrial(modes[0]),b=await encodingTrial(modes[1]);
    assert.deepEqual(a.ids,b.ids);
    (modes[0]?reusedTimes:freshTimes).push(a.ms);
    (modes[1]?reusedTimes:freshTimes).push(b.ms);
}
console.log("History UTF-8 buffer benchmark "+JSON.stringify({events:25000,fresh_ms:freshTimes,reused_ms:reusedTimes}));


const statsSample=Array.from({length:200000},(_,i)=>({ts:new Date(start+i*60000).toISOString(),uri:"spotify:track:"+i%distinct,title:"Song "+i%distinct,artist:"Artist "+i%artistCount,album:"Album",ms:1000,skipped:false,country:"FR"}));
function dayTrial(reuseDay){
    const t=performance.now(),value=statsForMetrics(statsSample,[],[],[],{tz:"UTC"},reuseDay);
    return {ms:Math.round(performance.now()-t),value};
}
dayTrial(true);dayTrial(false);
const noReuse=[],dayReuse=[];
for(const modes of [[false,true],[true,false]]){
    const a=dayTrial(modes[0]),b=dayTrial(modes[1]);assert.deepEqual(a.value,b.value);
    (modes[0]?dayReuse:noReuse).push(a.ms);(modes[1]?dayReuse:noReuse).push(b.ms);
}
console.log("Stats day reuse benchmark "+JSON.stringify({events:statsSample.length,previous_ms:noReuse,current_ms:dayReuse}));


// Use a compact store in the diagnostic trials, as in the actual DEV worker.
import {CompactEventStore} from "../app/static/event-store.js";
const profiles=[];
let expectedBatchIds=null;
for(const batchSize of [512,128,256,1024,2048,512]){
    const profile={},t=performance.now();
    const r=await collectHistory(sample,new CompactEventStore(),undefined,undefined,undefined,true,true,{batchSize,profile});
    const ids=[...r.staged.keys()];assert.equal(ids.length,25000);
    if(expectedBatchIds)assert.deepEqual(ids,expectedBatchIds);else expectedBatchIds=ids;
    profiles.push({batch_size:batchSize,total_ms:Math.round(performance.now()-t),...Object.fromEntries(Object.entries(profile).map(([k,v])=>[k,Math.round(v)]))});
}
console.log("History stage profile "+JSON.stringify({events:25000,trials:profiles}));


async function compactStageTrial(compactRows){
    const store=new CompactEventStore(),t=performance.now();
    const r=await collectHistory(sample,store,undefined,undefined,undefined,true,true,{compactRows});
    const parseMs=Math.round(performance.now()-t),u=performance.now();
    if(compactRows)store.commitStaged(r.staged);
    else for(const [id,e] of r.staged)store.setPacked(id,e);
    const commitMs=Math.round(performance.now()-u);
    assert.equal(store.size,25000);
    return {parse_ms:parseMs,commit_ms:commitMs,ids:[...store.values()].map(e=>e.id)};
}
const stagedCopy=await compactStageTrial(false),stagedOwned=await compactStageTrial(true);
assert.deepEqual(stagedCopy.ids,stagedOwned.ids);
console.log("Compact staging benchmark "+JSON.stringify({events:25000,copy_parse_ms:stagedCopy.parse_ms,copy_commit_ms:stagedCopy.commit_ms,owned_parse_ms:stagedOwned.parse_ms,owned_commit_ms:stagedOwned.commit_ms}));


async function digestJoinTrial(joinDigests){
    const profile={},store=new CompactEventStore(),t=performance.now();
    const r=await collectHistory(sample,store,undefined,undefined,undefined,true,true,{compactRows:true,joinDigests,profile});
    const ms=Math.round(performance.now()-t);
    assert.equal(r.staged.size,25000);
    return {ms,hash_ms:Math.round(profile.hash_ms),ids:[...r.staged.keys()]};
}
const perEvent=[],joinedBatch=[];
for(const modes of [[false,true],[true,false]]){
    const a=await digestJoinTrial(modes[0]),b=await digestJoinTrial(modes[1]);
    assert.deepEqual(a.ids,b.ids);
    (modes[0]?joinedBatch:perEvent).push({ms:a.ms,hash_ms:a.hash_ms});
    (modes[1]?joinedBatch:perEvent).push({ms:b.ms,hash_ms:b.hash_ms});
}
console.log("Digest batch join benchmark "+JSON.stringify({events:25000,per_event:perEvent,joined:joinedBatch}));

import {listeningJournal} from "../app/static/analytics.js";
const journalSample=Array.from({length:250000},(_,i)=>({ts:new Date(start+(249999-i)*600000).toISOString(),title:"Song "+i%1000,artist:"Artist",album:"Album",ms:1000,skipped:false,shuffle:null}));
const journalParams={year:"2015",since:"2015-05-01",until:"2015-05-05",offset:50};
function journalTrial(indexed){const t=performance.now(),value=listeningJournal(journalSample,journalParams,true,indexed);return {ms:performance.now()-t,value};}
journalTrial(false);journalTrial(true);
const journalScan=[],journalIndex=[];
for(let i=0;i<3;i++){const x=journalTrial(false),y=journalTrial(true);assert.deepEqual(x.value,y.value);journalScan.push(x.ms);journalIndex.push(y.ms);}
console.log("Journal range benchmark "+JSON.stringify({events:journalSample.length,scan_ms:journalScan,index_ms:journalIndex}));


import {zipLookahead,crc32} from "../app/static/local-zip.js";
import {deflateRawSync} from "node:zlib";
const zipFixture=Array.from({length:4},(_,part)=>{
    const raw=new TextEncoder().encode(JSON.stringify(Array.from({length:5000},(_,i)=>({ts:new Date(start+(part*5000+i)*600000).toISOString(),ms_played:1000,master_metadata_track_name:"Song "+i,platform:"windows"}))));
    return {name:part+".json",method:8,length:raw.length,crc:crc32(raw),bytes:deflateRawSync(raw)};
});
async function zipImportTrial(enabled){
    const store=new CompactEventStore(),reader=zipLookahead(zipFixture,{enabled}),t=performance.now();
    for(let i=0;i<zipFixture.length;i++){
        const raw=new TextDecoder("utf-8",{fatal:true}).decode(await reader.take(i));
        const parsed=await collectHistory(raw,store,undefined,undefined,undefined,true,true,{compactRows:true});
        store.commitStaged(parsed.staged);
    }
    const ms=performance.now()-t;assert.equal(store.size,20000);
    return {ms,ids:[...store.values()].map(r=>r.id)};
}
const serialZip=[],aheadZip=[];
for(const modes of [[false,true],[true,false]]){
    const a=await zipImportTrial(modes[0]),b=await zipImportTrial(modes[1]);assert.deepEqual(a.ids,b.ids);
    (modes[0]?aheadZip:serialZip).push(a.ms);(modes[1]?aheadZip:serialZip).push(b.ms);
}
console.log("ZIP import lookahead benchmark "+JSON.stringify({events:20000,serial_ms:serialZip,ahead_ms:aheadZip}));


const platformSample=JSON.stringify(Array.from({length:25000},(_,i)=>({ts:new Date(start+i*600000).toISOString(),ms_played:1000,master_metadata_track_name:"Song "+i%1000,platform:i<20000?"Windows 11 synthetic device":"android 14"})));
async function platformTrial(cachePlatform){
    const profile={},t=performance.now();
    const r=await collectHistory(platformSample,new CompactEventStore(),undefined,undefined,undefined,true,true,{compactRows:true,cachePlatform,profile});
    assert.equal(r.staged.size,25000);
    return {ms:performance.now()-t,normalize_ms:profile.normalize_ms,ids:[...r.staged.keys()],categories:[...r.staged.values()].map(e=>e.platform)};
}
const rawPlatform=[],cachedPlatform=[];
for(const modes of [[false,true],[true,false]]){
    const x=await platformTrial(modes[0]),y=await platformTrial(modes[1]);assert.deepEqual(x.ids,y.ids);assert.deepEqual(x.categories,y.categories);
    (modes[0]?cachedPlatform:rawPlatform).push({ms:x.ms,normalize_ms:x.normalize_ms});
    (modes[1]?cachedPlatform:rawPlatform).push({ms:y.ms,normalize_ms:y.normalize_ms});
}
console.log("Platform normalization benchmark "+JSON.stringify({events:25000,uncached:rawPlatform,cached:cachedPlatform}));


import {localClock} from "../app/static/clock.js";
const clockSample=Array.from({length:250000},(_,i)=>new Date(start+i*600000).toISOString());
function clockTrial(normalized){
    const clock=localClock("Asia/Tokyo",true,normalized),t=performance.now(),results=clockSample.map(clock);
    return {ms:performance.now()-t,results};
}
clockTrial(false);clockTrial(true);
const checkedClock=[],trustedClock=[];
for(const modes of [[false,true],[true,false]]){
    const a=clockTrial(modes[0]),b=clockTrial(modes[1]);assert.deepEqual(a.results,b.results);
    (modes[0]?trustedClock:checkedClock).push(a.ms);(modes[1]?trustedClock:checkedClock).push(b.ms);
}
console.log("Tokyo normalized clock benchmark "+JSON.stringify({events:clockSample.length,checked_ms:checkedClock,normalized_ms:trustedClock}));


const localJournalParams={tz:"Asia/Tokyo",since:"2015-05-01",until:"2015-05-05",offset:50};
function localJournalTrial(indexed){const t=performance.now(),value=listeningJournal(journalSample,localJournalParams,true,indexed);return {ms:performance.now()-t,value};}
localJournalTrial(false);localJournalTrial(true);
const localScan=[],localIndex=[];
for(let i=0;i<3;i++){const x=localJournalTrial(false),y=localJournalTrial(true);assert.deepEqual(x.value,y.value);localScan.push(x.ms);localIndex.push(y.ms);}
console.log("Local journal range benchmark "+JSON.stringify({events:journalSample.length,scan_ms:localScan,index_ms:localIndex}));


const repeatedSample=JSON.stringify(Array.from({length:25000},(_,i)=>({ts:new Date(start+Math.floor(i/8)*600000).toISOString(),ms_played:1000,master_metadata_track_name:"Song "+Math.floor(i/8)%1000,platform:"windows"})));
async function adjacentTrial(raw,reuseAdjacent){
    const profile={},t=performance.now(),r=await collectHistory(raw,new CompactEventStore(),undefined,undefined,undefined,true,true,{compactRows:true,reuseAdjacent,profile});
    const ms=performance.now()-t;
    return {ms,digest_calls:profile.digest_calls,digest_reuses:profile.digest_reuses,ids:[...r.staged.keys()],duplicates:r.duplicates};
}
for(const [fixture,raw] of [["unique",sample],["repeated",repeatedSample]]){
    const legacy=[],reused=[];
    for(const modes of [[false,true],[true,false]]){
        const a=await adjacentTrial(raw,modes[0]),b=await adjacentTrial(raw,modes[1]);
        assert.deepEqual(a.ids,b.ids);assert.equal(a.duplicates,b.duplicates);
        for(const [mode,value] of [[modes[0],a],[modes[1],b]]){
            const {ids,...summary}=value;(mode?reused:legacy).push(summary);
        }
    }
    console.log("Adjacent digest reuse benchmark "+JSON.stringify({fixture,events:25000,legacy,reused}));
}


import {importBudget} from "../app/static/local-core.js";
const budgetResults=[];
let budgetIds=null;
for(const hints of [{hardwareConcurrency:2,deviceMemory:1},{hardwareConcurrency:4,deviceMemory:2},{hardwareConcurrency:8,deviceMemory:8}]){
    const {batchSize,nativeLimit,zipAhead}=importBudget(hints),profile={},t=performance.now();
    const r=await collectHistory(sample,new CompactEventStore(),undefined,undefined,nativeLimit,true,true,{compactRows:true,batchSize,profile});
    const ids=[...r.staged.keys()];assert.equal(ids.length,25000);
    if(budgetIds)assert.deepEqual(ids,budgetIds);else budgetIds=ids;
    budgetResults.push({hints,batch_size:batchSize,native_limit:nativeLimit,zip_ahead:zipAhead,ms:performance.now()-t,digest_calls:profile.digest_calls});
}
console.log("Adaptive import budget benchmark "+JSON.stringify({events:25000,trials:budgetResults}));


import {libraryCounts} from "../app/static/local-core.js";
const libraryFixture=[{name:"All",tracks:Array.from({length:250000},(_,i)=>({uri:i%17===0?null:i%11===0?"spotify:local:"+i%10000:i%5===0?"other:"+i:"spotify:track:"+i%100000}))}];
function legacyLibrary(playlists){
    const uris=new Set();let entries=0;
    for(const p of playlists)for(const t of p.tracks){entries++;if(t.uri)uris.add(t.uri);}
    return {playlists:playlists.filter(p=>p.name.toLowerCase()!=="liked").length,library_tracks:[...uris].filter(x=>x.startsWith("spotify:track:")).length,local_tracks:[...uris].filter(x=>x.startsWith("spotify:local:")).length,library_entries:entries};
}
const legacyLibraryMs=[],newLibraryMs=[];
const expectedLibrary=legacyLibrary(libraryFixture);
for(const order of [[legacyLibrary,libraryCounts],[libraryCounts,legacyLibrary]])for(const fn of order){
    const t=performance.now(),got=fn(libraryFixture),ms=performance.now()-t;
    assert.deepEqual(got,expectedLibrary);(fn===legacyLibrary?legacyLibraryMs:newLibraryMs).push(ms);
}
console.log("Library counts benchmark "+JSON.stringify({entries:250000,legacy_ms:legacyLibraryMs,new_ms:newLibraryMs}));


const scalarLibrary=libraryCounts(libraryFixture);
function libraryScopeTrial(reuse){
    const t=performance.now(),results=[];
    for(const year of ["all","2020","2021","2022","2023","2024","2025","2026"]){
        results.push(statsForMetrics([],reuse?[]:libraryFixture,[],[],{year},true,true,reuse?scalarLibrary:null));
    }
    return {ms:performance.now()-t,results};
}
const repeatedLibrary=[],cachedLibrary=[];
for(const modes of [[false,true],[true,false]]){
    const a=libraryScopeTrial(modes[0]),b=libraryScopeTrial(modes[1]);assert.deepEqual(a.results,b.results);
    (modes[0]?cachedLibrary:repeatedLibrary).push(a.ms);(modes[1]?cachedLibrary:repeatedLibrary).push(b.ms);
}
console.log("Library scope reuse benchmark "+JSON.stringify({entries:250000,scopes:8,repeated_ms:repeatedLibrary,reused_ms:cachedLibrary}));


const scopedFixture=Array.from({length:250000},(_,i)=>({ts:new Date(start+i*600000).toISOString(),title:"Track "+i%1000,artist:"Artist",album:"Album",uri:"spotify:track:"+i%1000,ms:1000,skipped:false}));
const scopeParams={tz:"Europe/Paris",since:"2015-05-01",until:"2015-05-05"};
const historySummary=statsForMetrics(scopedFixture,[],[],[],{tz:scopeParams.tz},true,true).ms;
function scopeTrial(reuse){const t=performance.now(),result=statsForMetrics(scopedFixture,[],[],[],scopeParams,true,true,null,reuse?historySummary:null);return {ms:performance.now()-t,result};}
const scopeScan=[],scopeReuse=[];
for(const modes of [[false,true],[true,false]]){
    const a=scopeTrial(modes[0]),b=scopeTrial(modes[1]);assert.deepEqual(a.result,b.result);
    (modes[0]?scopeReuse:scopeScan).push(a.ms);(modes[1]?scopeReuse:scopeScan).push(b.ms);
}
console.log("History scope summary benchmark "+JSON.stringify({events:scopedFixture.length,scan_ms:scopeScan,reused_ms:scopeReuse}));


// Compare repeated day selection with per-event selection; same history and scopes.
const dailyParams={tz:"UTC",year:"2015",since:"2015-01-01",until:"2015-06-30"};
function dailyTrial(reuseDay){const t=performance.now(),result=statsForMetrics(scopedFixture,[],[],[],dailyParams,reuseDay,true);return {ms:performance.now()-t,result};}
dailyTrial(false);dailyTrial(true);
const dailyOld=[],dailyNew=[];
for(const modes of [[false,true],[true,false]]){
    const a= dailyTrial(modes[0]),b=dailyTrial(modes[1]);assert.deepEqual(a.result,b.result);
    (modes[0]?dailyNew:dailyOld).push(a.ms);(modes[1]?dailyNew:dailyOld).push(b.ms);
}
console.log("Daily selection reuse benchmark "+JSON.stringify({events:scopedFixture.length,per_event_ms:dailyOld,reused_ms:dailyNew}));


const stopScope={tz:"Europe/Paris",until:"2015-01-05"};
function stopTrial(chronological){
    let visited=0;
    const source={*[Symbol.iterator](){for(const row of scopedFixture){visited++;yield row;}}};
    const t=performance.now(),result=statsForMetrics(source,[],[],[],stopScope,true,true,null,historySummary,chronological);
    return {ms:performance.now()-t,visited,result};
}
const scanTail=[],stopTail=[];
for(const modes of [[false,true],[true,false]]){
    const a=stopTrial(modes[0]),b=stopTrial(modes[1]);assert.deepEqual(a.result,b.result);
    const summary=x=>({ms:x.ms,visited:x.visited});
    (modes[0]?stopTail:scanTail).push(summary(a));(modes[1]?stopTail:scanTail).push(summary(b));
}
console.log("Chronological scope termination benchmark "+JSON.stringify({events:scopedFixture.length,scan:scanTail,early_stop:stopTail}));


import {sortJournalRows} from "../app/static/event-store.js";
for(const tieSize of [1,8,100]){
    const store=new CompactEventStore();
    for(let i=0;i<100000;i++){
        const id=((i*7919)%100003).toString(16).padStart(64,"0");
        store.set(id,{...scopedFixture[i],ts:scopedFixture[Math.floor(i/tieSize)].ts});
    }
    const baseRows=[...store.values()];
    function orderTrial(fast){
        const rows=[...baseRows],t=performance.now();
        sortJournalRows(rows,fast);
        return {ms:performance.now()-t,rows};
    }
    const old=[],fast=[];
    for(const modes of [[false,true],[true,false]]){
        const a=orderTrial(modes[0]),b=orderTrial(modes[1]);assert.deepEqual(a.rows,b.rows);
        (modes[0]?fast:old).push(a.ms);(modes[1]?fast:old).push(b.ms);
    }
    console.log("Journal index order benchmark "+JSON.stringify({events:100000,tie_size:tieSize,sort_ms:old,reverse_runs_ms:fast}));
}


// Compare identical indexed candidates, including dense and selective searches.
for(const q of ["","Song","Song 999","missing"]){
    const params={year:"2015",tz:"Europe/Paris",q,offset:50};
    const old=[],fast=[];
    function trial(enabled){const t=performance.now(),value=listeningJournal(journalSample,params,true,true,enabled);return {ms:performance.now()-t,value};}
    assert.deepEqual(trial(false).value,trial(true).value);
    for(const modes of [[false,true],[true,false]]){
        const a=trial(modes[0]),b=trial(modes[1]);assert.deepEqual(a.value,b.value);
        (modes[0]?fast:old).push(a.ms);(modes[1]?fast:old).push(b.ms);
    }
    console.log("Local journal interior benchmark "+JSON.stringify({events:journalSample.length,q,prior_ms:old,interior_ms:fast}));
}


import {musicalProfile} from "../app/static/musical-profile.js";
// Generate rows on demand so the comparison does not retain a second event fixture.
function* profileFixture(){
    for(let month=0;month<12;month++)for(let i=0;i<10000;i++)yield {ts:new Date(Date.UTC(2024,month,1+i%27,0,i)).toISOString(),title:"Track "+i,artist:"Artist "+i%100,uri:"spotify:track:"+(i%4===0?i:month+"-"+i),ms:1000+i%17};
}
const profileOld=[],profileOwned=[];
function profileTrial(reuse){const t=performance.now(),value=musicalProfile(profileFixture(),{mode:"eras",tz:"UTC"},reuse);return {ms:performance.now()-t,value};}
assert.deepEqual(profileTrial(false).value,profileTrial(true).value);
for(const modes of [[false,true],[true,false]]){
    const a=profileTrial(modes[0]),b=profileTrial(modes[1]);assert.deepEqual(a.value,b.value);
    (modes[0]?profileOwned:profileOld).push(a.ms);(modes[1]?profileOwned:profileOld).push(b.ms);
}
console.log("Profile track ownership benchmark "+JSON.stringify({events:120000,copy_ms:profileOld,owned_ms:profileOwned}));


const calendarLegacy=[],calendarDirect=[];
function calendarTrial(enabled){const t=performance.now(),value=statsForMetrics(scopedFixture,[],[],[],{tz:"UTC"},true,true,null,null,true,enabled);return {ms:performance.now()-t,value};}
assert.deepEqual(calendarTrial(false).value,calendarTrial(true).value);
for(const modes of [[false,true],[true,false]]){
    const a=calendarTrial(modes[0]),b=calendarTrial(modes[1]);assert.deepEqual(a.value,b.value);
    (modes[0]?calendarDirect:calendarLegacy).push(a.ms);(modes[1]?calendarDirect:calendarLegacy).push(b.ms);
}
console.log("Calendar counter reference benchmark "+JSON.stringify({events:scopedFixture.length,legacy_ms:calendarLegacy,direct_ms:calendarDirect}));


const parisStamps=Array.from({length:250000},(_,i)=>new Date(Date.UTC(2024,2,25)+i*30000).toISOString());
function parisClockTrial(normalized){
    const clock=localClock("Europe/Paris",true,normalized),t=performance.now(),value=parisStamps.map(clock);
    return {ms:performance.now()-t,value};
}
const parisLegacy=[],parisReuse=[];
assert.deepEqual(parisClockTrial(false).value,parisClockTrial(true).value);
for(const order of [[false,true],[true,false]]){
    const a=parisClockTrial(order[0]),b=parisClockTrial(order[1]);assert.deepEqual(a.value,b.value);
    (order[0]?parisReuse:parisLegacy).push(a.ms);(order[1]?parisReuse:parisLegacy).push(b.ms);
}
console.log("Paris hourly clock benchmark "+JSON.stringify({events:parisStamps.length,legacy_ms:parisLegacy,reused_ms:parisReuse}));


import {listeningInsights} from "../app/static/analytics.js";
const insightsLegacy=[],insightsReuse=[];
function insightTrial(enabled){const t=performance.now(),value=listeningInsights(chronologicalView(scopedFixture),{tz:"UTC"},enabled);return {ms:performance.now()-t,value};}
assert.deepEqual(insightTrial(false).value,insightTrial(true).value);
for(const modes of [[false,true],[true,false]]){
    const a=insightTrial(modes[0]),b=insightTrial(modes[1]);assert.deepEqual(a.value,b.value);
    (modes[0]?insightsReuse:insightsLegacy).push(a.ms);(modes[1]?insightsReuse:insightsLegacy).push(b.ms);
}
console.log("Insights hot aggregate benchmark "+JSON.stringify({events:scopedFixture.length,legacy_ms:insightsLegacy,reused_ms:insightsReuse}));

import {chronologicalView} from "../app/static/research.js";


import {analysis as researchAnalysis} from "../app/static/analytics.js";
const clockResearchFixture=Array.from({length:250000},(_,i)=>({ts:new Date(Date.UTC(2024,2,25)+i*30000).toISOString(),title:"Track "+i%1000,artist:"Artist "+i%100,album:"Album "+i%100,uri:"spotify:track:"+i%1000,ms:1000,skipped:false,shuffle:null,platform:"windows"}));
for(const kind of ["history","insights","quality","concentration","musical-profile"]){
    const p={kind,tz:"Europe/Paris",...(kind==="musical-profile"?{mode:"eras"}:{})},legacy=[],trusted=[];
    function trial(normalized){const t=performance.now(),value=researchAnalysis([],chronologicalView(clockResearchFixture),p,{},normalized);return {ms:performance.now()-t,value};}
    assert.deepEqual(trial(false).value,trial(true).value);
    for(const order of [[false,true],[true,false]]){
        const a=trial(order[0]),b=trial(order[1]);assert.deepEqual(a.value,b.value);
        (order[0]?trusted:legacy).push(a.ms);(order[1]?trusted:legacy).push(b.ms);
    }
    console.log("Research normalized clock benchmark "+JSON.stringify({kind,events:clockResearchFixture.length,legacy_ms:legacy,trusted_ms:trusted}));
}


import {annualRankingHistory} from "../app/static/analytics.js";
const scopedAnnualFixture=Array.from({length:250000},(_,i)=>({ts:new Date(Date.UTC(2015+Math.floor(i/25000),0,1)+i%25000*600000).toISOString(),uri:"spotify:track:"+i%25000,title:"Track "+i%25000,artist:"Artist "+i%2500,album:"Album "+i%2500,ms:1000}));
const annualOld=[],annualScoped=[],annualParams={type:"tracks",from_year:"2022",to_year:"2023",scope:"all",limit:25};
for(const order of [[false,true],[true,false]]){
    const values=[];
    for(const enabled of order){const t=performance.now();values.push(annualRankingHistory(scopedAnnualFixture,annualParams,enabled));(enabled?annualScoped:annualOld).push(performance.now()-t);}
    assert.deepEqual(values[0],values[1]);
}
console.log("Annual scoped aggregation benchmark "+JSON.stringify({events:scopedAnnualFixture.length,legacy_ms:annualOld,scoped_ms:annualScoped,selected_years:2,fixture_years:10}));


import {stableBestRows} from "../app/static/best-rows.js";
const topFixture=Array.from({length:250000},(_,i)=>({id:i,ms:(i*32749)%100003,name:"Track "+i%1000}));
const orderTop=(a,b)=>b.ms-a.ms||a.name.localeCompare(b.name),legacyTop=[],boundedTop=[];
for(const order of [[false,true],[true,false]]){
    const results=[];
    for(const enabled of order){const t=performance.now();results.push(enabled?stableBestRows(topFixture.values(),orderTop,100):[...topFixture].sort(orderTop).slice(0,100));(enabled?boundedTop:legacyTop).push(performance.now()-t);}
    assert.deepEqual(results[0],results[1]);
}
console.log("Bounded stable ranking benchmark "+JSON.stringify({rows:topFixture.length,limit:100,legacy_ms:legacyTop,bounded_ms:boundedTop}));


const dnaFixture=Array.from({length:120000},(_,i)=>({ts:new Date(Date.UTC(2019+Math.floor(i/20000),0,1)+i%20000*900000).toISOString(),uri:"spotify:track:"+i,title:"Track "+i,artist:"Artist "+i%20000,ms:1000}));
for(const type of ["","persistent","movement"]){
    const legacy=[],demanded=[],p={mode:"dna",type,tz:"UTC"};
    for(const order of [[false,true],[true,false]]){
        const results=[];
        for(const enabled of order){const t=performance.now();results.push(musicalProfile(dnaFixture,p,true,true,enabled));(enabled?demanded:legacy).push(performance.now()-t);}
        assert.deepEqual(results[0],results[1]);
    }
    console.log("DNA demanded lists benchmark "+JSON.stringify({type,events:dnaFixture.length,legacy_ms:legacy,demanded_ms:demanded}));
}


import {rankedResearchPage} from "../app/static/research-paging.js";
const pageOld=[],pageBounded=[];
for(const order of [[false,true],[true,false]]){
    const values=[];
    for(const enabled of order){const t=performance.now();values.push(rankedResearchPage(topFixture.values(),orderTop,{offset:0,_page_size:200},enabled));(enabled?pageBounded:pageOld).push(performance.now()-t);}
    assert.deepEqual(values[0],values[1]);
}
console.log("Bounded research page benchmark "+JSON.stringify({rows:topFixture.length,page_size:200,legacy_ms:pageOld,bounded_ms:pageBounded}));


for(const tz of ["Asia/Tokyo","Europe/Paris"]){
    const params={year:"2015",tz,offset:50},old=[],bulk=[];
    for(const modes of [[false,true],[true,false]]){
        const results=[];
        for(const enabled of modes){const t=performance.now();results.push(listeningJournal(journalSample,params,true,true,true,enabled));(enabled?bulk:old).push(performance.now()-t);}
        assert.deepEqual(results[0],results[1]);
    }
    console.log("Journal bulk interior benchmark "+JSON.stringify({events:journalSample.length,tz,legacy_ms:old,bulk_ms:bulk}));
}


const annualPageFixture=Array.from({length:120000},(_,i)=>({ts:new Date(Date.UTC(2020+Math.floor(i/40000),0,1)+i%40000*600000).toISOString(),uri:"spotify:track:"+i,title:"Track "+i,artist:"Artist "+i%500,album:"Album",ms:i%101+1}));
{
    const p={type:"tracks",scope:"all",sort:"share"},old=[],bounded=[];
    for(const order of [[false,true],[true,false]]){
        const results=[];
        for(const enabled of order){const t=performance.now();results.push(annualRankingHistory(annualPageFixture,p,true,enabled));(enabled?bounded:old).push(performance.now()-t);}
        assert.deepEqual(results[0],results[1]);
    }
    console.log("Annual bounded summary page benchmark "+JSON.stringify({events:annualPageFixture.length,legacy_ms:old,bounded_ms:bounded}));
}


import {archiveSearch} from "../app/static/extras.js";
{
    const rows=Array.from({length:50000},(_,i)=>({uri:"spotify:track:"+i,title:i%7?"Été song "+i:"Song",artist:"Artist "+i%200,album:"Album "+i%100,ms:i%13+1}));
    const legacy=[],bounded=[];
    for(const order of [[false,true],[true,false]]){
        const results=[];
        for(const enabled of order){
            const t=performance.now();
            results.push(archiveSearch([],rows,{q:"song",type:"tracks"},enabled));
            (enabled?bounded:legacy).push(performance.now()-t);
        }
        assert.deepEqual(results[0],results[1]);
    }
    console.log("Broad search bounded scoring benchmark "+JSON.stringify({events:rows.length,legacy_ms:legacy,bounded_ms:bounded}));
}
