// Private DEV archive representation. A digest is still exactly 256 bits:
// 32 Latin-1 code units instead of 64 hexadecimal characters.
const valid=/^[0-9a-f]{64}$/;
const hex=Array.from({length:256},(_,i)=>i.toString(16).padStart(2,"0"));
const bytes=Object.fromEntries(hex.map((v,i)=>[v,String.fromCharCode(i)]));
export function packDigest(id){
    if(typeof id!=="string"||!valid.test(id))throw Error("Invalid event identity");
    const result=new Array(32);
    for(let i=0;i<32;i++)result[i]=bytes[id.slice(i*2,i*2+2)];
    return result.join("");
}
export function unpackDigest(key){
    let result="";
    for(let i=0;i<key.length;i++)result+=hex[key.charCodeAt(i)];
    return result;
}
class CompactEvent{
    constructor(digest,e){
        this.digest=digest;this.ts=e.ts;this.uri=e.uri;this.title=e.title;
        this.artist=e.artist;this.album=e.album;this.ms=e.ms;this.skipped=e.skipped;
        this.shuffle=e.shuffle;this.country=e.country;this.platform=e.platform;
    }
    get id(){return unpackDigest(this.digest);}
    // The internal digest never escapes to portable JSON or public results.
    toJSON(){
        return {id:this.id,ts:this.ts,uri:this.uri,title:this.title,artist:this.artist,album:this.album,ms:this.ms,skipped:this.skipped,shuffle:this.shuffle,country:this.country,platform:this.platform};
    }
}
export function compareEventIds(a,b){
    const x=a instanceof CompactEvent?a.digest:packDigest(a.id),y=b instanceof CompactEvent?b.digest:packDigest(b.id);
    return x<y?-1:x>y?1:0;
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
        if(typeof digest!=="string"||digest.length!==32||/[^\x00-\xff]/.test(digest))throw Error("Invalid packed event identity");
        const previous=this.#rows.get(digest);
        if(previous){
            if(previous.ts!==event.ts)this.#chronological=false;
        }else{
            if(this.#last!==null&&event.ts<this.#last)this.#chronological=false;
            this.#last=event.ts;
        }
        this.#rows.set(digest,new CompactEvent(digest,event));
        return this;
    }
    values(){return this.#rows.values();}
    clear(){this.#rows.clear();this.#chronological=true;this.#last=null;}
}
