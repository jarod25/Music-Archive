// Bound retained results by count and a conservative UTF-8 JSON size estimate.
// This is not a JavaScript heap measurement; source archive objects are separate.
export function boundedCache(maxEntries=6,maxBytes=8*1024*1024){
    const items=new Map();let bytes=0;
    return {
        clear(){items.clear();bytes=0;},
        has(key){return items.has(key);},
        hasRoom(){return items.size<maxEntries&&bytes<maxBytes;},
        // Speculative results never evict a foreground result or replace an existing entry.
        storeIfRoom(key,value){
            if(items.has(key)||items.size>=maxEntries)return false;
            const encoded=JSON.stringify(value),size=typeof encoded==="string"?encoded.length*3:Infinity;
            if(size>maxBytes-bytes)return false;
            items.set(key,{value,size,speculative:true});bytes+=size;return true;
        },
        getOrCompute(key,compute){
            if(items.has(key)){const hit=items.get(key);hit.speculative=false;items.delete(key);items.set(key,hit);return hit.value;}
            const value=compute();
            const encoded=JSON.stringify(value),size=typeof encoded==="string"?encoded.length*3:Infinity;
            if(size>maxBytes)return value;
            items.set(key,{value,size});bytes+=size;
            while(items.size>maxEntries||bytes>maxBytes){
                let oldest=items.keys().next().value;for(const [k,v] of items)if(v.speculative){oldest=k;break;}bytes-=items.get(oldest).size;items.delete(oldest);
            }
            return value;
        }
    };
}
// Only concurrent calls share a promise; errors and completed values are not retained.
export function coalescer(){
    const active=new Map();
    return (key,compute)=>{
        if(active.has(key))return active.get(key);
        const promise=Promise.resolve().then(compute);
        active.set(key,promise);
        const remove=()=>{if(active.get(key)===promise)active.delete(key);};
        promise.then(remove,remove);
        return promise;
    };
}
