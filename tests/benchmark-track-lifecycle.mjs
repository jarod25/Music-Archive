import assert from "node:assert/strict";
import {activityDays,trackLifecycle} from "../app/static/track-lifecycle.js";
const count=Number(process.argv[2]||5000000);
if(!Number.isSafeInteger(count)||count<1||count>50000000)throw Error("Choose 1 to 50 million synthetic events");
const uri="spotify:track:target",other="spotify:track:other",start=Date.UTC(2019,0,1);
const dates=Array.from({length:2500},(_,i)=>new Date(start+i*86400000+3600000).toISOString());
function* events(){for(let i=0;i<count;i++)yield {uri:i%1000===0?uri:other,ts:dates[i%dates.length],ms:1000};}
function* selected(){for(let i=0;i<count;i+=1000)yield {uri,ts:dates[i%dates.length],ms:1000};}
const p={entity:uri,addition_dates:[dates[1000],dates[2000]]};
let t=performance.now();const context=activityDays(events()),contextMs=performance.now()-t;
t=performance.now();const cold=trackLifecycle(events(),p,context),fullScanMs=performance.now()-t;
t=performance.now();const indexed=trackLifecycle(selected(),p,context),indexedMs=performance.now()-t;
assert.deepEqual(indexed,cold);
assert.equal(indexed.plays,Math.floor((count-1)/1000)+1);
assert.equal(indexed.ms,indexed.plays*1000);
console.log("Track lifecycle streaming benchmark "+JSON.stringify({events:count,selected_plays:indexed.plays,observed_days:context.length,context_ms:Math.round(contextMs),full_scan_ms:Math.round(fullScanMs),indexed_input_ms:Math.round(indexedMs),rss_mib:Math.round(process.memoryUsage().rss/1048576),result_bytes:Buffer.byteLength(JSON.stringify(indexed))}));
