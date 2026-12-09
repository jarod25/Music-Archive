// Owner-only local subprocess. The export and results never leave this host.
import {readFile} from "node:fs/promises";
import {memoryApi,clearMemory} from "../app/static/memory-api.js";
const MAX_LINE=32*1024*1024;
async function emit(value){
    const line=JSON.stringify(value)+"\n";
    if(Buffer.byteLength(line,"utf8")>MAX_LINE)throw Error("Private result exceeds limit");
    await new Promise((resolve,reject)=>process.stdout.write(line,e=>e?reject(e):resolve()));
}
try{
    let input="";
    for await(const chunk of process.stdin){input+=chunk;if(input.length>65536)throw Error("Invalid request matrix");}
    const requests=JSON.parse(input);
    if(!Array.isArray(requests)||requests.length>64||requests.some(r=>!["stats","analysis"].includes(r.route)||!r.params||typeof r.params!=="object"))throw Error("Invalid request matrix");
    const blob=new Blob([await readFile(process.argv[2])]);
    for(let i=0;i<2;i++){
        const r=await memoryApi("import?filename=history.zip",{method:"POST",body:blob});
        await emit({plays:r.plays,excluded:r.excluded,duplicates:r.duplicates,warnings:r.warnings.length});
    }
    for(const {route,params} of requests)await emit(await memoryApi(route+"?"+new URLSearchParams(params)));
}catch{process.exitCode=1;}
finally{clearMemory();}
