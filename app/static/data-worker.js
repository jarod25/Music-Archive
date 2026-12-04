import {memoryApi,clearMemory} from "./memory-api.js";
let queue=Promise.resolve();
self.onmessage=({data:m})=>{
    queue=queue.then(async()=>{
        try{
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
    });
};
