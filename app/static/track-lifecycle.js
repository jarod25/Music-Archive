// Selected exact-URI lifecycle. No raw event array, no playlist attribution.
// UTC fixed observation windows; inferred phases are descriptive, not emotional facts.
const DAY=86400000,WEEK=7*DAY,MAX_DAYS=36600,MAX_DAILY_SERIES=3660;
const dayMs=s=>Date.parse(s.slice(0,10)+"T00:00:00Z");
const iso=n=>new Date(n).toISOString().slice(0,10);
const weekOf=n=>{const d=Math.floor(n/DAY)*DAY;return d-((new Date(d).getUTCDay()+6)%7)*DAY;};
const cmp=(a,b)=>a-b;
const quantile=(values,p)=>{if(!values.length)return null;const i=(values.length-1)*p,j=Math.floor(i);return values[j]+(values[Math.ceil(i)]-values[j])*(i-j);};
export function validLifecycleUri(uri){return typeof uri==="string"&&uri.length<=2000&&/^spotify:(track|local):[^\s]+$/u.test(uri);}
export function activityDays(events){
    const days=new Map();
    for(const e of events)if(e.ms>0){const d=e.ts.slice(0,10);days.set(d,(days.get(d)||0)+e.ms);if(days.size>MAX_DAYS)throw Error("Lifecycle coverage exceeds supported range.");}
    return [...days].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
}
export function trackLifecycle(events,params,context){
    // A caller may supply a one-shot iterator. When no context is available,
    // build the compact global day map during that same pass.
    const days=context??[],building=context==null?new Map():null;
    const reducer=trackLifecycleReducer(params,days);
    reducer.next();
    for(const e of events){
        if(building&&e.ms>0){const d=e.ts.slice(0,10);building.set(d,(building.get(d)||0)+e.ms);if(building.size>MAX_DAYS)throw Error("Lifecycle coverage exceeds supported range.");}
        reducer.next(e);
    }
    if(building)for(const entry of building)days.push(entry);
    return reducer.next(null).value;
}
export function* trackLifecycleReducer(params,context=[]){
    const uri=params.entity;
    if(!validLifecycleUri(uri))throw Error("Lifecycle requires an exact Spotify track identity.");
    // Dates are supplied from the current collection, never inferred from playback.
    const additions=[...new Set((Array.isArray(params.addition_dates)?params.addition_dates:[]).filter(s=>typeof s==="string"&&!s.startsWith("1970")).map(Date.parse).filter(Number.isFinite))].sort(cmp);
    if(additions.length>10000)throw Error("Lifecycle coverage exceeds supported range.");
    const before=new Float64Array(additions.length);
    const byDay=new Map();let total=0,plays=0,first=null,last=null;
    for(let e=yield;e!==null;e=yield){
        if(e.uri!==uri||!(e.ms>0))continue;
        const at=Date.parse(e.ts),day=dayMs(e.ts);
        if(!Number.isFinite(at)||!Number.isFinite(day))continue;
        let r=byDay.get(day);
        if(!r){r={ms:0,plays:0,first:at,last:at};byDay.set(day,r);if(byDay.size>MAX_DAYS)throw Error("Lifecycle coverage exceeds supported range.");}
        r.ms+=e.ms;r.plays++;r.first=Math.min(r.first,at);r.last=Math.max(r.last,at);
        total+=e.ms;plays++;first=first===null?at:Math.min(first,at);last=last===null?at:Math.max(last,at);
        // A single binary search per selected event; cumulative counts
        // give strictly-before results for every dated membership.
        let lo=0,hi=additions.length;
        while(lo<hi){const mid=(lo+hi)>>1;if(additions[mid]<=at)lo=mid+1;else hi=mid;}
        if(lo<before.length)before[lo]++;
    }
    const globalDays=new Map(),weeks=new Map();
    for(const [label,ms] of context){
        if(!(ms>0))continue;
        const d=dayMs(label);if(!Number.isFinite(d))continue;
        if(globalDays.has(d))throw Error("Lifecycle observation context is inconsistent.");
        globalDays.set(d,ms);
        const w=weekOf(d);let r=weeks.get(w);if(!r){r={start:w,global_ms:0,observed_days:0,ms:0,plays:0,active_days:0};weeks.set(w,r);}
        r.global_ms+=ms;r.observed_days++;
    }
    const globalDates=[...globalDays.keys()].sort(cmp),activeDates=[...byDay.keys()].sort(cmp);
    const start=globalDates[0]??null,end=globalDates.at(-1)??null;
    // The global baseline and selected rows must describe the same archive revision.
    for(const [d,r] of byDay){
        const w=weeks.get(weekOf(d));
        if(!w||!globalDays.has(d)||r.ms>globalDays.get(d))throw Error("Lifecycle observation context is inconsistent.");
        w.ms+=r.ms;w.plays+=r.plays;w.active_days++;
    }
    const rows=[...weeks.values()].sort((a,b)=>a.start-b.start);
    for(const w of rows)w.share=w.ms/w.global_ms;
    const active=rows.filter(w=>w.plays>0),shares=active.map(w=>w.share).sort(cmp);
    const median=quantile(shares,.5),mad=median===null?null:quantile(shares.map(x=>Math.abs(x-median)).sort(cmp),.5);
    const threshold=shares.length>=4?Math.max(median*1.5,median+mad,quantile(shares,.75)):null;
    const intensive=w=>threshold!==null&&w.plays>=3&&w.active_days>=2&&w.share>=threshold;
    const peak=active.reduce((a,b)=>!a||b.ms>a.ms?b:a,null);
    const sharePeak=active.reduce((a,b)=>!a||b.share>a.share?b:a,null);
    const frequencyPeak=active.reduce((a,b)=>!a||b.plays>a.plays?b:a,null);
    const gaps=[];
    for(let i=1;i<activeDates.length;i++){
        const a=byDay.get(activeDates[i-1]),b=byDay.get(activeDates[i]);gaps.push({from:a.last,to:b.first,days:(b.first-a.last)/DAY});
    }
    // Median between distinct listening days, not repetitions in a single session.
    const typicalGap=quantile(gaps.map(g=>g.days).sort(cmp),.5);
    const gapThreshold=typicalGap===null?28:Math.max(28,Math.min(365,4*typicalGap));
    // Prefix coverage over observed week starts; binary-search each gap.
    const starts=rows.map(w=>w.start);
    function lower(v){let l=0,h=starts.length;while(l<h){const m=(l+h)>>1;if(starts[m]<v)l=m+1;else h=m;}return l;}
    function coverage(from,to){
        const a=weekOf(from)+WEEK,b=weekOf(to);
        const expected=Math.max(0,Math.round((b-a)/WEEK));
        const observed=expected?lower(b)-lower(a):0;
        return {expected_weeks:expected,observed_weeks:observed,coverage:expected?observed/expected:null};
    }
    const returns=[];let uncertainGaps=0;
    for(const g of gaps)if(g.days>=gapThreshold){
        const c=coverage(g.from,g.to);
        if(c.observed_weeks>=2&&c.coverage>=.75)returns.push({...g,...c});
        else uncertainGaps++;
    }
    let adoption=null,episodes=[],current=null;
    for(let i=0;i<rows.length;i++){
        const w=rows[i];
        if(!adoption&&i>=2&&w.start-rows[i-2].start===2*WEEK){
            const set=rows.slice(i-2,i+1);
            if(set.filter(x=>x.plays>0).length>=2&&set.reduce((s,x)=>s+x.active_days,0)>=3&&set.reduce((s,x)=>s+x.plays,0)>=3)
                adoption={start:iso(set.find(x=>x.plays>0).start),end:iso(w.start+6*DAY)};
        }
        if(!intensive(w)){current=null;continue;}
        if(!current||w.start-current.end!==WEEK){
            current={start:w.start,end:w.start,peak_share:w.share,ms:w.ms,plays:w.plays,weeks:1};episodes.push(current);
        }else{current.end=w.start;current.peak_share=Math.max(current.peak_share,w.share);current.ms+=w.ms;current.plays+=w.plays;current.weeks++;}
    }
    const declines=[];let returnIndex=0;
    episodes=episodes.map((e,i)=>{
        while(returnIndex<returns.length&&returns[returnIndex].to<e.start-4*WEEK)returnIndex++;
        const afterReturn=returns[returnIndex]&&returns[returnIndex].to<e.start+WEEK;
        const at=lower(e.end),tail=rows.slice(at+1,at+4);
        if(tail.length===3&&tail[2].start===e.end+3*WEEK&&tail[0].start===e.end+WEEK&&tail[1].start===e.end+2*WEEK&&tail[0].share<=rows[at].share&&tail[1].share<=tail[0].share&&tail[2].share<=tail[1].share&&tail[2].share<=rows[at].share*.5)
            declines.push({start:iso(tail[0].start),end:iso(tail[2].start+6*DAY)});
        if(afterReturn)returnIndex++; // one qualifying return can mark one resurgence
        return {start:iso(e.start),end:iso(e.end+6*DAY),weeks:e.weeks,ms:e.ms,plays:e.plays,peak_share:e.peak_share,
            phase:afterReturn?"resurgence":"intensive",relative_to_historical_peak:sharePeak?e.peak_share/sharePeak.share:null};
    });
    let ongoing=null;
    if(last!==null&&end!==null&&end+DAY-1-last>=gapThreshold*DAY){
        const c=coverage(last,end+DAY-1);
        ongoing={from:new Date(last).toISOString(),through:iso(end),days:(end+DAY-1-last)/DAY,...c,qualified:c.observed_weeks>=2&&c.coverage>=.75};
    }
    // Only observed global periods are emitted. Missing archive coverage is not zero listening.
    const series={daily:[],weekly:[],monthly:[],annual:[]},periods={monthly:new Map(),annual:new Map()};
    const dailyAvailable=globalDates.length<=MAX_DAILY_SERIES;
    for(const d of globalDates){
        const key=iso(d),r=byDay.get(d),ms=r?.ms||0,count=r?.plays||0,global=globalDays.get(d);
        if(dailyAvailable)series.daily.push({label:key,ms,plays:count,global_ms:global,observed_days:1});
        for(const [kind,k] of [["monthly",key.slice(0,7)],["annual",key.slice(0,4)]]){
            let x=periods[kind].get(k);if(!x){x={label:k,ms:0,plays:0,global_ms:0,observed_days:0};periods[kind].set(k,x);}
            x.ms+=ms;x.plays+=count;x.global_ms+=global;x.observed_days++;
        }
    }
    series.weekly=rows.map(w=>({label:iso(w.start),ms:w.ms,plays:w.plays,global_ms:w.global_ms,observed_days:w.observed_days}));
    series.monthly=[...periods.monthly.values()];series.annual=[...periods.annual.values()];
    const describe=w=>w?{week:iso(w.start),ms:w.ms,plays:w.plays,share:w.share}:null;
    const firstIntensive=episodes[0]?Math.max(0,(dayMs(episodes[0].start)-dayMs(new Date(first).toISOString()))/DAY):null;
    const returnRows=returns.map(g=>({from:new Date(g.from).toISOString(),to:new Date(g.to).toISOString(),days:g.days,observed_weeks:g.observed_weeks,expected_weeks:g.expected_weeks,coverage:g.coverage}));
    let cumulative=0;
    const addition_counts=additions.map((at,i)=>({added_at:new Date(at).toISOString(),plays_before_addition:(cumulative+=before[i])}));
    return {method:"observed-weekly-v1",uri,first:first===null?null:new Date(first).toISOString(),last:last===null?null:new Date(last).toISOString(),archive_start:start===null?null:iso(start),archive_end:end===null?null:iso(end),
        ms:total,plays,active_days:byDay.size,active_weeks:active.length,observed_weeks:rows.length,insufficient_evidence:active.length<4,
        typical_weekly_share:median,intensity_threshold:threshold,gap_threshold_days:gapThreshold,adoption,peak:describe(peak),share_peak:describe(sharePeak),frequency_peak:describe(frequencyPeak),
        episodes,declines,returns:returnRows,unverified_gap_count:uncertainGaps,ongoing_gap:ongoing,
        metrics:{first_intensive_delay_days:firstIntensive,mean_intensive_weeks:episodes.length?episodes.reduce((s,e)=>s+e.weeks,0)/episodes.length:null,
            cycles:episodes.length,rediscoveries:returns.length,longest_dormancy_days:returns.length?returns.reduce((m,g)=>Math.max(m,g.days),0):null},
        daily_available:dailyAvailable,addition_counts,series};
}
