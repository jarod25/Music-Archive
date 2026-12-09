import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {peakRss} from "./node-peak-rss.cjs";
import {annualRankingReducer} from "../app/static/analytics.js";
const [mode,variant="sequential"]=process.argv.slice(2,4),count=Number(process.argv[4]||1000000);
if(!["packed","sealed"].includes(mode)||!["sequential","permuted"].includes(variant)||!Number.isSafeInteger(count)||count<1||count>5000000)throw Error("Invalid benchmark parameters");
const g=annualRankingReducer({kind:"ranking-history",type:"tracks",scope:"top",metric:"ms",tz:"UTC",limit:25},true,true,true,true,mode==="sealed");
const start=performance.now(),cpu=process.cpuUsage();g.next();
for(let i=0;i<count;i++){
    const year=1970+Math.floor(i/52560),id=variant==="permuted"?i*7919%100000:i%100000;
    g.next({ts:new Date(Date.UTC(year,0,1)+(i%52560)*600000).toISOString(),uri:"spotify:track:"+id,title:(i>count*.8?"A":"Z")+id,artist:"Artist "+id%10000,ms:i%17?1000+i%4999*11:0});
}
const result=g.next(null).value,usage=process.cpuUsage(cpu),elapsed=performance.now()-start,hash=createHash("sha256").update(JSON.stringify(result)).digest("hex");
console.log(JSON.stringify({mode,variant,count,elapsed_ms:Math.round(elapsed),cpu_ms:Math.round((usage.user+usage.system)/1000),...peakRss(),hash}));
