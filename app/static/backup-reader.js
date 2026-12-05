// Read one top-level value / array element from a UTF-8 Blob, never the whole backup.
const white=c=>c===32||c===9||c===10||c===13;
const MAX_VALUE_CHARS=150*1024*1024;
export async function readBackupObject(source,arrayKeys,onArray,onRow,onScalar,maxBytes=Infinity,{fastRows=true}={}){
    const reader=(source instanceof Blob?source.stream():source).getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
    let chunk="",i=0,eof=false,bytes=0;
    async function more(){
        while(i>=chunk.length&&!eof){
            const {done,value}=await reader.read();eof=done;
            bytes+=value?.byteLength||0;if(bytes>maxBytes)throw Error("Expanded backup exceeds byte limit");
            chunk=decoder.decode(value,{stream:!done});i=0;
        }
        return i<chunk.length;
    }
    async function peek(){
        while(await more()){
            while(i<chunk.length&&white(chunk.charCodeAt(i)))i++;
            if(i<chunk.length)return chunk.charCodeAt(i);
        }
        return -1;
    }
    async function expect(c){if(await peek()!==c)throw Error("Invalid JSON delimiter");i++;}
    async function value(delimiters){
        const pieces=[];let depth=0,quoted=false,escaped=false,length=0;
        function append(start,end){length+=end-start;if(length>MAX_VALUE_CHARS)throw Error("Oversized backup record");pieces.push(chunk.slice(start,end));}
        while(await more()){
            const start=i;
            while(i<chunk.length){
                const c=chunk.charCodeAt(i);
                if(quoted){if(escaped)escaped=false;else if(c===92)escaped=true;else if(c===34)quoted=false;}
                else if(c===34)quoted=true;
                else if(depth===0&&delimiters.includes(c)){append(start,i);return JSON.parse(pieces.join(""));}
                else if(c===91||c===123)depth++;
                else if(c===93||c===125){if(!depth)throw Error("Invalid JSON nesting");depth--;}
                i++;
            }
            append(start,i);
        }
        throw Error("Incomplete JSON value");
    }
    // Most normalized backup rows fit in the decoded chunk. Scan them without
    // allocating a pieces array or awaiting several already-resolved promises.
    // A row crossing a chunk boundary uses the original bounded streaming parser.
    function localRowEnd(){
        let depth=0,quoted=false,escaped=false;
        for(let j=i;j<chunk.length;j++){
            const c=chunk.charCodeAt(j);
            if(quoted){if(escaped)escaped=false;else if(c===92)escaped=true;else if(c===34)quoted=false;}
            else if(c===34)quoted=true;
            else if(depth===0&&(c===44||c===93)){
                if(j-i>MAX_VALUE_CHARS)throw Error("Oversized backup record");
                return j;
            }else if(c===91||c===123)depth++;
            else if(c===93||c===125){if(!depth)throw Error("Invalid JSON nesting");depth--;}
        }
        return -1;
    }
    const seen=new Set();
    try{
        await expect(123);
        if(await peek()!==125)while(true){
            const key=await value([58]);
            if(typeof key!=="string"||seen.has(key))throw Error("Invalid or repeated backup key");seen.add(key);
            await expect(58);
            if(arrayKeys.has(key)&&await peek()===91){
                await expect(91);onArray(key);
                if(await peek()!==93)while(true){
                    const end=fastRows?localRowEnd():-1;
                    if(end>=0){
                        const row=JSON.parse(chunk.slice(i,end));i=end;onRow(key,row);
                    }else onRow(key,await value([44,93]));
                    // Both scanners leave i exactly on the array delimiter.
                    // Whitespace preceding it is already part of the parsed value.
                    const delimiter=chunk.charCodeAt(i);
                    if(delimiter===93)break;
                    if(delimiter!==44)throw Error("Invalid JSON delimiter");
                    i++;
                }
                await expect(93);
            }else onScalar(key,await value([44,125]));
            if(await peek()===125)break;
            await expect(44);
        }
        await expect(125);
        if(await peek()!==-1)throw Error("Trailing backup data");
    }finally{
        if(!eof)await reader.cancel().catch(()=>{});reader.releaseLock();
    }
}
