// Scheduling is independent of analytics so it can be tested without a browser.
// The worker owns the only archive. Each speculative reducer is cooperatively
// advanced and discarded before any foreground work, including a mutation.
export function prefetchQueue(createTask,{defer=fn=>setTimeout(fn,0),cancel=clearTimeout}={}){
    let generation=0,timer=null,task=null,paths=[];
    function stop(){
        generation++;
        if(timer!==null){cancel(timer);timer=null;}
        task?.close();task=null;paths=[];
    }
    function start(next){
        stop();
        paths=[...new Set(next)].slice(0,3);
        const ticket=generation;
        function tick(){
            if(ticket!==generation)return;
            timer=null;
            try{
                if(!task){
                    if(!paths.length)return;
                    task=createTask(paths.shift());
                }
                if(task&&task.step()){task.close();task=null;}
                if(task||paths.length)timer=defer(tick);
            }catch{stop();} // speculation must never cause a visible request failure
        }
        if(paths.length)timer=defer(tick);
    }
    return {start,stop};
}
export function incrementalTask(reducer,iterable,complete,{ordered=false,now=()=>performance.now(),budget=6,batch=2048}={}){
    let input=iterable[Symbol.iterator](),previous=null,closed=false;
    reducer.next();
    function close(){
        if(closed)return;
        closed=true;reducer.return();input.return?.();input=null;reducer=null;
    }
    return {
        close,
        step(){
            if(closed)return true;
            const deadline=now()+budget;
            for(let i=0;i<batch;i++){
                const next=input.next();
                if(next.done){const result=reducer.next(null);if(result.done)complete(result.value);return true;}
                // A sorted index may already exist; otherwise only use insertion
                // order if it is actually chronological. Never sort speculatively.
                const event=next.value;
                if(ordered&&previous!==null&&event.ts<previous)return true;
                previous=event.ts;
                if(reducer.next(event).done)return true;
                if((i&63)===63&&now()>=deadline)break;
            }
            return false;
        }
    };
}
