// Exact IANA time-zone conversion using Intl. Use the compact locale formatting
// fast path only if its structure is verified; fall back to formatToParts.
export function localClock(tz="UTC",withHour=false){
    if(tz==="UTC")return ts=>ts.slice(0,withHour?13:10);
    const formatter=new Intl.DateTimeFormat("sv-SE-u-ca-gregory-nu-latn",{
        timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit",
        ...(withHour?{hour:"2-digit",hourCycle:"h23"}:{})
    });
    function canonical(date){
        let year,month,day,hour;
        for(const {type,value} of formatter.formatToParts(date)){
            if(type==="year")year=value;else if(type==="month")month=value;
            else if(type==="day")day=value;else if(type==="hour")hour=value;
        }
        return year.padStart(4,"0")+"-"+month+"-"+day+(withHour?" "+hour:"");
    }
    const sample=new Date("2024-06-15T12:34:56Z"),fast=formatter.format(sample)===canonical(sample);
    const pattern=withHour?/^\d{4}-\d{2}-\d{2} [0-2]\d$/:/^\d{4}-\d{2}-\d{2}$/;
    const general=ts=>{
        const instant=Date.parse(ts);
        if(fast){const s=formatter.format(instant);if(pattern.test(s))return s;}
        return canonical(instant);
    };
    // IANA tzdb asia: Japan's last daylight-saving rule ended in 1951.
    // Optimize only a documented historical interval; retain Intl for other
    // zones, older timestamps, and dates beyond the verified tzdb interval.
    if(tz==="Asia/Tokyo"){
        const start=Date.UTC(1970,0,1),end=Date.UTC(2027,0,1),offset=9*3600000;
        const shifted=instant=>{
            const iso=new Date(instant+offset).toISOString();
            return withHour?iso.slice(0,10)+" "+iso.slice(11,13):iso.slice(0,10);
        };
        // If this runtime disagrees with the historical rule, use its Intl data.
        if([start,Date.UTC(2000,6,1),Date.UTC(2024,0,1),Date.UTC(2026,6,1),end-1].every(t=>general(new Date(t).toISOString())===shifted(t))){
            return ts=>{
                const instant=Date.parse(ts);
                return instant>=start&&instant<end?shifted(instant):general(ts);
            };
        }
    }
    return general;
}
