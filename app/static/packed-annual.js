// Private annual ranking counters, preserving insertion order and Number sums.
export class PackedAnnualItems {
    constructor(){this.slots=new Map();this.values=new Float64Array(0);this.ranks=null;}
    get size(){return this.slots?.size??this.ordinals.length;}
    keys(){return this.slots?this.slots.keys():this.sealedKeys();}
    *sealedKeys(){for(const id of this.ordinals)yield this.catalogRows[id].id;}
    lookup(id,ordinal){
        if(this.slots)return this.slots.get(id);
        if(ordinal===undefined)return undefined;
        let low=0,high=this.ordinals.length;
        while(low<high){const mid=low+Math.floor((high-low)/2);if(this.ordinals[mid]<ordinal)low=mid+1;else high=mid;}
        return this.ordinals[low]===ordinal?low:undefined;
    }
    // Completed years no longer need a hash table or spare counter capacity.
    // Native numeric sorting avoids a JS comparator on every ordinal pair.
    seal(catalog,catalogRows){
        if(!this.slots)return;
        const size=this.slots.size,ordinals=new Uint32Array(size);
        let sorted=true,prev=-1;
        for(const [id,slot] of this.slots){const ordinal=catalog.get(id).ordinal;ordinals[slot]=ordinal;if(ordinal<prev)sorted=false;prev=ordinal;}
        if(sorted){this.ordinals=ordinals;this.values=this.values.length===size*2?this.values:this.values.slice(0,size*2);}
        else{
            ordinals.sort();
            const values=new Float64Array(size*2);
            for(let i=0;i<size;i++){const slot=this.slots.get(catalogRows[ordinals[i]].id);values[i*2]=this.values[slot*2];values[i*2+1]=this.values[slot*2+1];}
            this.ordinals=ordinals;this.values=values;
        }
        this.slots=null;this.catalogRows=catalogRows;
    }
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
        const rows=this.slots?Array.from(this.slots.keys(),id=>catalog.get(id)):Array.from(this.ordinals,id=>this.catalogRows[id]);
        const order=rows.map((_,i)=>i),values=this.values,m=metric==="ms"?0:1;
        order.sort((a,b)=>values[b*2+m]-values[a*2+m]||compare(rows[a].name,rows[b].name)||compare(rows[a].id,rows[b].id));
        const ranks=this.ranks=new Uint32Array(rows.length);
        for(let i=0;i<order.length;i++){
            const slot=order[i];ranks[slot]=i+1;
            if(i<limit)candidates.add(rows[slot].id);
        }
    }
}
