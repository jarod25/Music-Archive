// Exact IANA time-zone conversion using Intl. Use the compact locale formatting
// fast path only if its structure is verified; fall back to formatToParts.
export function localClock(tz="UTC",withHour=false,normalized=false){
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
    // IANA tzdb europe (https://data.iana.org/time-zones/tzdb/europe):
    // Paris uses whole-hour offsets and hour-aligned transitions in 1970-2026.
    // Validated bridge rows can still carry a legacy non-UTC offset; those
    // retain the general conversion. Ask the runtime for the first row in
    // each canonical UTC hour. Only on a repeated hour
    // check both endpoints; if they disagree, retain per-event Intl conversion.
    // This keeps sparse input cheap and retains only a single UTC hour.
    if(tz==="Europe/Paris"&&normalized){
        let lastHour=null,lastValue=null,state=0;
        return ts=>{
            if(typeof ts!=="string"||ts.length!==24||ts[23]!=="Z"||ts<"1970-01-01T00:00:00.000Z"||ts>="2027-01-01T00:00:00.000Z")return general(ts);
            const hour=ts.slice(0,13);
            if(hour!==lastHour){lastHour=hour;lastValue=general(ts);state=0;return lastValue;}
            if(state===0){
                const first=general(hour+":00:00.000Z"),last=general(hour+":59:59.999Z");
                state=first===last&&first===lastValue?1:2;
            }
            return state===1?lastValue:general(ts);
        };
    }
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
            let previousDay="",nextDay="",validDay="",dayValid=false;
            const hours=Array.from({length:24},(_,h)=>String((h+9)%24).padStart(2,"0"));
            const canonicalUTC=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
            // Only archive rows validated during import/restore may opt in.
            // Within the same previously verified Tokyo interval, every UTC
            // hour maps to exactly one local day/hour, regardless of row order.
            if(normalized){
                let lastHour=null,lastResult=null;
                return ts=>{
                    if(typeof ts!=="string"||ts.length!==24||ts[23]!=="Z"||ts<"1970-01-01T00:00:00.000Z"||ts>="2027-01-01T00:00:00.000Z")return general(ts);
                    const utcHour=ts.slice(0,13);
                    if(utcHour===lastHour)return lastResult;
                    const day=ts.slice(0,10),hour=Number(ts.slice(11,13));
                    let localDay=day;
                    if(hour>=15){
                        if(previousDay!==day){
                            previousDay=day;
                            nextDay=new Date(Date.parse(day+"T00:00:00Z")+86400000).toISOString().slice(0,10);
                        }
                        localDay=nextDay;
                    }
                    lastHour=utcHour;lastResult=withHour?localDay+" "+hours[hour]:localDay;
                    return lastResult;
                };
            }
            return ts=>{
                // Only canonical normalized timestamps in the same documented
                // interval use the string path. Preserve the general fallback.
                if(typeof ts==="string"&&ts>="1970-01-01T00:00:00.000Z"&&ts<"2027-01-01T00:00:00.000Z"&&canonicalUTC.test(ts)){
                    const day=ts.slice(0,10),hour=Number(ts.slice(11,13));
                    if(validDay!==day){
                        validDay=day;
                        const t=Date.parse(day+"T00:00:00Z");
                        dayValid=Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===day;
                    }
                    if(dayValid&&hour>=0&&hour<24&&Number(ts.slice(14,16))<60&&Number(ts.slice(17,19))<60){
                        let localDay=day;
                        if(hour>=15){
                            if(previousDay!==day){
                                previousDay=day;
                                nextDay=new Date(Date.parse(day+"T00:00:00Z")+86400000).toISOString().slice(0,10);
                            }
                            localDay=nextDay;
                        }
                        return withHour?localDay+" "+hours[hour]:localDay;
                    }
                }
                return general(ts);
            };
        }
    }
    return general;
}
