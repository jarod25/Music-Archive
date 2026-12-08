// Conservative year finalization for lexically ordered, validated ISO timestamps.
// Source and target offsets are each <24h. A source date on January 3 or
// later cannot map to the previous local year. Keep two live years at the
// boundary and preserve the old path for rare historical/extended-year keys.
export function orderedYearSweep(buckets,finalize){
    let next="";
    return ts=>{
        if(ts<next)return;
        const year=Number(ts.slice(0,4));
        if(year<1970){next="1970-01-01";return;}
        if(year>9997||!Number.isInteger(year)){next="~";return;}
        const edge=ts.slice(5,10)>="01-03",before=edge?year:year-1;
        next=edge?String(year+1).padStart(4,"0")+"-01-01":String(year).padStart(4,"0")+"-01-03";
        for(const [key,value] of buckets){
            const y=Number(key);
            if(y>=1970&&y<before){finalize(value,key);buckets.delete(key);}
        }
    };
}
