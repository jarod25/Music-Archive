// Official recap transcriptions, independent of calculated listening statistics.
export function validateWrappedDetails(value){
    const fail=()=>{throw Error("Invalid official Wrapped details.");};
    if(!value||typeof value!=="object"||Array.isArray(value)||!Number.isInteger(value.year)||value.year<1||value.year>9999)fail();
    const result={year:value.year};
    const name=v=>{if(typeof v!=="string"||!v.trim()||Array.from(v).length>300||/[\u0000-\u001f\u007f]/u.test(v))fail();return v.trim();};
    for(const k of ["artists","tracks","albums"]){
        const list=value[k]??[];
        if(!Array.isArray(list)||list.length>10)fail();
        result[k]=list.map(row=>{
            if(!row||typeof row!=="object"||Array.isArray(row))fail();
            return {name:name(row.name),artist:k==="artists"?null:row.artist==null||row.artist===""?null:name(row.artist)};
        });
    }
    return result;
}
