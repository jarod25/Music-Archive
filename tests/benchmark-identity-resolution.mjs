// Isolated streaming projection cost; no retained history array or external data.
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
import {buildIdentityWire,identityResolver,artistKey,albumKey} from "../app/static/identity-resolution.js";
const n=Number(process.argv[2]||5000000),size=10000;
const uri=(type,i)=>"spotify:"+type+":"+String(i).padStart(22,"0");
const tracks=Array.from({length:size},(_,i)=>({uri:uri("track",i),artist:"Artist "+i%100,artist_uris:uri("artist",i%100),album:"Album "+i%1000,album_uri:uri("album",i%1000)}));
const start=performance.now(),wire=buildIdentityWire([{tracks}],Array.from({length:100},(_,i)=>({id:uri("artist",i),name:"アーティスト "+i})));
const resolver=identityResolver(wire),build_ms=performance.now()-start;
const events=tracks.map((r,i)=>({ts:"2026-12-17T00:00:00Z",uri:r.uri,title:"Song "+i,artist:"アーティスト "+i%100,album:r.album,ms:100}));
const scan=performance.now(),counts=new Map(),albums=new Map();
for(let i=0;i<n;i++){
    const e=resolver.project(events[i%size]),a=artistKey(e),b=albumKey(e);
    counts.set(a,(counts.get(a)||0)+e.ms);albums.set(b,(albums.get(b)||0)+e.ms);
}
assert.equal(counts.size,100);assert.equal(albums.size,1000);assert.equal([...counts.values()].reduce((a,b)=>a+b,0),n*100);
console.log(JSON.stringify({events:n,tracks:size,build_ms:Math.round(build_ms),scan_ms:Math.round(performance.now()-scan),max_rss_mib:Math.round(process.resourceUsage().maxRSS/1024),artists:counts.size,albums:albums.size}));
