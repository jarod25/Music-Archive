// Isolated reducer CPU / RSS comparison. Separate invocations are required
// for meaningful per-process peak RSS; no synthetic results are accepted.
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {peakRss} from "./node-peak-rss.cjs";
import {insightsReducer} from "../app/static/analytics.js";

const mode=process.argv[2],count=Number(process.argv[3]||2000000);
if(!["legacy","stream"].includes(mode)||!Number.isSafeInteger(count)||count<1||count>5000000)throw Error("Invalid benchmark parameters");
const reducer=insightsReducer({tz:"UTC"},true,true,mode==="stream");
const start=performance.now(),cpu=process.cpuUsage();
reducer.next();
for(let i=0;i<count;i++){
    const month=Math.floor(i/100000),id=i%100000;
    reducer.next({ts:new Date(Date.UTC(2022,month,1)+id*20000).toISOString(),
        uri:"spotify:track:"+id,title:"Track "+id,artist:"Artist "+id%10000,
        ms:i%13?1000+id:0,shuffle:i%2,platform:"android"});
}
const result=reducer.next(null).value,usage=process.cpuUsage(cpu);
const elapsed=performance.now()-start,digest=createHash("sha256").update(JSON.stringify(result)).digest("hex");
console.log(JSON.stringify({mode,count,elapsed_ms:Math.round(elapsed),cpu_ms:Math.round((usage.user+usage.system)/1000),
    ...peakRss(),hash:digest,
    months:result.months.length}));
