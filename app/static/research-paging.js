import {stableBestRows} from "./best-rows.js";
// Fixed public page size; bounded internal cache blocks avoid repeating archive scans.
const PUBLIC_SIZE=50,BLOCK_SIZE=200;
const kinds=new Set(["collection-listening","genealogy","track-candidates","archaeology","musical-profile","classifications","lifecycle","time-machine","concentration","playlist-diversity","journal"]);
export function researchPage(rows,params={}){
    const offset=Math.max(0,Math.floor(Number(params.offset)||0)),size=Number(params._page_size)===BLOCK_SIZE?BLOCK_SIZE:PUBLIC_SIZE;
    return {rows:rows.slice(offset,offset+size),total:rows.length,offset,page_size:size};
}
export function researchBlock(kind,offset){
    if(!kinds.has(kind))return null;
    const requested=Math.max(0,Math.floor(Number(offset)||0));
    if(!Number.isSafeInteger(requested))throw Error("Invalid research selection.");
    const start=requested-requested%BLOCK_SIZE;
    // An arbitrary offset crossing a block boundary needs its own exact page.
    return requested-start<=BLOCK_SIZE-PUBLIC_SIZE?{requested,start,size:BLOCK_SIZE}:{requested,start:requested,size:PUBLIC_SIZE};
}
export function projectResearchPage(result,plan){
    const relative=plan.requested-plan.start;
    return {...result,rows:result.rows.slice(relative,relative+PUBLIC_SIZE),offset:plan.requested,page_size:PUBLIC_SIZE};
}


// Shallow pages need only a bounded prefix; deep pages use the exact native
// sort rather than reserving a heap proportional to an arbitrary user offset.
export function rankedResearchPage(values,compare,params={},bounded=true){
    const offset=Math.max(0,Math.floor(Number(params.offset)||0)),size=Number(params._page_size)===BLOCK_SIZE?BLOCK_SIZE:PUBLIC_SIZE;
    const end=offset+size;
    let total=0;
    function* counted(){for(const value of values){total++;yield value;}}
    const rows=bounded&&Number.isSafeInteger(end)&&end<=4096
        ?stableBestRows(counted(),compare,end)
        :[...counted()].sort(compare);
    return {rows:rows.slice(offset,end),total,offset,page_size:size};
}
