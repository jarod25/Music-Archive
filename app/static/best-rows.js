// Exact stable top-k selection for reducers which return only a fixed prefix.
// Keep at most k references; later equal rows never displace earlier equal rows.
export function stableBestRows(values,compare,k){
    if(!Number.isSafeInteger(k)||k<0)throw Error("Invalid ranking limit");
    if(!k)return [];
    const heap=[];
    const order=(a,b)=>(compare(a.value,b.value)||0)||(a.index-b.index);
    let index=0;
    for(const value of values){
        const position=index++;
        if(heap.length<k){
            const entry={value,index:position};
            let i=heap.length;heap.push(entry);
            while(i>0){const parent=Math.floor((i-1)/2);if(order(heap[parent],entry)>=0)break;heap[i]=heap[parent];i=parent;}
            heap[i]=entry;
        }else if(compare(value,heap[0].value)<0){
            const entry={value,index:position};
            let i=0;
            while(i*2+1<heap.length){
                let child=i*2+1;
                if(child+1<heap.length&&order(heap[child+1],heap[child])>0)child++;
                if(order(entry,heap[child])>=0)break;
                heap[i]=heap[child];i=child;
            }
            heap[i]=entry;
        }
    }
    return heap.sort(order).map(entry=>entry.value);
}
