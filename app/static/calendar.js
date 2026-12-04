// Calendar arithmetic is independent of browser timezone and DST.
const DAY=86400000;
export function monthIndex(v){
    if(!/^\d{4}-\d{2}$/.test(v)||Number(v.slice(0,4))<1||Number(v.slice(5))<1||Number(v.slice(5))>12)return null;
    return Number(v.slice(0,4))*12+Number(v.slice(5))-1;
}
export function monthLabel(n){return String(Math.floor(n/12)).padStart(4,"0")+"-"+String(n%12+1).padStart(2,"0");}
export function localDate(ts,tz){
    if(!ts)return null;
    const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(ts)).map(x=>[x.type,x.value]));
    return p.year.padStart(4,"0")+"-"+p.month+"-"+p.day;
}
export function calendarBounds(stats,year="all"){
    if(!stats.history_start||!stats.history_end)return null;
    const low=[localDate(stats.history_start,stats.tz),stats.since,year==="all"?null:year.padStart(4,"0")+"-01-01"].filter(Boolean).sort().at(-1);
    const high=[localDate(stats.history_end,stats.tz),stats.until,year==="all"?null:year.padStart(4,"0")+"-12-31"].filter(Boolean).sort()[0];
    return low<=high?{low,high}:null;
}
export function monthDays(month,bounds,series){
    if(monthIndex(month)===null)throw Error("Invalid month");
    const start=new Date(month+"-01T00:00:00Z");
    const offset=(start.getUTCDay()+6)%7,days=[],values=new Map(series.map(x=>[x.label,x.ms]));
    const count=new Date(start.getTime()+32*DAY);
    count.setUTCDate(1);
    for(let d=new Date(start);d<count;d.setUTCDate(d.getUTCDate()+1)){
        const date=d.toISOString().slice(0,10),available=!!bounds&&date>=bounds.low&&date<=bounds.high;
        days.push({date,day:d.getUTCDate(),available,ms:available?(values.get(date)||0):null});
    }
    return {offset,days};
}
// Preserve real calendar distances and break lines across missing observations.
export function timelineLayout(items){
    const annual=items.every(x=>/^\d{1,4}$/.test(x.name)&&Number(x.name)>0);
    const monthly=items.every(x=>monthIndex(x.name)!==null);
    const points=items.map((item,i)=>({...item,ordinal:annual?Number(item.name):monthly?monthIndex(item.name):i})).sort((a,b)=>a.ordinal-b.ordinal);
    if(!points.length)return {points:[],segments:[]};
    const first=points[0].ordinal,last=points.at(-1).ordinal,span=last-first;
    const segments=[];
    for(const p of points){
        p.fraction=span?(p.ordinal-first)/span:.5;
        const segment=segments.at(-1);
        if(!segment||p.ordinal-segment.at(-1).ordinal>1)segments.push([p]);else segment.push(p);
    }
    return {points,segments};
}
