// Isolated full reducer comparison: fresh processes for peak RSS.
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {peakRss} from "./node-peak-rss.cjs";
import {annualRankingReducer} from "../app/static/analytics.js";
const [mode,scope="top",metric="ms"]=process.argv.slice(2,5),count=Number(process.argv[5]||1000000);
if(!["legacy","packed"].includes(mode)||!["top","all"].includes(scope)||!["ms","plays"].includes(metric)||
   !Number.isSafeInteger(count)||count<1||count>5000000)throw Error("Invalid benchmark parameters");
const reducer=annualRankingReducer({kind:"ranking-history",type:"tracks",scope,metric,tz:"UTC",limit:25},
    true,true,true,mode==="packed");
const start=performance.now(),cpu=process.cpuUsage();reducer.next();
for(let i=0;i<count;i++){
    const year=1930+Math.floor(i/52560),id=i%100000;
    reducer.next({ts:new Date(Date.UTC(year,0,1)+(i%52560)*600000).toISOString(),
        uri:"spotify:track:"+id,title:"Track "+id,artist:"Artist "+id%10000,ms:i%17?1000+(i%4999)*11:0});
}
const result=reducer.next(null).value,usage=process.cpuUsage(cpu);
const elapsed=performance.now()-start,digest=createHash("sha256").update(JSON.stringify(result)).digest("hex");
console.log(JSON.stringify({mode,scope,metric,count,elapsed_ms:Math.round(elapsed),
    cpu_ms:Math.round((usage.user+usage.system)/1000),...peakRss(),
    hash:digest,total:result.total}));
