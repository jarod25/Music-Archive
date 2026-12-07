// Actual CSV imports, not just direct analytics fixtures.
import assert from "node:assert/strict";
import {memoryApi,clearMemory} from "../app/static/memory-api.js";
const size=10000,collections=24,step=100;
const csv=(offset,n=size)=>["Track URI,Track Name,Artist Name(s),Album Name,Track Duration (ms),Added At",...Array.from({length:n},(_,i)=>{
    const id=i+offset;return "spotify:track:collection"+id+",Synthetic song "+id+",Artist "+id%500+",Album "+id%1000+",180000,2024-01-01T00:00:00Z";
})].join("\n");
async function timed(path,check){const t=performance.now(),r=await memoryApi(path);check(r);return Math.round(performance.now()-t);}
const t=performance.now();
for(let i=0;i<collections;i++){
    const r=await memoryApi("import?filename=Collection"+i+".csv",{method:"POST",body:new Blob([csv(i*step)])});assert.equal(r.entries,size);
}
const importMs=Math.round(performance.now()-t);
const genealogy=await timed("analysis?kind=genealogy&id=1",r=>{assert.equal(r.unique,size);assert.equal(r.relations.length,collections-1);assert.equal(r.rows[0].collections,collections);});
const candidates=await timed("analysis?kind=track-candidates&id=1",r=>assert.equal(r.identities,size));
const diversity=await timed("analysis?kind=musical-chaos&mode=playlist&id=1",r=>{assert.equal(r.entries,size);assert.equal(r.transitions,size-1);});
const profiles=await timed("analysis?kind=playlist-diversity",r=>{assert.equal(r.collections,collections);assert.equal(r.entries,collections*size);assert.equal(r.duplicates,0);});
await memoryApi("import?filename=Collection0.csv",{method:"POST",body:new Blob([csv(1)])});
const retention=await timed("playlists/1/snapshots?mode=retained",r=>{assert.equal(r.versions,2);assert.equal(r.retained,size-1);assert.equal(r.removed,1);});
console.log("Collection benchmark "+JSON.stringify({collections,initial_entries:collections*size,import_ms:importMs,genealogy_ms:genealogy,candidates_ms:candidates,diversity_ms:diversity,profiles_ms:profiles,retention_ms:retention,peak_rss_mib:Math.round(process.resourceUsage().maxRSS/1024)}));
clearMemory();


import {deflateRawSync} from "node:zlib";
import {crc32,extractEntryBytes} from "../app/static/local-zip.js";
const zipRaw=new TextEncoder().encode(csv(0,100000)),zipCompressed=deflateRawSync(zipRaw);
const zipEntry={method:8,length:zipRaw.length,crc:crc32(zipRaw),bytes:zipCompressed};
async function zipTrial(streaming){
    const t=performance.now(),bytes=await extractEntryBytes(zipEntry,streaming),ms=Math.round(performance.now()-t);
    assert.deepEqual(bytes,zipRaw);return ms;
}
const oldZip=[],newZip=[];
for(const modes of [[false,true],[true,false]]){
    for(const mode of modes)(mode?newZip:oldZip).push(await zipTrial(mode));
}
console.log("ZIP streaming benchmark "+JSON.stringify({bytes:zipRaw.length,compressed_bytes:zipCompressed.length,blob_ms:oldZip,stream_ms:newZip}));


import {parsePlaylist} from "../app/static/local-core.js";
const csvSample=csv(0,100000);
function projectionTrial(project){
    const t=performance.now(),p=parsePlaylist("benchmark",csvSample,project);
    return {ms:Math.round(performance.now()-t),p};
}
const objectRows=[],projectedRows=[];
for(const modes of [[false,true],[true,false]]){
    const a=projectionTrial(modes[0]),b=projectionTrial(modes[1]);assert.deepEqual(a.p,b.p);
    (modes[0]?projectedRows:objectRows).push(a.ms);(modes[1]?projectedRows:objectRows).push(b.ms);
}
console.log("CSV projection benchmark "+JSON.stringify({entries:100000,object_ms:objectRows,projected_ms:projectedRows}));


