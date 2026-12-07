import {memoryApi,clearMemory,createWarmTask,warmKey} from "./memory-api.js";
import {prefetchQueue} from "./prefetch.js";
let queue=Promise.resolve(),foreground=0;
const warm=prefetchQueue(path=>createWarmTask(path,globalThis.navigator),{key:warmKey});
self.onmessage=({data:m})=>{
    if(m.operation==="cancel-prefetch"){warm.stop();return;}
    if(m.operation==="prefetch"){
        if(!foreground&&Array.isArray(m.paths))warm.start(m.paths);
        return;
    }
    // Only the first queued, default-options local read may take a task.
    // Mutations and unrelated reads always cancel speculation before queuing.
    const promoted=!foreground&&m.operation==="local"&&!m.options?warm.take(m.path):null;
    if(!promoted)warm.stop();
    foreground++;
    queue=queue.then(async()=>{
        try{
            if(promoted){
                try{while(!promoted.step()){}}
                catch{} // Fall back to the exact ordinary read if speculation failed.
                finally{try{promoted.close();}catch{}}
            }
            let result;
            if(m.operation==="clear")result=clearMemory();
            else if(m.operation==="server-analysis"){
                const url=new URL("../api/analysis",self.location.href);
                url.search=m.path.split("?")[1]||"";
                const response=await fetch(url);const body=await response.json();
                if(!response.ok)throw Error(typeof body.detail==="string"?body.detail:"Request failed");
                result=body;
            }else result=await memoryApi(m.path,m.options,progress=>self.postMessage({id:m.id,progress}));
            self.postMessage({id:m.id,result});
        }catch(e){self.postMessage({id:m.id,error:String(e?.message||e)});}
        finally{foreground--;}
    });
};
