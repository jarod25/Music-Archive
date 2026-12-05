// Minimal ZIP reader: stored and raw-deflated entries, no ZIP64 or encryption.
export const MAX_BYTES=150*1024*1024;
const decode=new TextDecoder("utf-8",{fatal:true});
export function zipEntries(bytes){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true);
    let end=-1;
    for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--){
        if(u32(i)===0x06054b50&&i+22+u16(i+20)===bytes.length){end=i;break;}
    }
    if(end<0)throw Error("Invalid ZIP central directory");
    if(u16(end+4)||u16(end+6)||u16(end+8)!==u16(end+10))throw Error("Multi-disk ZIP unsupported");
    const count=u16(end+10),size=u32(end+12),start=u32(end+16);
    if(count===65535||size===0xffffffff||start===0xffffffff)throw Error("ZIP64 unsupported; extract the archive first");
    if(start+size>end||count>10000)throw Error("Invalid or oversized central directory");
    const out=[],ranges=[];let total=0,p=start;
    for(let j=0;j<count;j++){
        if(p+46>start+size||u32(p)!==0x02014b50)throw Error("Invalid ZIP entry");
        const flags=u16(p+8),method=u16(p+10),crc=u32(p+16),compressed=u32(p+20),length=u32(p+24),nl=u16(p+28),el=u16(p+30),cl=u16(p+32),offset=u32(p+42);
        if(p+46+nl+el+cl>start+size)throw Error("Truncated ZIP entry");
        const name=decode.decode(bytes.subarray(p+46,p+46+nl));p+=46+nl+el+cl;
        if(!/\.(csv|json)$/i.test(name)||name.includes("__MACOSX"))continue;
        if(flags&1)throw Error("Encrypted ZIP unsupported");
        if(![0,8].includes(method))throw Error("Unsupported ZIP compression");
        if([compressed,length,offset].includes(0xffffffff))throw Error("ZIP64 unsupported");
        if(length>MAX_BYTES)throw Error("ZIP member exceeds 150 MiB; extract and split the file");
        if(method===0&&compressed!==length)throw Error("ZIP stored length mismatch");
        total+=length;
        if(total>MAX_BYTES*4||out.length>=1000)throw Error("Archive exceeds extraction limits");
        if(offset+30>start||u32(offset)!==0x04034b50)throw Error("Invalid ZIP local header");
        if(u16(offset+8)!==method||u16(offset+6)!==flags)throw Error("ZIP compression mismatch");
        const from=offset+30+u16(offset+26)+u16(offset+28);
        if(from>start||from+compressed>start)throw Error("Truncated ZIP payload");
        if(decode.decode(bytes.subarray(offset+30,offset+30+u16(offset+26)))!==name)throw Error("ZIP local filename mismatch");
        ranges.push([offset,from+compressed]);
        out.push({name,method,crc,length,bytes:bytes.subarray(from,from+compressed)});
    }
    if(p!==start+size)throw Error("Invalid ZIP central directory length");
    ranges.sort((a,b)=>a[0]-b[0]);
    for(let i=1;i<ranges.length;i++)if(ranges[i][0]<ranges[i-1][1])throw Error("Overlapping ZIP entries");
    return out;
}
const crcTable=Uint32Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=(n&1)?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crcUpdate(crc,bytes){for(let i=0;i<bytes.length;i++)crc=crcTable[(crc^bytes[i])&255]^(crc>>>8);return crc;}
export function crc32(bytes){return (crcUpdate(0xffffffff,bytes)^0xffffffff)>>>0;}
// ZIP bytes belong to the importing worker and are never mutated. Stream bounded
// views instead of copying the compressed member into a new Blob.
function memberStream(bytes){
    let offset=0;
    return new ReadableStream({pull(controller){
        if(offset>=bytes.length){controller.close();return;}
        const end=Math.min(offset+65536,bytes.length);
        controller.enqueue(bytes.subarray(offset,end));offset=end;
    }});
}
export async function extractEntryBytes(entry,streaming=true){
    if(!Number.isSafeInteger(entry.length)||entry.length<0||entry.length>MAX_BYTES)throw Error("ZIP member exceeds extraction limits");
    if(entry.method!==0&&entry.method!==8)throw Error("Unsupported ZIP compression");
    let result,checksum;
    if(entry.method===0)result=entry.bytes;
    else{
        if(typeof DecompressionStream==="undefined")throw Error("This browser cannot decompress ZIP files. Extract and import individual CSV/JSON files.");
        let stream;
        try{stream=(streaming?memberStream(entry.bytes):new Blob([entry.bytes]).stream()).pipeThrough(new DecompressionStream("deflate-raw"));}
        catch{throw Error("Raw DEFLATE is unavailable. Extract the ZIP and import individual files.");}
        const reader=stream.getReader();result=new Uint8Array(entry.length);let size=0,crc=0xffffffff,doneReading=false;
        try{
            while(true){
                const {done,value}=await reader.read();if(done){doneReading=true;break;}
                if(size+value.length>entry.length)throw Error("ZIP decompressed length exceeds declaration");
                result.set(value,size);size+=value.length;
                if(streaming)crc=crcUpdate(crc,value);
            }
        }finally{if(!doneReading)await reader.cancel().catch(()=>{});reader.releaseLock();}
        if(size!==entry.length)throw Error("ZIP length or checksum mismatch");
        if(streaming)checksum=(crc^0xffffffff)>>>0;
    }
    if(result.length!==entry.length||(checksum??crc32(result))!==entry.crc)throw Error("ZIP length or checksum mismatch");
    return result;
}
export async function extractEntry(entry){return decode.decode(await extractEntryBytes(entry));}


// Only one bounded member may decompress ahead of a hashing JSON member.
// Results settle immediately into an outcome, so an invalid next member never
// creates an unhandled rejection or changes the current member's commit order.
export function zipLookahead(entries,{enabled=true,extract=extractEntryBytes}={}){
    const MAX_AHEAD=8*1024*1024,MAX_CURRENT=16*1024*1024;
    let pending=null,index=0;
    async function read(entry){
        try{return {ok:true,bytes:await extract(entry)};}
        catch(error){return {ok:false,error};}
    }
    return {
        async take(i){
            if(i!==index||i>=entries.length)throw Error("ZIP members must be consumed in order");
            const entry=entries[i],next=entries[i+1],result=await (pending??read(entry));
            pending=null;index++;
            if(enabled&&result.ok&&/\.json$/i.test(entry.name)&&entry.length<=MAX_CURRENT&&next?.method===8&&next.length<=MAX_AHEAD)
                pending=read(next);
            if(!result.ok)throw result.error;
            return result.bytes;
        }
    };
}
