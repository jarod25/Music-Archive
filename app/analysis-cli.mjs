import {identityResolver} from "./static/identity-resolution.js";
import {identityAudit} from "./static/spotify-identities.js";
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
    const p=h.params,c=h.playlists,normalized=h.normalized_timestamps===true;
    switch(p.kind){
        case "entity":return entityReducer(p,normalized);
        case "ranking-comparison":return rankingComparisonReducer(p,true,normalized);
        case "ranking-history":return annualRankingReducer(p,true,true,normalized,normalized,h.ordered===true&&h.ranking_stream_safe===true);
        case "multi-artists":return annualRankingReducer({...p,type:"artists"},true,true,normalized,normalized,h.ordered===true&&h.ranking_stream_safe===true);
        case "search":return searchReducer(c,p);
        case "recap":return recapReducer(p,normalized);
        case "decades":return decadesReducer(c,p,normalized);
        case "history":return h.ordered?historyReducer(c,p,normalized,normalized):null;
        case "insights":return h.ordered?insightsReducer(p,true,normalized,normalized):null;
        case "lifecycle":return h.ordered?lifecycleReducer(p,normalized,normalized):null;
        case "concentration":return concentrationReducer(p,normalized,h.ordered&&normalized);
        case "quality":return qualityReducer(c,p,normalized);
        case "collection-listening":return collectionReducer(c,p);
        case "time-machine":return timeMachineReducer(p,normalized);
        case "musical-profile":return profileReducer(p,true,normalized,true,h.ordered===true&&h.profile_stream_safe===true);
        case "archaeology":return h.ordered?archaeologyReducer(p):null;
        case "musical-chaos":return p.mode==="listening"&&h.ordered?chaosReducer(c,p):null;
        case "classifications":return p.mode!=="playlist"&&h.ordered?classificationReducer(c,p,p.research_notes,normalized):null;
        default:return null;
    }
}
async function calculate(){
    if(process.argv.includes("--ndjson")){
        const widths=new Map([["rows-v1",8],["rows-core-v1",5],["rows-album-v1",6],
            ["rows-date-uri-v1",3],["rows-date-artist-v1",3],["rows-artist-music-v1",4],
            ["rows-quality-v1",7],["rows-insights-v1",7],["identity-audit-v1",6]]);
        let header=null,reducer=null,previous=null,width=0,audit=null,auditHistory=false,identity=null;
        function accept(data){
            if(!data||typeof data!=="object"||Array.isArray(data)||typeof data.ts!=="string")throw Error("Invalid history row");
            if(header.ordered){if(previous!==null&&data.ts<previous)throw Error("Unordered history");previous=data.ts;}
            if(identity)data=identity.project(data);
            if(reducer)reducer.next(data);else header.events.push(data);
        }
        const lines=createInterface({input:process.stdin,crlfDelay:Infinity,terminal:false});
        for await(const line of lines){
            const data=JSON.parse(line);
            if(header===null){
                header=data;
                if(header.event_encoding!==undefined){
                    width=widths.get(header.event_encoding);
                    if(!width)throw Error("Unknown event encoding");
                }
                if(header.params.kind==="identity-audit"){if(header.event_encoding!=="identity-audit-v1")throw Error("Invalid identity audit encoding");audit=identityAudit();continue;}
                identity=identityResolver(header.identity_catalog);
                if(identity){header.params._identity=identity;header.playlists=identity.collections(header.playlists);}
                reducer=reducerFor(header);if(reducer)reducer.next();else header.events=[];
            }else if(audit){
                // Explicit staging: all collection evidence precedes the history.
                if(!Array.isArray(data)||data.length>256)throw Error("Invalid identity audit batch");
                for(const r of data){
                    if(!Array.isArray(r))throw Error("Invalid identity audit row");
                    if(r[0]===true&&r.length===6&&!auditHistory){
                        const [,uri,artist,album,artist_uris,album_uri]=r;audit.add({uri,artist,album,artist_uris,album_uri});
                    }else if(r[0]===false&&r.length===5){
                        const [,uri,artist,album,ms]=r;auditHistory=true;audit.observe({uri,artist,album,ms});
                    }else throw Error("Invalid identity audit row");
                }
            }else if(header.event_encoding!==undefined){
                if(!Array.isArray(data)||data.length>256)throw Error("Invalid event batch");
                for(const r of data){
                    if(!Array.isArray(r)||r.length!==width)throw Error("Invalid packed history row");
                    switch(header.event_encoding){
                        case "rows-core-v1":{const [ts,uri,title,artist,ms]=r;accept({ts,uri,title,artist,ms});break;}
                        case "rows-album-v1":{const [ts,uri,title,artist,album,ms]=r;accept({ts,uri,title,artist,album,ms});break;}
                        case "rows-date-uri-v1":{const [ts,uri,ms]=r;accept({ts,uri,ms});break;}
                        case "rows-date-artist-v1":{const [ts,artist,ms]=r;accept({ts,artist,ms});break;}
                        case "rows-artist-music-v1":{const [ts,uri,artist,ms]=r;accept({ts,uri,artist,ms});break;}
                        case "rows-quality-v1":{const [ts,uri,artist,album,ms,shuffle,platform]=r;accept({ts,uri,artist,album,ms,shuffle,platform});break;}
                        case "rows-insights-v1":{const [ts,uri,title,artist,ms,shuffle,platform]=r;accept({ts,uri,title,artist,ms,shuffle,platform});break;}
                        default:{const [ts,uri,title,artist,album,ms,shuffle,platform]=r;accept({ts,uri,title,artist,album,ms,shuffle,platform});}
                    }
                }
            }else accept(data);
        }
        if(header===null)throw Error("Missing analysis header");
        if(audit)return audit.result();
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
