import {localApi,clearLocalData} from "./local-api.js";
import {analysis} from "./analytics.js";
let queue=Promise.resolve();
self.onmessage=({data:m})=>{
    queue=queue.then(async()=>{
        try{
            let result;
            if(m.operation==="clear")result=await clearLocalData();
            else if(m.operation==="server-analysis"){
                const params=new URLSearchParams(m.path.split("?")[1]||"");
                const url=new URL("../api/analytics-source",self.location.href);
                url.searchParams.set("history",String(["history","entity"].includes(params.get("kind"))));
                const r=await fetch(url);if(!r.ok)throw Error("Request failed");
                const s=await r.json();result=analysis(s.playlists,s.events,Object.fromEntries(params));
            }else result=await localApi(m.path,m.options);
            self.postMessage({id:m.id,result});
        }catch(e){self.postMessage({id:m.id,error:String(e?.message||e)});}
    });
};
