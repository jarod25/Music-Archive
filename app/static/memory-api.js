import {buildIdentityWire,identityResolver,IDENTITY_KINDS} from "./identity-resolution.js";
import {validateWrappedDetails} from "./wrapped.js";
import {emptyNotes,validateNotes,mergeClassificationCsv,NOTE_BYTES} from "./research-notes.js";
import {captureSnapshot,snapshotView} from "./snapshots.js";
import {validatePlaylistLabel} from "./playlist-name.js";
// Development demo: imported contents exist only in this worker's memory.
import {parsePlaylist,parseAlbums,collectHistory,metadataPool,statsForMetrics,playlistSummary,playlistDetail,playlistGrowth,importBudget,libraryCounts} from "./local-core.js";
import {analysis,listeningJournal,insightsReducer,historyReducer} from "./analytics.js";
import {qualityReducer,chronologicalView} from "./research.js";
import {concentrationReducer} from "./concentration.js";
import {incrementalTask} from "./prefetch.js";
import {makeBackup,makeCompressedBackup,validateBackup} from "./backup.js";
import {researchBlock,projectResearchPage} from "./research-paging.js";
import {boundedCache} from "./bounded-cache.js";
import {CompactEventStore,sortJournalRows} from "./event-store.js";
import {MAX_BYTES,zipEntries,zipLookahead} from "./local-zip.js";
let playlists=new Map(),events=new CompactEventStore(),wrapped=new Map(),albums=[],nextId=1;
let demoActive=false,orderedIndex=null,orderKind=null,notes=emptyNotes(),librarySummary=null;
// Only four scalar counts, not a second archive or a retained URI set.
// Cache only monthly growth arrays, not full playlists or search matches.
const growthCache=boundedCache(16,1024*1024);
const collectionSummaryCache=boundedCache(1,2*1024*1024);
// Search pages retain at most a small number of bounded blocks. Labels are
// projected from the current playlist, never from a potentially stale block.
const playlistSearchCache=boundedCache(8,2*1024*1024);
let identityCache;
function currentIdentity(){if(identityCache===undefined)identityCache=identityResolver(buildIdentityWire(playlists.values(),notes.artist_aliases));return identityCache;}
function invalidateLibrary(){identityCache=undefined;librarySummary=null;growthCache.clear();playlistSearchCache.clear();collectionSummaryCache.clear();}
function currentLibrary(){return librarySummary??=libraryCounts(playlists.values());}
// At most four time-zone summaries; never retain an extra history index.
const historySummaries=new Map();
function invalidateOrder(){orderedIndex=null;orderKind=null;}
function invalidateHistory(){invalidateOrder();historySummaries.clear();}
function historySummary(tz){const v=historySummaries.get(tz);if(v){historySummaries.delete(tz);historySummaries.set(tz,v);}return v??null;}
function rememberSummary(tz,v){
    historySummaries.delete(tz);
    historySummaries.set(tz,{history_start:v.history_start,history_end:v.history_end,available_years:[...v.available_years]});
    if(historySummaries.size>4)historySummaries.delete(historySummaries.keys().next().value);
}
function historyOrder(kind){
    // Already ordered imports need neither a reference array nor a sort.
    if(kind==="chronology"&&events.chronological)return chronologicalView(events.values());
    if(orderKind===kind&&orderedIndex)return kind==="chronology"?chronologicalView(orderedIndex):orderedIndex;
    invalidateOrder();
    const rows=[...events.values()];
    if(kind==="journal")sortJournalRows(rows,events.chronological);
    else rows.sort((a,b)=>a.ts<b.ts?-1:a.ts>b.ts?1:0);
    orderedIndex=rows;orderKind=kind;return kind==="chronology"?chronologicalView(rows):rows;
}
const versions=new Map(),wrappedDetails=new Map();
const cache=boundedCache();let pool=metadataPool();
// Only successful history members are remembered, in session memory only.
// Exact byte identity uses the full digest, not a filename, CRC or file size.
// Cap both hashing input size and the number of retained summaries.
const recentHistory=new Map(),RECENT_HISTORY_LIMIT=256,RECENT_HISTORY_BYTES=16*1024*1024;
async function historyMemberKey(bytes){
    if(bytes.byteLength>RECENT_HISTORY_BYTES)return null;
    return String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
}
function rememberHistory(key,summary){
    if(key===null)return;
    recentHistory.delete(key);recentHistory.set(key,summary);
    if(recentHistory.size>RECENT_HISTORY_LIMIT)recentHistory.delete(recentHistory.keys().next().value);
}
const snapshot=()=>({playlists:[...playlists.values()],events:events.values(),wrapped:[...wrapped.values()],albums,...(wrappedDetails.size?{wrapped_details:[...wrappedDetails.values()]}:{}),...(notes.eras.length||notes.reviews.length||notes.classifications.length||notes.artist_aliases?.length?{research_notes:notes}:{}),snapshots:[...versions].map(([playlist_id,versions])=>({playlist_id,versions}))});
export function clearMemory(){recentHistory.clear();notes=emptyNotes();invalidateHistory();pool.clear();playlists.clear();invalidateLibrary();versions.clear();events.clear();wrapped.clear();wrappedDetails.clear();albums=[];nextId=1;demoActive=false;cache.clear();}
async function importFile(filename,body,report){
    const blob=body instanceof Blob?body:new Blob([body]);
    if(blob.size>MAX_BYTES)throw Error("File exceeds 150 MiB");
    const result={playlists:0,entries:0,saved_albums:0,plays:0,excluded:0,duplicates:0,warnings:[]};let accepted=0;
    // Use one stable resource budget for this entire import; no mid-file
    // batch boundary changes or changes to progress and commit semantics.
    const budget=importBudget(globalThis.navigator);
    const basename=p=>p.replace(/\\/g,"/").split("/").pop();
    async function process(path,bytes,entry,totalEntries){
        const name=basename(path).replace(/\.[^.]*$/,"");
        if(/\.csv$/i.test(path)){
            const input=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
            if(name.toLowerCase()==="saved_albums"){albums=parseAlbums(input);result.saved_albums+=albums.length;}
            else {
                const p=parsePlaylist(name,input),old=playlists.get(p.name);
                p.id=old?.id??nextId++;if(old?.display_name)p.display_name=old.display_name;
                const history=versions.get(p.id)||[];
                if(old&&!history.length)captureSnapshot(history,old.tracks,null);
                captureSnapshot(history,p.tracks);versions.set(p.id,history);playlists.set(p.name,p);invalidateLibrary();
                result.entries+=p.tracks.length;if(name.toLowerCase()!=="liked")result.playlists++;
            }
        }else if(/\.json$/i.test(path)){
            const key=await historyMemberKey(bytes),seen=key===null?null:recentHistory.get(key);
            const progress=p=>report({...p,entry,totalEntries,name:basename(path)});
            if(seen){
                // History is append-only until clear/restore (which reset this
                // index). A byte-identical member cannot add or enrich a row.
                const total=seen.eligible+seen.excluded;
                progress({stage:"history",done:0,total});
                if(total)progress({stage:"history",done:total,total});
                result.duplicates+=seen.eligible;result.excluded+=seen.excluded;
                rememberHistory(key,seen);
                accepted++;
                return; // No mutation: keep demanded analytics cached.
            }
            const input=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
            const parsed=await collectHistory(input,events,progress,pool.intern,budget.nativeLimit,true,true,{compactRows:true,batchSize:budget.batchSize});
            if(parsed.staged.size){invalidateHistory();events.commitStaged(parsed.staged,progress);}
            for(const [id,platform] of parsed.enriched)events.getPacked(id).platform=platform;
            result.plays+=parsed.staged.size;result.excluded+=parsed.excluded;result.duplicates+=parsed.duplicates;
            rememberHistory(key,{eligible:parsed.staged.size+parsed.duplicates,excluded:parsed.excluded});
            // Byte-different files may normalize to exactly the same events.
            // Preserve completed analytics when neither rows nor metadata changed.
            if(!parsed.staged.size&&!parsed.enriched.size){accepted++;return;}
        }else throw Error("Unsupported format");
        accepted++;cache.clear();
    }
    if(/\.zip$/i.test(filename)){
        const entries=zipEntries(new Uint8Array(await blob.arrayBuffer())),reader=zipLookahead(entries,{enabled:budget.zipAhead});
        for(const [i,entry] of entries.entries()){
            report({stage:"entry",entry:i+1,totalEntries:entries.length,name:basename(entry.name)});
            try{await process(entry.name,await reader.take(i),i+1,entries.length);}catch(e){result.warnings.push(basename(entry.name)+": "+e.message);}
        }
    }else {
        report({stage:"entry",entry:1,totalEntries:1,name:basename(filename)});
        await process(filename,new Uint8Array(await blob.arrayBuffer()),1,1);
    }
    if(!accepted)throw Error(result.warnings.join("; ")||"No supported files");
    return result;
}
const cached=(path,fn)=>cache.getOrCompute(path,fn);
function analysisKey(p){
    p.delete("_page_size");
    const kind=p.get("kind"),year=p.get("year"),tz=p.get("tz");
    // Only journal queries that need a scan benefit from block caching.
    // UTC range-only and unfiltered queries already read a page directly.
    const journalScan=!!p.get("q")||!!(tz&&tz!=="UTC"&&((year&&year!=="all")||p.get("since")||p.get("until")));
    const plan=kind==="journal"&&!journalScan?null:researchBlock(kind,p.get("offset"));
    if(plan){p.set("offset",String(plan.start));p.set("_page_size",String(plan.size));}
    p.sort();
    return {key:"analysis?"+p.toString(),plan,params:Object.fromEntries(p)};
}
// Share the exact cache key, including internal block pagination, with promotion.
export function warmKey(path){
    if(typeof path!=="string"||path.length>1000||!path.startsWith("analysis?"))return null;
    return analysisKey(new URLSearchParams(path.slice(9))).key;
}
// Warm only a small, explicit allowlist. No second event store, no speculative
// sorting, no mutation or persistence. More expensive maps are capped at 250k
// events; quality is lightweight and can warm up through 5M events.
// Resource hints are advisory, not measurements of available heap.
// Demanded analyses remain unrestricted by these speculative limits.
export function warmBudget(hints={}){
    const {batchSize}=importBudget(hints);
    if(batchSize===128||(Number.isFinite(hints.deviceMemory)&&hints.deviceMemory>0&&hints.deviceMemory<=2))
        return {qualityEvents:0,qualityEntries:0,otherEvents:0,batch:0,budget:0};
    if(batchSize===256)return {qualityEvents:1000000,qualityEntries:20000,otherEvents:100000,batch:512,budget:3};
    return {qualityEvents:5000000,qualityEntries:50000,otherEvents:250000,batch:2048,budget:6};
}
export function createWarmTask(path,hints={}){
    if(typeof path!=="string"||path.length>1000||!path.startsWith("analysis?")||!cache.hasRoom()||!events.size)return null;
    const limits=warmBudget(hints);
    if(!limits.otherEvents)return null;
    const p=new URLSearchParams(path.slice(9)),{key,params}=analysisKey(p);
    if(cache.has(key))return null;
    let reducer,ordered=false;
    const kind=params.kind;
    const identity=IDENTITY_KINDS.has(kind)?currentIdentity():null;
    if(identity)params._identity=identity;
    if(kind==="quality"){
        if(events.size>limits.qualityEvents)return null;
        let entries=0;for(const collection of playlists.values()){entries+=collection.tracks.length;if(entries>limits.qualityEntries)return null;}
        reducer=qualityReducer([...playlists.values()],params,true);
    }else{
        if(events.size>limits.otherEvents)return null;
        if(kind==="concentration")reducer=concentrationReducer(params,true);
        else if(kind==="insights"){reducer=insightsReducer(params,true,true);ordered=true;}
        else if(kind==="history"&&!params.id){reducer=historyReducer([],params,true);ordered=true;}
        else return null;
    }
    const indexed=ordered&&orderKind==="chronology"&&orderedIndex;
    // The store already knows whether insertion order can satisfy a chronological
    // reducer. Do not allocate reducer state or scan a doomed prefix when an
    // out-of-order append has invalidated that guarantee. Foreground can sort.
    if(ordered&&!indexed&&!events.chronological)return null;
    const raw=indexed||events.values(),input=identity?identity.events(raw):raw;
    return incrementalTask(reducer,input,result=>cache.storeIfRoom(key,result),{ordered,batch:limits.batch,budget:limits.budget});
}
export async function memoryApi(path,options={},report=()=>{}){
    const [route,search=""]=path.split("?"),p=new URLSearchParams(search);
    if(route==="demo"&&options.method==="POST"){
        if(playlists.size||events.size||wrapped.size||wrappedDetails.size||albums.length||notes.eras.length||notes.reviews.length||notes.classifications.length||notes.artist_aliases?.length)throw Error("Clear the current session before loading demo data.");
        const names=["Northern Signals","Juniper Echo","Static Hours","Glass Horizon","Copper Pines","Midnight Atlas"],records=[];
        for(let y=2022;y<=2024;y++)for(let m=0;m<12;m++)for(let i=0;i<60;i++){
            const artist=(i+y+m*2)%names.length,track=(i*7+m+y)%48;
            records.push({ts:new Date(Date.UTC(y,m,1+i%27,7+i%15,(i*13)%60)).toISOString(),ms_played:60000+(i*17000)%210000,master_metadata_track_name:"Demo song "+(track+1),master_metadata_album_artist_name:names[artist],master_metadata_album_album_name:"Demo album "+(artist+1),spotify_track_uri:"spotify:track:demo"+artist+"-"+track,platform:["android","windows","ios","web_player",null][i%5],shuffle:i%5===0?null:i%2===0,skipped:i%11===0,conn_country:i%4===0?"JP":"FR"});
        }
        const parsed=await collectHistory(JSON.stringify(records),events);
        const csv=["Track URI,Track Name,Artist Name(s),Album Name,Duration (ms),Added At",...Array.from({length:24},(_,i)=>"spotify:track:demo"+i%6+"-"+i+",Demo song "+(i+1)+","+names[i%6]+",Demo album "+(i%6+1)+",180000,2024-01-01T00:00:00Z")].join("\n");
        const p=parsePlaylist("demo_collection",csv);p.id=nextId++;
        const history=[];captureSnapshot(history,p.tracks.slice(0,18),"2023-12-31T12:00:00.000Z");captureSnapshot(history,p.tracks,"2024-12-31T12:00:00.000Z");versions.set(p.id,history);
        playlists.set(p.name,p);invalidateLibrary();invalidateHistory();for(const [id,e] of parsed.staged)events.setPacked(id,e);demoActive=true;cache.clear();return {ok:true};
    }
    if(route==="import"&&options.method==="POST"&&demoActive)throw Error("Clear the demo session before importing personal data.");
    if(route==="import"&&options.method==="POST")return importFile(p.get("filename")||"export.json",options.body,report);
    if(route==="wrapped"&&options.method==="POST"){
        if(demoActive)throw Error("Clear the demo session before importing personal data.");
        const values=JSON.parse(options.body);
        if(!values||typeof values!=="object"||Array.isArray(values))throw Error("Invalid year or minutes");
        for(const [y,v] of Object.entries(values))if(!/^\d{4}$/.test(y)||Number(y)<1||!Number.isInteger(v)||v<0||v>600000)throw Error("Invalid year or minutes");
        for(const [year,minutes] of Object.entries(values))wrapped.set(Number(year),{year:Number(year),minutes});
        cache.clear();return {ok:true};
    }
    if(route==="wrapped")return [...wrapped.values()];
    if(route==="research-notes/classifications-csv"&&options.method==="POST"){
        if(demoActive)throw Error("Clear the demo session before importing personal data.");
        if(!(options.body instanceof Blob)||options.body.size>NOTE_BYTES)throw Error("Invalid classification CSV. Expected unique identity, dimension, label and source records.");
        let raw;try{raw=new TextDecoder("utf-8",{fatal:true}).decode(await options.body.arrayBuffer());}
        catch{throw Error("Invalid classification CSV. Expected unique identity, dimension, label and source records.");}
        const {notes:next,...summary}=mergeClassificationCsv(notes,raw);
        notes=next;cache.clear();return summary;
    }
    if(route==="artist-aliases"&&options.method==="POST"){
        if(demoActive)throw Error("Clear the demo session before importing personal data.");
        if(typeof options.body!=="string"||new TextEncoder().encode(options.body).length>1024*1024)throw Error("Invalid research annotations.");
        const data=JSON.parse(options.body);
        if(!data||Object.keys(data).length!==1||!Array.isArray(data.artist_aliases))throw Error("Invalid research annotations.");
        notes=validateNotes({...notes,artist_aliases:data.artist_aliases});identityCache=undefined;cache.clear();return {ok:true};
    }
    if(route==="research-notes"&&options.method==="POST"){
        if(demoActive)throw Error("Clear the demo session before importing personal data.");
        if(typeof options.body!=="string"||new TextEncoder().encode(options.body).length>NOTE_BYTES)throw Error("Invalid research annotations.");
        notes=validateNotes(JSON.parse(options.body));identityCache=undefined;cache.clear();return {ok:true};
    }
    if(route==="research-notes")return notes;
    if(route==="wrapped-details"&&options.method==="POST"){
        if(demoActive)throw Error("Clear the demo session before importing personal data.");
        const v=validateWrappedDetails(JSON.parse(options.body));wrappedDetails.set(v.year,v);cache.clear();return {ok:true};
    }
    if(route==="wrapped-details")return [...wrappedDetails.values()].sort((a,b)=>a.year-b.year);
    if(route==="playlists")return collectionSummaryCache.getOrCompute("summary",()=>playlistSummary([...playlists.values()]));
    if(/^playlists\/\d+\/label$/.test(route)&&options.method==="POST"){
        const id=Number(route.split("/")[1]),p=[...playlists.values()].find(x=>x.id===id);
        if(!p)throw Error("Playlist not found");
        const label=validatePlaylistLabel(JSON.parse(options.body).label);
        if(label)p.display_name=label;else delete p.display_name;
        collectionSummaryCache.clear();cache.clear();return {ok:true};
    }
    if(/^playlists\/\d+\/snapshots$/.test(route)){
        const id=Number(route.split("/")[1]);if(![...playlists.values()].some(p=>p.id===id))throw Error("Playlist not found");
        return cached(path,()=>snapshotView(versions.get(id)||[],Object.fromEntries(p)));
    }
    if(route.startsWith("playlists/")){
        const id=Number(route.split("/")[1]),playlist=[...playlists.values()].find(x=>x.id===id);
        if(!playlist)throw Error("Playlist not found");
        const growth=growthCache.getOrCompute(id,()=>playlistGrowth(playlist));
        const q=p.get("q")||"",limit=Math.max(1,Math.min(500,Number(p.get("limit")||100))),offset=Math.max(0,Number(p.get("offset")||0));
        if(q&&q.length<=500&&Number.isSafeInteger(limit)&&Number.isSafeInteger(offset)&&offset<=Number.MAX_SAFE_INTEGER-500){
            const start=Math.floor(offset/500)*500;
            if(offset-start+limit<=500){
                const key=JSON.stringify([id,q.toLowerCase(),start]);
                const block=playlistSearchCache.getOrCompute(key,()=>{
                    const {tracks,total}=playlistDetail(playlist,q,500,start,growth);
                    return {tracks,total};
                });
                return {playlist:{id:playlist.id,name:playlist.name,display_name:playlist.display_name||null},tracks:block.tracks.slice(offset-start,offset-start+limit),total:block.total,growth};
            }
        }
        return playlistDetail(playlist,q,limit,offset,growth);
    }
    if(route==="stats"){
        const params=Object.fromEntries(p),metric=params.metric??"ms";
        if(!["ms","plays"].includes(metric))throw Error("Invalid metric");
        // Both ranking metrics are computed from the same aggregates. Only
        // small top lists and common output are cached, never identity maps.
        const scope={year:params.year??"all",tz:params.tz??"UTC",until:params.until??"",since:params.since??""};
        const results=cached("stats?"+new URLSearchParams(scope).toString(),()=>{
            const result=statsForMetrics(events.values(),[],[...wrapped.values()],albums,scope,true,true,currentLibrary(),historySummary(scope.tz),events.chronological,true,currentIdentity());
            rememberSummary(scope.tz,result.ms);
            return result;
        });
        return results[metric];
    }
    if(route==="analysis"){
        // Internal page size is assigned by the cache plan; query order is canonical.
        const {key,plan,params}=analysisKey(p);
        const result=cached(key,()=>{
        const kind=p.get("kind"),needsLibrary=["identity-audit","library","compare","similar","history","search","decades","quality","collection-listening","genealogy","track-candidates","musical-chaos","playlist-diversity"].includes(kind)||kind==="classifications"&&p.get("mode")==="playlist";
        const needsHistory=["identity-audit","history","entity","ranking-comparison","ranking-history","search","recap","decades","insights","journal","multi-artists","quality","collection-listening","archaeology","time-machine","musical-profile","lifecycle","concentration"].includes(kind)||kind==="musical-chaos"&&p.get("mode")==="listening"||kind==="classifications"&&p.get("mode")!=="playlist";
        if(kind==="journal"){
            return listeningJournal(historyOrder("journal"),params,true,true);
        }
        const needsChronology=["history","insights","archaeology","lifecycle","musical-profile"].includes(kind)||kind==="musical-chaos"&&p.get("mode")==="listening"||kind==="classifications"&&p.get("mode")!=="playlist";
        let collections=[];
        if(kind==="history"){
            if(params.id)for(const collection of playlists.values())if(String(collection.id)===String(params.id)){collections=[collection];break;}
        }else if(needsLibrary)collections=[...playlists.values()];
        const identity=IDENTITY_KINDS.has(kind)?currentIdentity():null;
        let rows=needsHistory?(needsChronology?historyOrder("chronology"):events.values()):[];
        if(identity){
            params._identity=identity;
            if(collections.length)collections=identity.collections(collections);
            if(needsHistory){rows=identity.events(rows);if(needsChronology)rows=chronologicalView(rows);}
        }
        return analysis(collections,rows,params,notes,true);
        });
        return plan?projectResearchPage(result,plan):result;
    }
    if(route==="backup"&&demoActive)throw Error("Demo data cannot be saved as a personal backup.");
    if(route==="backup")return p.get("format")==="gzip"?makeCompressedBackup(snapshot()):makeBackup(snapshot());
    if(route==="restore"&&options.method==="POST"){
        const restoredPool=metadataPool(),s=await validateBackup(options.body,{asMap:true,intern:restoredPool.intern,eventStore:new CompactEventStore()});
        clearMemory();pool=restoredPool;events=s.events;notes=s.research_notes||emptyNotes();
        for(const x of s.playlists){playlists.set(x.name,x);nextId=Math.max(nextId,x.id+1);}
        for(const w of s.wrapped)wrapped.set(w.year,w);for(const w of s.wrapped_details||[])wrappedDetails.set(w.year,w);albums=s.albums;for(const h of s.snapshots||[])versions.set(h.playlist_id,h.versions);
        return {ok:true};
    }
    throw Error("Unknown local API route");
}
