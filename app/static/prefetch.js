// Scheduling is independent of analytics so it can be tested without a browser.
// The worker owns the only archive. Each speculative reducer is cooperatively
// advanced and either promoted to an identical foreground read or discarded
// before unrelated foreground work, including every mutation.
export function prefetchQueue(createTask,{defer=fn=>setTimeout(fn,0),cancel=clearTimeout,key=path=>path}={}){
    let generation=0,timer=null,task=null,activeKey=null,paths=[];
    function stop(){
        generation++;
        const oldTimer=timer,oldTask=task;
        // Detach state before invoking any callback. Speculation cleanup must
        // never throw into a foreground request or leave a stale active task.
        timer=null;task=null;activeKey=null;paths=[];
        if(oldTimer!==null)try{cancel(oldTimer);}catch{}
        try{oldTask?.close();}catch{}
    }
    function take(path){
        // No active task means there is nothing to canonicalize or promote.
        if(task){
            let requested;
            try{requested=key(path);}catch{stop();return null;}
            if(requested!==null&&requested!==undefined&&requested===activeKey){
                const owned=task;task=null;
                stop(); // Cancel queued timers and other paths without closing owned task.
                return owned;
            }
        }
        stop();return null;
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
                    const path=paths.shift();
                    activeKey=key(path);task=createTask(path);
                }
                if(task&&task.step()){
                    const complete=task;task=null;activeKey=null;
                    try{complete.close();}catch{}
                }
                if(task||paths.length)timer=defer(tick);
            }catch{stop();} // speculation must never cause a visible request failure
        }
        if(paths.length)timer=defer(tick);
    }
    return {start,stop,take};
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
