// The source order is playback-end chronology, not queue order.
export function observedOrder(pair){
    let previous=null,current=null,ambiguous=0,overlap=0,session_breaks=0;
    function flush(group){
        if(!group)return;
        ambiguous+=group.count-1;
        if(previous){
            if(previous.count!==1||group.count!==1)ambiguous++;
            else{
                const start=Date.parse(group.event.ts)-group.event.ms,end=Date.parse(previous.event.ts);
                if(start<end)overlap++;else if(start-end>30*60000)session_breaks++;else pair(previous.event,group.event);
            }
        }
        previous=group;
    }
    return {
        add(event){if(current&&current.event.ts===event.ts)current.count++;else{flush(current);current={event,count:1};}},
        finish(){flush(current);current=null;previous=null;return {ambiguous,overlap,session_breaks};}
    };
}
