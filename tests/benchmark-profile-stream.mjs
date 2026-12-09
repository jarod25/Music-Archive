import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {peakRss} from "./node-peak-rss.cjs";
import {profileReducer} from "../app/static/musical-profile.js";
const [mode,type="transitions"]=process.argv.slice(2,4),count=Number(process.argv[4]||1000000);
if(!["legacy","stream"].includes(mode)||!Number.isSafeInteger(count)||count<1||count>5000000)throw Error("Invalid benchmark parameters");
const stream=mode==="stream",p={mode:type==="persistent"?"dna":"eras",type,tz:"UTC"};
const g=profileReducer(p,true,true,stream,stream),start=performance.now(),cpu=process.cpuUsage();
g.next();
for(let i=0;i<count;i++){
    const month=Math.floor(i/25000),id=i%25000;
    g.next({ts:new Date(Date.UTC(2000,month,1)+id*60000).toISOString(),uri:"spotify:track:"+id,title:"Track "+id,artist:"Artist "+id%10000,ms:i%17?1000+i%500:0});
}
const result=g.next(null).value,usage=process.cpuUsage(cpu),elapsed=performance.now()-start,hash=createHash("sha256").update(JSON.stringify(result)).digest("hex");
console.log(JSON.stringify({mode,type,count,elapsed_ms:Math.round(elapsed),cpu_ms:Math.round((usage.user+usage.system)/1000),...peakRss(),hash}));
