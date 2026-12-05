let worker=null,serial=0;
const pending=new Map(),reads=new Map();
const shareable=new Set(["stats","analysis","playlists","wrapped","wrapped-details","research-notes"]);
function readKey(path){
    if(typeof path!=="string")return null;
    const [route,query=""]=path.split("?");
    if(!shareable.has(route))return null;
    const p=new URLSearchParams(query);p.sort();return route+"?"+p.toString();
}
function instance(){
    if(worker)return worker;
    const active=new Worker(new URL("./data-worker.js",import.meta.url),{type:"module"});worker=active;
    active.onmessage=({data:m})=>{if(worker!==active)return;const p=pending.get(m.id);if(!p)return;if(m.progress){try{p.onProgress?.(m.progress);}catch{}return;}pending.delete(m.id);if(m.error)p.reject(Error(m.error));else p.resolve(m.result);};
    const failed=()=>{if(worker!==active)return;for(const p of pending.values())p.reject(Error("Background worker failed."));pending.clear();reads.clear();active.terminate();worker=null;};
    active.onerror=failed;active.onmessageerror=failed;
    return active;
}
function call(operation,path,options,onProgress){
    return new Promise((resolve,reject)=>{
        const id=++serial;pending.set(id,{resolve,reject,onProgress});
        try{instance().postMessage({id,operation,path,options});}catch(err){pending.delete(id);reject(err);}
    });
}
export function localApi(path,options,onProgress){
    // A mutation is an ordering barrier even if it eventually fails.
    // Never share imports, backups, progress-bearing reads or explicit options.
    if(options?.method&&options.method!=="GET")reads.clear();
    const key=!options&&!onProgress?readKey(path):null;
    if(key===null)return call("local",path,options,onProgress);
    if(reads.has(key))return reads.get(key);
    // Post synchronously so a later mutation cannot overtake the read.
    const promise=call("local",path,options,onProgress);
    reads.set(key,promise);
    const remove=()=>{if(reads.get(key)===promise)reads.delete(key);};
    promise.then(remove,remove);
    return promise;
}
export function prefetchLocal(paths){if(worker&&!pending.size)worker.postMessage({operation:"prefetch",paths});}
export function cancelLocalPrefetch(){worker?.postMessage({operation:"cancel-prefetch"});}
export const clearLocalData=()=>{reads.clear();return call("clear");};
export const serverAnalysis=path=>call("server-analysis",path);

export function discardSession(){worker?.terminate();worker=null;for(const p of pending.values())p.reject(Error("Session ended."));pending.clear();reads.clear();}
