import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {peakRss} from "./node-peak-rss.cjs";
import {searchReducer} from "../app/static/extras.js";
const [mode,q="Rare"]=process.argv.slice(2,4),count=Number(process.argv[4]||1000000);
if(!["legacy","early"].includes(mode)||!Number.isSafeInteger(count)||count<1||count>5000000)throw Error("Invalid benchmark parameters");
const reducer=searchReducer([],{q,type:"all"},true,mode==="early");
const start=performance.now(),cpu=process.cpuUsage();reducer.next();
for(let i=0;i<count;i++){
    const id=i%100000;
    reducer.next({uri:i%19?"spotify:track:"+id:null,title:id%997?"Song "+id:"Rare "+id,
        artist:"Artist "+id%10000,album:"Album "+id%1000,ms:i%17?1000:0});
}
const result=reducer.next(null).value,usage=process.cpuUsage(cpu);
const elapsed=performance.now()-start,digest=createHash("sha256").update(JSON.stringify(result)).digest("hex");
console.log(JSON.stringify({mode,q,count,elapsed_ms:Math.round(elapsed),cpu_ms:Math.round((usage.user+usage.system)/1000),
    ...peakRss(),hash:digest,total:result.total}));
