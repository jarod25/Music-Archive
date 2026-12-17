import {parseCsv} from "./local-core.js";
// Owner annotations are explicit evidence, never instructions to merge tracks.
export const NOTE_BYTES=16*1024*1024,MAX_MANUAL_NOTES=2000,MAX_CLASSIFICATIONS=60000;
const FORMAT="music-archive-research-notes";
export const emptyNotes=()=>({format:FORMAT,version:1,eras:[],reviews:[],classifications:[]});
const fail=()=>{throw Error("Invalid research annotations.");};
const text=(s,max)=>typeof s==="string"&&s.length>0&&Array.from(s).length<=max&&!/[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(s);
const month=s=>typeof s==="string"&&/^\d{4}-(?:0[1-9]|1[0-2])$/.test(s)&&s.slice(0,4)!=="0000";
const zone=s=>text(s,100)&&/^[A-Za-z0-9_+/-]+$/.test(s);
export const eraKey=r=>JSON.stringify([r.tz,r.start,r.end]);
export const pairKey=(a,b)=>JSON.stringify(a<b?[a,b]:[b,a]);
export const dimensions=["genre","subgenre","language"];
export const classificationKey=r=>JSON.stringify([r.identity,r.dimension]);
export const reviewStatuses=["same-recording","different-recording","related-version","uncertain"];
export function validateNotes(value){
    if(!value||value.format!==FORMAT||value.version!==1||!Array.isArray(value.eras)||!Array.isArray(value.reviews)||value.eras.length+value.reviews.length>MAX_MANUAL_NOTES)fail();
    const classifications=value.classifications===undefined?[]:value.classifications;
    if(!Array.isArray(classifications)||classifications.length>MAX_CLASSIFICATIONS)fail();
    const out=emptyNotes(),eras=new Set(),pairs=new Set(),tagKeys=new Set();
    for(const r of value.eras){
        if(!r||!zone(r.tz)||!month(r.start)||!month(r.end)||r.start>r.end||!text(r.label,120)||!r.label.trim())fail();
        const k=eraKey(r);if(eras.has(k))fail();eras.add(k);out.eras.push({tz:r.tz,start:r.start,end:r.end,label:r.label});
    }
    for(const r of value.reviews){
        if(!r||!text(r.a,2048)||!text(r.b,2048)||r.a===r.b||!reviewStatuses.includes(r.status))fail();
        const k=pairKey(r.a,r.b);if(pairs.has(k))fail();pairs.add(k);
        const [a,b]=JSON.parse(k);out.reviews.push({a,b,status:r.status});
    }
    for(const r of classifications){
        if(!r||!text(r.identity,2048)||!dimensions.includes(r.dimension)||!text(r.label,120)||!r.label.trim()||!text(r.source,500)||!r.source.trim())fail();
        const k=classificationKey(r);if(tagKeys.has(k))fail();tagKeys.add(k);out.classifications.push({identity:r.identity,dimension:r.dimension,label:r.label,source:r.source});
    }
    const aliases=value.artist_aliases===undefined?[]:value.artist_aliases;
    if(!Array.isArray(aliases)||aliases.length>MAX_MANUAL_NOTES)fail();
    const aliasKeys=new Set();
    for(const r of aliases){
        if(!r||typeof r.id!=="string"||!/^spotify:artist:[A-Za-z0-9]{22}$/.test(r.id)||!text(r.name,500)||!r.name.trim())fail();
        const k=JSON.stringify([r.id,r.name]);if(aliasKeys.has(k))fail();aliasKeys.add(k);
        (out.artist_aliases??=[]).push({id:r.id,name:r.name});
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

export function replaceClassification(notes,record){
    const next={...notes,classifications:(notes.classifications||[]).filter(r=>classificationKey(r)!==classificationKey(record))};
    if(record.label)next.classifications.push(record);return validateNotes(next);
}


// CSV is an explicit owner-supplied mapping, never a genre inference.
export const CLASSIFICATION_CSV_HEADER="identity,dimension,label,source";
export function mergeClassificationCsv(notes,input){
    try{
        const {header,rows}=parseCsv(input,{strict:true,maxRows:MAX_CLASSIFICATIONS});
        const expected=CLASSIFICATION_CSV_HEADER.split(",");
        if(header.length!==expected.length||expected.some(k=>!header.includes(k))||!rows.length)fail();
        const imported=validateNotes({...emptyNotes(),classifications:rows.map(r=>({
            identity:r.identity,dimension:r.dimension,label:r.label.trim(),source:r.source.trim()
        }))}).classifications;
        const index=new Map(notes.classifications.map(r=>[classificationKey(r),r]));
        let added=0,updated=0,unchanged=0;
        for(const r of imported){
            const key=classificationKey(r),old=index.get(key);
            if(!old)added++;
            else if(old.label===r.label&&old.source===r.source)unchanged++;
            else updated++;
            index.set(key,r);
        }
        const next=validateNotes({...notes,classifications:[...index.values()]});
        return {notes:next,added,updated,unchanged,total:next.classifications.length};
    }catch{throw Error("Invalid classification CSV. Expected unique identity, dimension, label and source records.");}
}