import {playlistDetail,playlistGrowth} from "../app/static/local-core.js";
const detailFixture=parsePlaylist("large",csv(0,100000));
const detailGrowth=playlistGrowth(detailFixture);
function referenceDetail(p,q,limit,offset){
    const rows=q?p.tracks.filter(t=>(t.title+" "+(t.artist||"")).toLowerCase().includes(q.toLowerCase())):p.tracks;
    return {playlist:{id:p.id,name:p.name,display_name:p.display_name||null},tracks:rows.slice(offset,offset+limit),total:rows.length,growth:playlistGrowth(p)};
}
function detailTrial(reuse,search){
    const t=performance.now(),results=[];
    for(let offset=0;offset<1000;offset+=50)results.push(reuse?playlistDetail(detailFixture,search,50,offset,detailGrowth):referenceDetail(detailFixture,search,50,offset));
    return {ms:performance.now()-t,results};
}
for(const search of ["","synthetic"]){
    const old=[],current=[];
    for(const modes of [[false,true],[true,false]]){
        const a=detailTrial(modes[0],search),b=detailTrial(modes[1],search);assert.deepEqual(a.results,b.results);
        (modes[0]?current:old).push(a.ms);(modes[1]?current:old).push(b.ms);
    }
    console.log("Playlist page growth reuse benchmark "+JSON.stringify({entries:100000,pages:20,search,legacy_ms:old,reuse_ms:current}));
}


await memoryApi("import?filename=Search.csv",{method:"POST",body:new Blob([csvSample])});
const searchPages=[],searchReference=[],searchTimes=[];
for(let offset=0;offset<1000;offset+=50){
    const t=performance.now();
    const result=await memoryApi("playlists/1?q=synthetic&limit=50&offset="+offset);
    searchTimes.push(performance.now()-t);searchPages.push(result);
    searchReference.push(playlistDetail({...detailFixture,id:1,name:"Search"},"synthetic",50,offset,detailGrowth));
}
assert.deepEqual(searchPages,searchReference);
console.log("Playlist search block benchmark "+JSON.stringify({entries:100000,pages:20,first_block_ms:searchTimes[0],second_block_ms:searchTimes[10],total_ms:searchTimes.reduce((a,b)=>a+b,0),cached_pages_ms:searchTimes.filter((_,i)=>i!==0&&i!==10)}));
clearMemory();


import {playlistSummary} from "../app/static/local-core.js";
const summaryFixture=Array.from({length:4},(_,i)=>({...detailFixture,id:i+1,name:"Collection "+i,tracks:i===3?detailFixture.tracks.slice(1):detailFixture.tracks}));
function oldSummary(playlists){
    const groups=new Map(),sets=new Map(),cmp=(a,b)=>a<b?-1:a>b?1:0;
    for(const p of playlists){
        const keys=[...new Set(p.tracks.map(t=>t.uri||JSON.stringify([t.artist||null,t.title])))].sort(cmp);
        const signature=JSON.stringify(keys);sets.set(p.id,signature);
        if(keys.length){if(!groups.has(signature))groups.set(signature,[]);groups.get(signature).push(p);}
    }
    return playlists.map(p=>({id:p.id,name:p.name,display_name:p.display_name||null,tracks:p.tracks.length,duration:p.tracks.reduce((s,t)=>s+t.duration,0),first_added:p.tracks.reduce((min,t)=>t.added&&(!min||t.added<min)?t.added:min,null),kind:"playlist",same_content:(groups.get(sets.get(p.id))||[]).filter(q=>q.id!==p.id).map(q=>q.name),same_content_labels:(groups.get(sets.get(p.id))||[]).filter(q=>q.id!==p.id).map(q=>q.name)})).sort((a,b)=>b.tracks-a.tracks||cmp(a.name,b.name));
}
const summaryOld=[],summaryNew=[];
const summaryExpected=oldSummary(summaryFixture);
for(const modes of [[oldSummary,playlistSummary],[playlistSummary,oldSummary]])for(const fn of modes){
    const t=performance.now(),result=fn(summaryFixture),ms=performance.now()-t;
    assert.deepEqual(result,summaryExpected);(fn===oldSummary?summaryOld:summaryNew).push(ms);
}
console.log("Collection summary benchmark "+JSON.stringify({collections:4,entries:399999,legacy_ms:summaryOld,current_ms:summaryNew}));
