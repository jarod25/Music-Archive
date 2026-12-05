import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {CompactEventStore} from "../app/static/event-store.js";
const mode=process.argv[2]||"compact",count=Number(process.argv[3]||500000);
if(!["compact","legacy"].includes(mode)||!Number.isSafeInteger(count)||count<1||count>1000000||!globalThis.gc)throw Error("Run with --expose-gc, legacy|compact, and 1–1000000 events");
const store=mode==="compact"?new CompactEventStore():new Map();
globalThis.gc();const baseline=process.memoryUsage(),start=performance.now();
for(let i=0;i<count;i++){
    const hash=createHash("sha256").update(String(i));
    const id=mode==="compact"?String.fromCharCode(...hash.digest()):hash.digest("hex");
    const row={id,ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),uri:"spotify:track:a",title:"A",artist:"Artist",album:"Album",ms:1000,skipped:false,shuffle:null,country:"FR",platform:null};
    if(mode==="compact")store.setPacked(id,row);else store.set(id,row);
}
const insertMs=Math.round(performance.now()-start);
globalThis.gc();globalThis.gc();const retained=process.memoryUsage();
const scan=performance.now();let total=0;for(const e of store.values())total+=e.ms;
assert.equal(total,count*1000);assert.equal(store.size,count);
const lookup=performance.now(),id=createHash("sha256").update("0").digest("hex");assert.equal(store.get(id).id,id);
console.log("Event store benchmark "+JSON.stringify({mode,count,insert_ms:insertMs,scan_ms:Math.round(lookup-scan),retained_heap_mib:Math.round((retained.heapUsed-baseline.heapUsed)/1048576),retained_rss_mib:Math.round((retained.rss-baseline.rss)/1048576)}));
