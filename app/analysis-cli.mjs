import {createInterface} from "node:readline";
import {snapshotView} from "./static/snapshots.js";
import {analysis} from "./static/analytics.js";

async function readInput(){
    if(process.argv.includes("--ndjson")){
        let header=null;
        const lines=createInterface({input:process.stdin,crlfDelay:Infinity,terminal:false});
        for await(const line of lines){
            if(header===null){header=JSON.parse(line);header.events=[];}
            else header.events.push(JSON.parse(line));
        }
        if(header===null)throw Error("Missing analysis header");
        return header;
    }
    let input="";
    for await(const chunk of process.stdin)input+=chunk;
    return JSON.parse(input);
}
try{
    const {playlists,events,params,snapshots}=await readInput();
    process.stdout.write(JSON.stringify(params.kind==="snapshots"?snapshotView(snapshots,params):analysis(playlists,events,params)));
}catch{
    // Do not echo archive records, parameters, or private paths to logs.
    process.exitCode=2;
}
