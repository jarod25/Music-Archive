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
