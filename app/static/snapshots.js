// An observation is a sequence of track occurrences, not a reconstruction from Added At.
// Identical adjacent sequences are not new versions. Metadata-only updates do not create versions.
const identity=t=>t.uri?JSON.stringify(["uri",t.uri]):JSON.stringify(["name",t.artist||"",t.title]);
export const compactTracks=tracks=>tracks.map(t=>({uri:t.uri||null,title:t.title,artist:t.artist||null}));
export const sameSequence=(a,b)=>a.length===b.length&&a.every((t,i)=>identity(t)===identity(b[i]));
export function captureSnapshot(versions,tracks,at=new Date().toISOString()){
    const last=versions.at(-1);
    if(last&&sameSequence(last.tracks,tracks))return false;
    versions.push({version:(last?.version||0)+1,observed_at:at,tracks:compactTracks(tracks)});
    return true;
}
function occurrences(tracks){
    const counts=new Map();
    return tracks.map((track,i)=>{
        const id=identity(track),n=(counts.get(id)||0)+1;counts.set(id,n);
        return {key:JSON.stringify([id,n]),position:i+1,...track};
    });
}
// Relative order of shared occurrences avoids treating every shift from insertion as a move.
export function compareSnapshots(a,b,params={},internalPageSize){
    const pageSize=internalPageSize===400?400:100;
    const left=occurrences(a.tracks),right=occurrences(b.tracks);
    const lm=new Map(left.map(x=>[x.key,x])),rm=new Map(right.map(x=>[x.key,x]));
    const sharedA=left.filter(x=>rm.has(x.key)),sharedB=right.filter(x=>lm.has(x.key));
    const relative=new Map(sharedA.map((x,i)=>[x.key,i]));
    const added=right.filter(x=>!lm.has(x.key)),removed=left.filter(x=>!rm.has(x.key));
    const reordered=sharedB.filter((x,i)=>relative.get(x.key)!==i);
    const mode=params.mode||"added",offset=Math.max(0,Math.floor(Number(params.offset)||0)),q=(params.q||"").toLowerCase();
    if(!["added","removed","reordered","shared"].includes(mode))throw Error("Invalid snapshot comparison mode");
    const rows={added,removed,reordered,shared:sharedB}[mode].filter(x=>(x.title+" "+(x.artist||"")).toLowerCase().includes(q));
    return {a:a.version,b:b.version,added:added.length,removed:removed.length,shared:sharedB.length,reordered:reordered.length,
        total:rows.length,offset,page_size:pageSize,rows:rows.slice(offset,offset+pageSize).map(x=>({uri:x.uri,title:x.title,artist:x.artist,position_a:lm.get(x.key)?.position??null,position_b:rm.get(x.key)?.position??null}))};
}
export function snapshotRetention(versions,params={},internalPageSize){
    const pageSize=internalPageSize===200?200:50;
    const seen=new Map();let previous=new Set(),latest=new Set();
    for(const v of versions){
        latest=new Set();for(const t of v.tracks){const id=identity(t);if(latest.has(id))continue;latest.add(id);let r=seen.get(id);if(!r){r={id,title:t.title,artist:t.artist||null,first:v.version,last:v.version,observations:0,returns:0};seen.set(id,r);}else if(!previous.has(id))r.returns++;r.last=v.version;r.observations++;}previous=latest;
    }
    const mode=params.mode||"retained",q=(params.q||"").toLowerCase();let retained=0,removed=0,returned=0;const rows=[];
    for(const r of seen.values()){const present=latest.has(r.id),all=r.observations===versions.length;if(all)retained++;if(!present)removed++;if(r.returns)returned++;if((mode==="retained"&&all||mode==="absent"&&!present||mode==="returned"&&r.returns)&&(!q||(r.title+" "+(r.artist||"")).toLowerCase().includes(q)))rows.push({...r,present});}
    rows.sort((a,b)=>b.observations-a.observations||b.returns-a.returns||(a.id<b.id?-1:a.id>b.id?1:0));const offset=Math.max(0,Math.floor(Number(params.offset)||0));
    return {versions:versions.length,distinct:seen.size,retained,removed,returned,total:rows.length,offset,page_size:pageSize,rows:rows.slice(offset,offset+pageSize)};
}
// Adjacent version summaries need counts only, not projected track rows.
function occurrenceKeys(tracks){
    const counts=new Map();
    return tracks.map(track=>{
        const id=identity(track),n=(counts.get(id)||0)+1;counts.set(id,n);
        return JSON.stringify([id,n]);
    });
}
function changeCounts(left,right){
    const rightSet=new Set(right),relative=new Map();
    let shared=0;
    for(const key of left)if(rightSet.has(key))relative.set(key,shared++);
    let i=0,reordered=0;
    for(const key of right){
        const rank=relative.get(key);
        if(rank!==undefined){if(rank!==i)reordered++;i++;}
    }
    return {added:right.length-shared,removed:left.length-shared,reordered};
}
export function snapshotView(versions,params={},compactSummary=true,internalPageSize){
    if(["retained","absent","returned"].includes(params.mode))return snapshotRetention(versions,params,internalPageSize);
    let previous=null;
    const list=versions.map((v,i)=>{
        let d=null;
        if(compactSummary){
            // Retain just one previous version's keys and derive each once.
            const keys=occurrenceKeys(v.tracks);
            if(previous)d=changeCounts(previous,keys);
            previous=keys;
        }else{
            const prev=versions[i-1];d=prev?compareSnapshots(prev,v):null;
        }
        return {version:v.version,observed_at:v.observed_at,tracks:v.tracks.length,added:d?.added??null,removed:d?.removed??null,reordered:d?.reordered??null};
    });
    previous=null;
    if(!list.length)return {versions:list,comparison:null};
    const a=Number(params.a||versions[Math.max(0,versions.length-2)].version),b=Number(params.b||versions.at(-1).version);
    const left=versions.find(v=>v.version===a),right=versions.find(v=>v.version===b);
    if(!left||!right)throw Error("Snapshot not found");
    return {versions:list,comparison:compareSnapshots(left,right,params,internalPageSize)};
}
