// Each run is a fresh process for independent maximum RSS.
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {peakRss} from "./node-peak-rss.cjs";
import {historyReducer} from "../app/static/analytics.js";
import {concentrationReducer} from "../app/static/concentration.js";
import {lifecycleReducer} from "../app/static/lifecycle.js";
const [kind,mode]=process.argv.slice(2,4),count=Number(process.argv[4]||1000000);
if(!["history","concentration","lifecycle"].includes(kind)||!["legacy","stream"].includes(mode)||
   !Number.isSafeInteger(count)||count<1||count>5000000)throw Error("Invalid benchmark parameters");
const p={tz:"UTC"},stream=mode==="stream";
const reducer=kind==="history"?historyReducer([],p,true,stream):
    kind==="concentration"?concentrationReducer(p,true,stream):lifecycleReducer(p,true,stream);
const start=performance.now(),cpu=process.cpuUsage();reducer.next();
for(let i=0;i<count;i++){
    const year=1970+Math.floor(i/100000),id=i%100000;
    reducer.next({ts:new Date(Date.UTC(year,0,1)+id*300000).toISOString(),
        uri:"spotify:track:"+id,title:"Track "+id,artist:"Artist "+id%10000,ms:i%13?1000+id:0});
}
const result=reducer.next(null).value,usage=process.cpuUsage(cpu);
const elapsed=performance.now()-start,digest=createHash("sha256").update(JSON.stringify(result)).digest("hex");
console.log(JSON.stringify({kind,mode,count,elapsed_ms:Math.round(elapsed),
    cpu_ms:Math.round((usage.user+usage.system)/1000),...peakRss(),
    hash:digest}));
