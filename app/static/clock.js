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
    return ts=>{
        const date=new Date(ts);
        if(fast){const s=formatter.format(date);if(pattern.test(s))return s;}
        return canonical(date);
    };
}
