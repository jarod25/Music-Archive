// Owner annotations are explicit evidence, never instructions to merge tracks.
export const NOTE_BYTES=1024*1024;
const FORMAT="music-archive-research-notes";
export const emptyNotes=()=>({format:FORMAT,version:1,eras:[],reviews:[]});
const fail=()=>{throw Error("Invalid research annotations.");};
const text=(s,max)=>typeof s==="string"&&s.length>0&&Array.from(s).length<=max&&!/[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(s);
const month=s=>typeof s==="string"&&/^\d{4}-(?:0[1-9]|1[0-2])$/.test(s)&&s.slice(0,4)!=="0000";
const zone=s=>text(s,100)&&/^[A-Za-z0-9_+/-]+$/.test(s);
export const eraKey=r=>JSON.stringify([r.tz,r.start,r.end]);
export const pairKey=(a,b)=>JSON.stringify(a<b?[a,b]:[b,a]);
export const reviewStatuses=["same-recording","different-recording","related-version","uncertain"];
export function validateNotes(value){
    if(!value||value.format!==FORMAT||value.version!==1||!Array.isArray(value.eras)||!Array.isArray(value.reviews)||value.eras.length+value.reviews.length>2000)fail();
    const out=emptyNotes(),eras=new Set(),pairs=new Set();
    for(const r of value.eras){
        if(!r||!zone(r.tz)||!month(r.start)||!month(r.end)||r.start>r.end||!text(r.label,120)||!r.label.trim())fail();
        const k=eraKey(r);if(eras.has(k))fail();eras.add(k);out.eras.push({tz:r.tz,start:r.start,end:r.end,label:r.label});
    }
    for(const r of value.reviews){
        if(!r||!text(r.a,2048)||!text(r.b,2048)||r.a===r.b||!reviewStatuses.includes(r.status))fail();
        const k=pairKey(r.a,r.b);if(pairs.has(k))fail();pairs.add(k);
        const [a,b]=JSON.parse(k);out.reviews.push({a,b,status:r.status});
    }
    if(new TextEncoder().encode(JSON.stringify(out)).length>NOTE_BYTES)fail();
    return out;
}
export function replaceEra(notes,record){
    const next={...notes,eras:notes.eras.filter(r=>eraKey(r)!==eraKey(record))};
    if(record.label)next.eras.push(record);return validateNotes(next);
}
export function replaceReview(notes,record){
    if(record.a===record.b)fail();
    const next={...notes,reviews:notes.reviews.filter(r=>pairKey(r.a,r.b)!==pairKey(record.a,record.b))};
    if(record.status)next.reviews.push(record);return validateNotes(next);
}
