// Private DEV archive representation. A digest is still exactly 256 bits:
// 32 Latin-1 code units instead of 64 hexadecimal characters.
const valid=/^[0-9a-f]{64}$/;
const hex=Array.from({length:256},(_,i)=>i.toString(16).padStart(2,"0"));
export function packDigest(id){
    // The explicit length also rejects a final line terminator, which JS's
    // regular-expression end anchor alone does not necessarily reject.
    if(typeof id!=="string"||id.length!==64||!valid.test(id))throw Error("Invalid event identity");
    const result=new Array(32);
    for(let i=0;i<32;i++){
        const a=id.charCodeAt(i*2),b=id.charCodeAt(i*2+1);
        result[i]=((a<=57?a-48:a-87)<<4)|(b<=57?b-48:b-87);
    }
    return String.fromCharCode(...result);
}
export function unpackDigest(key){
    let result="";
    for(let i=0;i<key.length;i++)result+=hex[key.charCodeAt(i)];
    return result;
}
class CompactEvent{
    constructor(digest,ts,uri,title,artist,album,ms,skipped,shuffle,country,platform){
        this.digest=digest;this.ts=ts;this.uri=uri;this.title=title;
        this.artist=artist;this.album=album;this.ms=ms;this.skipped=skipped;
        this.shuffle=shuffle;this.country=country;this.platform=platform;
    }
    get id(){return unpackDigest(this.digest);}
    // The internal digest never escapes to portable JSON or public results.
    toJSON(){
        return {id:this.id,ts:this.ts,uri:this.uri,title:this.title,artist:this.artist,album:this.album,ms:this.ms,skipped:this.skipped,shuffle:this.shuffle,country:this.country,platform:this.platform};
    }
}
// Construct the final private row directly while normalizing an owned import.
export function stagedCompactEvent(ts,uri,title,artist,album,ms,skipped,shuffle,country,platform){
    return new CompactEvent(null,ts,uri,title,artist,album,ms,skipped,shuffle,country,platform);
}
const validPacked=digest=>typeof digest==="string"&&digest.length===32&&!/[^\x00-\xff]/.test(digest);
export function compareEventIds(a,b){
    const x=a instanceof CompactEvent?a.digest:packDigest(a.id),y=b instanceof CompactEvent?b.digest:packDigest(b.id);
    return x<y?-1:x>y?1:0;
}
// Mutate only the caller-owned journal reference array. Descending timestamps
// are obtained by reversing a verified ascending store; equal timestamps
// still require ascending full-digest order, independent of import order.
export function sortJournalRows(rows,chronological=false){
    const compare=(a,b)=>a.ts>b.ts?-1:a.ts<b.ts?1:compareEventIds(a,b);
    if(!chronological)return rows.sort(compare);
    rows.reverse();
    for(let start=0;start<rows.length;){
        let end=start+1;
        while(end<rows.length&&rows[end].ts===rows[start].ts)end++;
        const count=end-start;
        // Avoid allocating an unbounded duplicate-timestamp slice.
        if(count>4096)return rows.sort(compare);
        if(count>16){
            const tie=rows.slice(start,end).sort(compareEventIds);
            for(let j=0;j<count;j++)rows[start+j]=tie[j];
        }else if(count>1){
            for(let j=start+1;j<end;j++){
                const row=rows[j];let k=j;
                while(k>start&&compareEventIds(rows[k-1],row)>0){rows[k]=rows[k-1];k--;}
                rows[k]=row;
            }
        }
        start=end;
    }
    return rows;
}
export class CompactEventStore{
    #rows=new Map();
    #chronological=true;
    #last=null;
    get size(){return this.#rows.size;}
    get chronological(){return this.#chronological;}
    has(id){return this.#rows.has(packDigest(id));}
    get(id){return this.getPacked(packDigest(id));}
    getPacked(digest){return this.#rows.get(digest);}
    set(id,event){return this.setPacked(packDigest(id),event);}
    setPacked(digest,event){
        if(!validPacked(digest))throw Error("Invalid packed event identity");
        const previous=this.#rows.get(digest);
        if(previous){
            if(previous.ts!==event.ts)this.#chronological=false;
        }else{
            if(this.#last!==null&&event.ts<this.#last)this.#chronological=false;
            this.#last=event.ts;
        }
        this.#rows.set(digest,new CompactEvent(digest,event.ts,event.uri,event.title,event.artist,event.album,event.ms,event.skipped,event.shuffle,event.country,event.platform));
        return this;
    }
    // The backup reader has validated all public fields. This staging-only
    // append checks the packed key once and builds the final row directly.
    appendRestored(digest,ts,uri,title,artist,album,ms,skipped,shuffle,country,platform){
        if(!validPacked(digest)||this.#rows.has(digest))throw Error("Invalid or duplicate restored event identity");
        if(this.#last!==null&&ts<this.#last)this.#chronological=false;
        this.#last=ts;
        this.#rows.set(digest,new CompactEvent(digest,ts,uri,title,artist,album,ms,skipped,shuffle,country,platform));
        return this;
    }
    // Consume a private, already normalized staging map. Validate the entire
    // batch before changing the store; no duplicate is ever overwritten.
    commitStaged(staged,report=null){
        if(!(staged instanceof Map))throw Error("Invalid staged events");
        const total=staged.size;
        // A progress observer must not interrupt an atomic commit.
        const notify=(stage,done)=>{try{report?.({stage,done,total});}catch{}};
        let last=this.#last,chronological=this.#chronological,done=0;
        notify("validate",0);
        for(const [digest,event] of staged){
            if(!validPacked(digest)||!(event instanceof CompactEvent)||event.digest!==digest||this.#rows.has(digest))throw Error("Invalid staged event identity");
            if(last!==null&&event.ts<last)chronological=false;
            last=event.ts;
            if(++done%8192===0||done===total)notify("validate",done);
        }
        // Ownership of the map is transferred only if the archive is empty.
        // On later imports reuse its final row objects, not a second copy.
        notify("commit",0);done=0;
        if(!this.#rows.size){this.#rows=staged;done=total;}
        else for(const [digest,event] of staged){
            this.#rows.set(digest,event);
            if(++done%8192===0&&done<total)notify("commit",done);
        }
        this.#last=last;this.#chronological=chronological;
        notify("commit",total);
        return this;
    }
    values(){return this.#rows.values();}
    clear(){this.#rows.clear();this.#chronological=true;this.#last=null;}
}
