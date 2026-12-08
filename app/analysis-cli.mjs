import {createInterface} from "node:readline";
import {snapshotView} from "./static/snapshots.js";
import {analysis,historyReducer,insightsReducer,entityReducer,rankingComparisonReducer,annualRankingReducer} from "./static/analytics.js";
import {searchReducer,recapReducer,decadesReducer} from "./static/extras.js";
import {lifecycleReducer} from "./static/lifecycle.js";
import {concentrationReducer} from "./static/concentration.js";
import {qualityReducer,collectionReducer,archaeologyReducer,timeMachineReducer} from "./static/research.js";
import {profileReducer,chaosReducer} from "./static/musical-profile.js";
import {classificationReducer} from "./static/classifications.js";

function reducerFor(h){
    const p=h.params,c=h.playlists;
    switch(p.kind){
        case "entity":return entityReducer(p);
        case "ranking-comparison":return rankingComparisonReducer(p);
        case "ranking-history":return annualRankingReducer(p);
        case "multi-artists":return annualRankingReducer({...p,type:"artists"});
        case "search":return searchReducer(c,p);
        case "recap":return recapReducer(p);
        case "decades":return decadesReducer(c,p);
        case "history":return h.ordered?historyReducer(c,p):null;
        case "insights":return h.ordered?insightsReducer(p):null;
        case "lifecycle":return h.ordered?lifecycleReducer(p):null;
        case "concentration":return concentrationReducer(p);
        case "quality":return qualityReducer(c,p);
        case "collection-listening":return collectionReducer(c,p);
        case "time-machine":return timeMachineReducer(p);
        case "musical-profile":return profileReducer(p);
        case "archaeology":return h.ordered?archaeologyReducer(p):null;
        case "musical-chaos":return p.mode==="listening"&&h.ordered?chaosReducer(c,p):null;
        case "classifications":return p.mode!=="playlist"&&h.ordered?classificationReducer(c,p,p.research_notes):null;
        default:return null;
    }
}
async function calculate(){
    if(process.argv.includes("--ndjson")){
        let header=null,reducer=null,previous=null;
        function accept(data){
            if(!data||typeof data!=="object"||Array.isArray(data)||typeof data.ts!=="string")throw Error("Invalid history row");
            if(header.ordered){if(previous!==null&&data.ts<previous)throw Error("Unordered history");previous=data.ts;}
            if(reducer)reducer.next(data);else header.events.push(data);
        }
        const lines=createInterface({input:process.stdin,crlfDelay:Infinity,terminal:false});
        for await(const line of lines){
            const data=JSON.parse(line);
            if(header===null){
                header=data;
                if(header.event_encoding!==undefined&&!["rows-v1","rows-core-v1","rows-album-v1"].includes(header.event_encoding))throw Error("Unknown event encoding");
                reducer=reducerFor(header);if(reducer)reducer.next();else header.events=[];
            }else if(header.event_encoding!==undefined){
                const core=header.event_encoding==="rows-core-v1",album=header.event_encoding==="rows-album-v1";
                if(!Array.isArray(data)||data.length>256)throw Error("Invalid event batch");
                for(const r of data){
                    if(!Array.isArray(r)||r.length!==(core?5:album?6:8))throw Error("Invalid packed history row");
                    if(core){const [ts,uri,title,artist,ms]=r;accept({ts,uri,title,artist,ms});}
                    else if(album){const [ts,uri,title,artist,album,ms]=r;accept({ts,uri,title,artist,album,ms});}
                    else{const [ts,uri,title,artist,album,ms,shuffle,platform]=r;accept({ts,uri,title,artist,album,ms,shuffle,platform});}
                }
            }else accept(data);
        }
        if(header===null)throw Error("Missing analysis header");
        if(reducer)return reducer.next(null).value;
        return header.params.kind==="snapshots"?snapshotView(header.snapshots,header.params,true,header.params._page_size):analysis(header.playlists,header.events,header.params,header.params.research_notes);
    }
    let input="";
    for await(const chunk of process.stdin)input+=chunk;
    const {playlists,events,params,snapshots}=JSON.parse(input);
    return params.kind==="snapshots"?snapshotView(snapshots,params):analysis(playlists,events,params,params.research_notes);
}
try{process.stdout.write(JSON.stringify(await calculate()));}
catch{process.exitCode=2;}
