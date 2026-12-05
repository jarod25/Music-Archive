// Actual large portable backup and atomic restore over an already populated session.
import assert from "node:assert/strict";
import {memoryApi,clearMemory} from "../app/static/memory-api.js";
const count=Number(process.argv[2]||500000),compressed=process.argv[3]==="gzip",fresh=process.argv[4]==="fresh";
if(!Number.isSafeInteger(count)||count<1||count>(compressed?5000000:2000000))throw Error("Choose 1 to 2000000 events, or 5000000 with gzip");
for(let offset=0;offset<count;offset+=25000){
    const rows=Array.from({length:Math.min(count-offset,25000)},(_,i)=>{
        const n=offset+i;return {ts:new Date(Date.UTC(2018,0,1)+n*600000).toISOString(),ms_played:1000,master_metadata_track_name:"Song "+n%10000,master_metadata_album_artist_name:"Artist "+n%1000,spotify_track_uri:"spotify:track:"+n%10000};
    });
    const got=await memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(rows)])});assert.equal(got.plays,rows.length);
}
const before=performance.now(),backup=await memoryApi(compressed?"backup?format=gzip":"backup"),exportMs=performance.now()-before;
if(fresh){clearMemory();globalThis.gc?.();}
const restoreStart=performance.now();await memoryApi("restore",{method:"POST",body:backup});const restoreMs=performance.now()-restoreStart;
const stats=await memoryApi("stats");assert.equal(stats.events,count);assert.equal(stats.total_ms,count*1000);
console.log("Backup benchmark "+JSON.stringify({events:count,format:compressed?"gzip":"json",restore_mode:fresh?"fresh":"replace",bytes:backup.size,export_ms:Math.round(exportMs),restore_ms:Math.round(restoreMs),peak_rss_mib:Math.round(process.resourceUsage().maxRSS/1024)}));
clearMemory();


import {readBackupObject} from "../app/static/backup-reader.js";
const rowSample=Array.from({length:25000},(_,i)=>({id:String(i),ts:"2024-01-01T00:00:00.000Z",title:"日本語 🎵 "+i,artist:"Artist",ms:1000}));
const readerSample=new Blob([JSON.stringify({events:rowSample})]);
async function readerTrial(fastRows){
    let seen=0,total=0;
    const t=performance.now();
    await readBackupObject(readerSample,new Set(["events"]),()=>{},(_,r)=>{seen++;total+=r.ms;},()=>{},Infinity,{fastRows});
    assert.equal(seen,25000);assert.equal(total,25000000);
    return Math.round(performance.now()-t);
}
const asyncRows=[],localRows=[];
for(const modes of [[false,true],[true,false]])for(const fastRows of modes)(fastRows?localRows:asyncRows).push(await readerTrial(fastRows));
console.log("Backup row reader benchmark "+JSON.stringify({events:25000,stream_ms:asyncRows,local_ms:localRows}));


// Same-run comparison of the two packed restore insertion paths.
import {CompactEventStore,packDigest} from "../app/static/event-store.js";
import {createHash} from "node:crypto";
const restoreSample=Array.from({length:50000},(_,i)=>({id:createHash("sha256").update(String(i)).digest("hex"),ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),uri:null,title:"Track",artist:null,album:null,ms:1000,skipped:null,shuffle:null,country:null,platform:null}));
function insertionTrial(direct){
    const store=new CompactEventStore(),t=performance.now();
    for(const r of restoreSample){
        if(direct)store.appendRestored(packDigest(r.id),r.ts,r.uri,r.title,r.artist,r.album,r.ms,r.skipped,r.shuffle,r.country,r.platform);
        else{assert.equal(store.has(r.id),false);store.set(r.id,r);}
    }
    const ms=performance.now()-t;
    assert.equal(store.size,restoreSample.length);
    assert.deepEqual([...store.values()].map(r=>r.id),restoreSample.map(r=>r.id));
    return ms;
}
insertionTrial(false);insertionTrial(true);
const doublePack=[],singlePack=[];
for(const modes of [[false,true],[true,false]])for(const direct of modes)(direct?singlePack:doublePack).push(insertionTrial(direct));
console.log("Restore packed insertion benchmark "+JSON.stringify({events:restoreSample.length,double_pack_ms:doublePack,single_pack_ms:singlePack}));
