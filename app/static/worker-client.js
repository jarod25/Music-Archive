let worker=null,serial=0;
const pending=new Map();
function instance(){
    if(worker)return worker;
    worker=new Worker(new URL("./data-worker.js",import.meta.url),{type:"module"});
    worker.onmessage=({data:m})=>{const p=pending.get(m.id);if(!p)return;if(m.progress){p.onProgress?.(m.progress);return;}pending.delete(m.id);if(m.error)p.reject(Error(m.error));else p.resolve(m.result);};
    const failed=()=>{for(const p of pending.values())p.reject(Error("Background worker failed."));pending.clear();worker?.terminate();worker=null;};
    worker.onerror=failed;worker.onmessageerror=failed;
    return worker;
}
function call(operation,path,options,onProgress){
    return new Promise((resolve,reject)=>{
        const id=++serial;pending.set(id,{resolve,reject,onProgress});
        try{instance().postMessage({id,operation,path,options});}catch(err){pending.delete(id);reject(err);}
    });
}
export const localApi=(path,options,onProgress)=>call("local",path,options,onProgress);
export const clearLocalData=()=>call("clear");
export const serverAnalysis=path=>call("server-analysis",path);

export function discardSession(){worker?.terminate();worker=null;for(const p of pending.values())p.reject(Error("Session ended."));pending.clear();}
