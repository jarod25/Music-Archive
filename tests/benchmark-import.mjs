// Actual memory-backed JSON import benchmark, not just an aggregation benchmark.
// The Node process peak RSS includes fixture generation, parsing, hashing, storage and stats.
import assert from "node:assert/strict";
import {memoryApi,clearMemory} from "../app/static/memory-api.js";
const count=Number(process.argv[2]||100000),chunkSize=25000;
if(!Number.isSafeInteger(count)||count<1||count>1000000)throw Error("Choose 1 to 1000000 events");
const start=Date.UTC(2015,0,1);
const baseline=process.memoryUsage().rss,t0=performance.now();
let imported=0,bytes=0,importMs=0,duplicateMs=0;
for(let i=0;i<count;i+=chunkSize){
    const records=Array.from({length:Math.min(chunkSize,count-i)},(_,j)=>{
        const n=i+j;return {ts:new Date(start+n*600000).toISOString(),ms_played:1000,master_metadata_track_name:"Song "+n%3000,master_metadata_album_artist_name:"Artist "+n%500,master_metadata_album_album_name:"Album",spotify_track_uri:"spotify:track:"+n%3000,skipped:false,conn_country:"FR"};
    });
    const blob=new Blob([JSON.stringify(records)]);bytes+=blob.size;
    const before=performance.now(),a=await memoryApi("import?filename=history.json",{method:"POST",body:blob});importMs+=performance.now()-before;
    imported+=a.plays;assert.equal(a.plays,records.length);
    if(i===0){const t=performance.now(),b=await memoryApi("import?filename=history.json",{method:"POST",body:blob});duplicateMs=performance.now()-t;assert.equal(b.plays,0);assert.equal(b.duplicates,records.length);}
}
const before=performance.now(),stats=await memoryApi("stats"),statsMs=performance.now()-before;
assert.equal(imported,count);assert.equal(stats.events,count);assert.equal(stats.total_ms,count*1000);
console.log("Import benchmark "+JSON.stringify({events:count,bytes,import_ms:Math.round(importMs),first_chunk_reimport_ms:Math.round(duplicateMs),stats_ms:Math.round(statsMs),total_ms:Math.round(performance.now()-t0),baseline_rss_mib:Math.round(baseline/1048576),peak_rss_mib:Math.round(process.resourceUsage().maxRSS/1024),retained_rss_mib:Math.round(process.memoryUsage().rss/1048576)}));
clearMemory();
