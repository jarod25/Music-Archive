// Private annual ranking counters, preserving insertion order and Number sums.
export class PackedAnnualItems {
    constructor(){this.slots=new Map();this.values=new Float64Array(0);this.ranks=null;}
    get size(){return this.slots.size;}
    keys(){return this.slots.keys();}
    add(id,ms){
        let slot=this.slots.get(id);
        if(slot===undefined){
            slot=this.slots.size;
            const index=slot*2;
            if(index>=this.values.length){
                const values=new Float64Array(Math.max(32,this.values.length*2));
                values.set(this.values);this.values=values;
            }
            this.slots.set(id,slot);
        }
        this.values[slot*2]+=ms;
        this.values[slot*2+1]++;
    }
    rank(metric,catalog,compare,limit,candidates){
        // Map insertion order equals the slot order. Temporary arrays cover
        // just one year; no per-identity rank objects survive finalization.
        const ids=[...this.slots.keys()],order=ids.map((_,i)=>i),values=this.values;
        const m=metric==="ms"?0:1;
        order.sort((a,b)=>values[b*2+m]-values[a*2+m]||compare(catalog.get(ids[a]).name,catalog.get(ids[b]).name)||compare(ids[a],ids[b]));
        const ranks=this.ranks=new Uint32Array(ids.length);
        for(let i=0;i<order.length;i++){
            const slot=order[i];ranks[slot]=i+1;
            if(i<limit)candidates.add(ids[slot]);
        }
    }
}
