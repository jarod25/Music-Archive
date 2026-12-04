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
export function compareSnapshots(a,b,params={}){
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
        total:rows.length,offset,page_size:100,rows:rows.slice(offset,offset+100).map(x=>({uri:x.uri,title:x.title,artist:x.artist,position_a:lm.get(x.key)?.position??null,position_b:rm.get(x.key)?.position??null}))};
}
export function snapshotView(versions,params={}){
    const list=versions.map((v,i)=>{
        const prev=versions[i-1],d=prev?compareSnapshots(prev,v):null;
        return {version:v.version,observed_at:v.observed_at,tracks:v.tracks.length,added:d?.added??null,removed:d?.removed??null,reordered:d?.reordered??null};
    });
    if(!list.length)return {versions:list,comparison:null};
    const a=Number(params.a||versions[Math.max(0,versions.length-2)].version),b=Number(params.b||versions.at(-1).version);
    const left=versions.find(v=>v.version===a),right=versions.find(v=>v.version===b);
    if(!left||!right)throw Error("Snapshot not found");
    return {versions:list,comparison:compareSnapshots(left,right,params)};
}
