// Synthetic reducer workload only: no private data, import or network.
import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
import {identityAudit} from "../app/static/spotify-identities.js";

const count=Number(process.argv[2]||5000000),unique=10000;
if(!Number.isSafeInteger(count)||count<1)throw Error("Invalid event count");
const typed=(type,n)=>"spotify:"+type+":"+n.toString(36).padStart(22,"0");
const audit=identityAudit(),rows=Array.from({length:unique},(_,i)=>({
    uri:typed("track",i),artist:"Artist "+i%1000,artist_uris:typed("artist",i%1000),
    album:"Album "+i%2000,album_uri:typed("album",i%2000),ms:1000,
}));
const start=performance.now();
for(const row of rows)audit.add(row);
const indexMs=performance.now()-start;
const scanStart=performance.now();
for(let i=0;i<count;i++)audit.observe(rows[i%unique]);
const result=audit.result(),scanMs=performance.now()-scanStart;
assert.equal(result.events,count);
assert.equal(result.ms,count*1000);
assert.equal(result.artist.matching_credit.events,count);
assert.equal(result.album.matching_credit.events,count);
console.log(JSON.stringify({events:count,indexed_tracks:result.indexed_tracks,index_ms:Math.round(indexMs),
    scan_ms:Math.round(scanMs),peak_rss_mib:Math.round(process.resourceUsage().maxRSS/1024)}));
