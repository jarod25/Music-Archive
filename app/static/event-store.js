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
    const x=a instanceof CompactEvent||a instanceof ColumnarEvent?a.digest:packDigest(a.id),y=b instanceof CompactEvent||b instanceof ColumnarEvent?b.digest:packDigest(b.id);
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
// Experimental private backend: full digest keys are partitioned into bounded
// prefix maps; numeric positions point into append-ordered blocks of final rows.
// A saturated prefix splits on the next byte, including pathological fixtures.
// No probabilistic identity, no per-row wrapper, and no single giant Map.
const ROW_BLOCK=65536;
// Experimental columnar blocks share metadata codes across the archive.
// Dates are stored as exact millisecond numbers when canonical; uncommon
// noncanonical values keep their original representation in a sparse map.
class ColumnarDictionary{
    #ids=new Map([[null,0],[undefined,1]]);
    #values=[null,undefined];
    code(value){
        // Map uses SameValueZero; preserve -0 separately if a diagnostic row
        // uses it as metadata rather than the normalized string/null schema.
        if(Object.is(value,-0))return this.codeNegativeZero();
        let id=this.#ids.get(value);
        if(id!==undefined)return id;
        id=this.#values.length;
        if(id>=0xffffffff)throw Error("Columnar dictionary capacity exceeded");
        this.#values.push(value);this.#ids.set(value,id);return id;
    }
    #negativeZero;
    codeNegativeZero(){
        if(this.#negativeZero===undefined){
            if(this.#values.length>=0xffffffff)throw Error("Columnar dictionary capacity exceeded");
            this.#negativeZero=this.#values.length;this.#values.push(-0);
        }
        return this.#negativeZero;
    }
    value(id){return this.#values[id];}
}
class ColumnarBlock{
    #dict;
    #digests=[];
    #time=new Float64Array(ROW_BLOCK);
    #duration=new Float64Array(ROW_BLOCK);
    #codes=Array.from({length:8},()=>new Uint32Array(ROW_BLOCK));
    #timeText=new Map();
    #durationOther=new Map();
    constructor(dict){this.#dict=dict;}
    get length(){return this.#digests.length;}
    digest(i){return this.#digests[i];}
    timestamp(i){return this.#timeText.has(i)?this.#timeText.get(i):new Date(this.#time[i]).toISOString();}
    duration(i){return this.#durationOther.has(i)?this.#durationOther.get(i):this.#duration[i];}
    value(i,field){return this.#dict.value(this.#codes[field][i]);}
    update(i,field,v){this.#codes[field][i]=this.#dict.code(v);}
    set(i,row){
        // Read all values before replacing any column (a row view may refer
        // to this same position).
        const {digest,ts,ms,uri,title,artist,album,country,platform,skipped,shuffle}=row;
        const t=typeof ts==="string"?Date.parse(ts):NaN;
        if(Number.isFinite(t)&&new Date(t).toISOString()===ts){this.#time[i]=t;this.#timeText.delete(i);}
        else{this.#time[i]=0;this.#timeText.set(i,ts);}
        if(typeof ms==="number"){this.#duration[i]=ms;this.#durationOther.delete(i);}
        else{this.#duration[i]=0;this.#durationOther.set(i,ms);}
        const fields=[uri,title,artist,album,country,platform,skipped,shuffle];
        for(let k=0;k<fields.length;k++)this.update(i,k,fields[k]);
        this.#digests[i]=digest;
    }
    get(i){return new ColumnarEvent(this,i);}
    *[Symbol.iterator](){for(let i=0;i<this.length;i++)yield this.get(i);}
}
class ColumnarEvent{
    #block;#index;
    constructor(block,index){this.#block=block;this.#index=index;}
    get digest(){return this.#block.digest(this.#index);}
    get id(){return unpackDigest(this.digest);}
    get ts(){return this.#block.timestamp(this.#index);}
    get ms(){return this.#block.duration(this.#index);}
    get uri(){return this.#block.value(this.#index,0);}
    get title(){return this.#block.value(this.#index,1);}
    get artist(){return this.#block.value(this.#index,2);}
    get album(){return this.#block.value(this.#index,3);}
    get country(){return this.#block.value(this.#index,4);}
    get platform(){return this.#block.value(this.#index,5);}
    set platform(v){this.#block.update(this.#index,5,v);}
    get skipped(){return this.#block.value(this.#index,6);}
    get shuffle(){return this.#block.value(this.#index,7);}
    toJSON(){return CompactEvent.prototype.toJSON.call(this);}
}
class SegmentedDigestIndex{
    #roots=new Array(256);
    #blocks=[];
    #size=0;
    #limit;
    #columnar;
    #dictionary;
    constructor(limit=1048576,columnar=false){
        if(!Number.isSafeInteger(limit)||limit<1||limit>1048576)throw Error("Invalid digest leaf limit");
        this.#limit=limit;this.#columnar=columnar;
        this.#dictionary=columnar?new ColumnarDictionary():null;
    }
    get size(){return this.#size;}
    #bucket(digest,create=false){
        if(typeof digest!=="string"||digest.length!==32)return undefined;
        let table=this.#roots,depth=0;
        while(depth<32){
            const slot=digest.charCodeAt(depth);
            if(slot>255)return undefined;
            let node=table[slot];
            if(!node){
                if(!create)return undefined;
                node=new Map();table[slot]=node;return node;
            }
            if(Array.isArray(node)){table=node;depth++;continue;}
            if(!create||node.size<this.#limit||node.has(digest))return node;
            if(depth===31)throw Error("Digest leaf cannot split further");
            // Each child is at most as large as the old bounded leaf.
            const children=new Array(256);
            for(const [key,index] of node){
                const child=key.charCodeAt(depth+1);
                let map=children[child];if(!map){map=new Map();children[child]=map;}
                map.set(key,index);
            }
            table[slot]=children;table=children;depth++;
        }
    }
    #position(digest){return this.#bucket(digest)?.get(digest);}
    has(digest){return this.#position(digest)!==undefined;}
    get(digest){
        const i=this.#position(digest);
        if(i===undefined)return undefined;
        const block=this.#blocks[Math.floor(i/ROW_BLOCK)],offset=i%ROW_BLOCK;
        return this.#columnar?block.get(offset):block[offset];
    }
    set(digest,row){
        const bucket=this.#bucket(digest,true);
        let i=bucket.get(digest);
        if(i===undefined){
            i=this.#size;
            const block=Math.floor(i/ROW_BLOCK);
            if(!this.#blocks[block])this.#blocks[block]=this.#columnar?new ColumnarBlock(this.#dictionary):[];
            if(this.#columnar)this.#blocks[block].set(i%ROW_BLOCK,row);else this.#blocks[block].push(row);
            bucket.set(digest,i);this.#size++;
        }else{
            const block=this.#blocks[Math.floor(i/ROW_BLOCK)],offset=i%ROW_BLOCK;
            if(this.#columnar)block.set(offset,row);else block[offset]=row;
        }
        return this;
    }
    *values(){for(const block of this.#blocks)yield* block;}
    clear(){this.#roots=new Array(256);this.#blocks=[];this.#size=0;this.#dictionary=this.#columnar?new ColumnarDictionary():null;}
}
export class CompactEventStore{
    #rows;
    #segmented;
    #chronological=true;
    #last=null;
    // Opt-in for diagnostics only; the existing production DEV backend stays default.
    constructor({segmented=false,leafLimit=1048576,columnar=false}={}){
        this.#segmented=segmented||columnar;
        this.#rows=this.#segmented?new SegmentedDigestIndex(leafLimit,columnar):new Map();
    }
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
        if(!this.#segmented&&!this.#rows.size){this.#rows=staged;done=total;}
        else for(const [digest,event] of staged){
            this.#rows.set(digest,event);
            if(++done%8192===0&&done<total)notify("commit",done);
        }
        this.#last=last;this.#chronological=chronological;
        notify("commit",total);
        return this;
    }
    // Only the default DEV backend removes superseded minute-precision events.
    delete(id){
        if(this.#segmented)throw Error("Removal is not supported by diagnostic stores");
        const removed=this.#rows.delete(packDigest(id));
        if(removed){this.#chronological=false;if(!this.#rows.size)this.clear();}
        return removed;
    }
    values(){return this.#rows.values();}
    clear(){this.#rows.clear();this.#chronological=true;this.#last=null;}
}
