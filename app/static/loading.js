// Foreground view lifecycle: only the newest refresh owns the indicator.
export function createLoadingController({show,hide,busy,schedule=setTimeout,cancel=clearTimeout,delay=160}){
    let active=null,timer=null,visible=false;
    const clear=()=>{if(timer!==null){cancel(timer);timer=null;}};
    return {
        start(ticket){
            clear();active=ticket;busy(true);
            if(!visible)timer=schedule(()=>{
                if(active!==ticket)return;
                timer=null;visible=true;show();
            },delay);
        },
        finish(ticket){
            if(active!==ticket)return;
            clear();active=null;visible=false;hide();busy(false);
        }
    };
}
