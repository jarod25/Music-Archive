let worker=null,serial=0;
const pending=new Map();
function instance(){
    if(worker)return worker;
    const active=new Worker(new URL("./data-worker.js",import.meta.url),{type:"module"});worker=active;
    active.onmessage=({data:m})=>{if(worker!==active)return;const p=pending.get(m.id);if(!p)return;if(m.progress){try{p.onProgress?.(m.progress);}catch{}return;}pending.delete(m.id);if(m.error)p.reject(Error(m.error));else p.resolve(m.result);};
    const failed=()=>{if(worker!==active)return;for(const p of pending.values())p.reject(Error("Background worker failed."));pending.clear();active.terminate();worker=null;};
    active.onerror=failed;active.onmessageerror=failed;
    return active;
}
function call(operation,path,options,onProgress){
    return new Promise((resolve,reject)=>{
        const id=++serial;pending.set(id,{resolve,reject,onProgress});
        try{instance().postMessage({id,operation,path,options});}catch(err){pending.delete(id);reject(err);}
    });
}
export const localApi=(path,options,onProgress)=>call("local",path,options,onProgress);
export function prefetchLocal(paths){if(worker&&!pending.size)worker.postMessage({operation:"prefetch",paths});}
export function cancelLocalPrefetch(){worker?.postMessage({operation:"cancel-prefetch"});}
export const clearLocalData=()=>call("clear");
export const serverAnalysis=path=>call("server-analysis",path);

export function discardSession(){worker?.terminate();worker=null;for(const p of pending.values())p.reject(Error("Session ended."));pending.clear();}
