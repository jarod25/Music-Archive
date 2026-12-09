// Private, local-only DEV backup roundtrip; never emit contents or hashes.
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {memoryApi,clearMemory} from "../app/static/memory-api.js";
import {readBackupObject} from "../app/static/backup-reader.js";
const arrays=new Set(["playlists","events","wrapped","albums","snapshots","wrapped_details"]);
function require(condition){if(!condition)throw Error("Private backup validation failed");}
async function digest(blob){
    const hash=createHash("sha256");let events=0;
    const add=(...parts)=>hash.update(JSON.stringify(parts)+"\n");
    await readBackupObject(blob,arrays,key=>add("array",key),(key,row)=>{
        add("row",key,row);if(key==="events")events++;
    },(key,value)=>{if(key!=="created_at")add("scalar",key,value);});
    return {hash:hash.digest("hex"),events};
}
async function validate(){
    const expected=Number(process.argv[3]),total=Number(process.argv[4]);
    require(Number.isSafeInteger(expected)&&expected>0&&Number.isSafeInteger(total)&&total>=0);
    const imported=await memoryApi("import?filename=history.zip",{method:"POST",body:new Blob([await readFile(process.argv[2])])});
    require(imported.plays===expected&&!imported.warnings.length);
    const baseline=await digest(await memoryApi("backup"));
    const stats=await memoryApi("stats");
    require(baseline.events===expected&&stats.events===expected&&stats.total_ms===total);
    const check=async()=>{
        const current=await digest(await memoryApi("backup"));
        require(current.events===baseline.events&&current.hash===baseline.hash);
        const now=await memoryApi("stats");require(JSON.stringify(now)===JSON.stringify(stats));
    };
    const summary={};
    for(const format of ["json","gzip"]){
        let start=performance.now();
        const blob=await memoryApi(format==="gzip"?"backup?format=gzip":"backup");
        const export_ms=Math.round(performance.now()-start);
        clearMemory();start=performance.now();
        await memoryApi("restore",{method:"POST",body:blob});
        const restore_ms=Math.round(performance.now()-start);
        await check();summary[format]={bytes:blob.size,export_ms,restore_ms};
    }
    let rejected=false;
    try{await memoryApi("restore",{method:"POST",body:new Blob(['{"format":"music-archive-backup","version":2,"events":['])});}
    catch{rejected=true;}
    require(rejected);await check();
    return summary;
}
try{process.stdout.write(JSON.stringify(await validate()));}
catch{process.exitCode=1;}
finally{clearMemory();}
