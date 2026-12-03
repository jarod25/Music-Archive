// API-compatible adapter. Imported contents never go through fetch().
import {parsePlaylist,parseAlbums,parseHistory,fingerprint,stats,playlistSummary,playlistDetail} from "./local-core.js";
import {MAX_BYTES,zipEntries,extractEntry} from "./local-zip.js";
let dbPromise;
const DB_NAME="music-archive-browser";
function database(){
    if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{
        const request=indexedDB.open(DB_NAME,1);
        request.onupgradeneeded=()=>{
            const db=request.result;
            const p=db.createObjectStore("playlists",{keyPath:"id",autoIncrement:true});
            p.createIndex("name","name",{unique:true});
            db.createObjectStore("plays",{keyPath:"id"});
            db.createObjectStore("wrapped",{keyPath:"year"});
            db.createObjectStore("meta",{keyPath:"key"});
        };
        request.onerror=()=>reject(request.error);
        request.onblocked=()=>reject(Error("Close other Music Archive tabs and reload."));
        request.onsuccess=()=>{
            request.result.onversionchange=()=>{request.result.close();dbPromise=null;};
            resolve(request.result);
        };
    }).catch(err=>{dbPromise=null;throw err;});
    return dbPromise;
}
const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
const complete=tx=>new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||Error("Database transaction aborted"));tx.onerror=()=>reject(tx.error||Error("Database error"));});
async function transaction(names,mode,fn){
    const db=await database(),tx=db.transaction(names,mode),done=complete(tx);
    // Attach rejection handler immediately; errors are still propagated below.
    done.catch(()=>{});
    try{const result=await fn(tx);await done;return result;}
    catch(err){try{tx.abort();}catch{}await done.catch(()=>{});throw err;}
}
const all=name=>transaction([name],"readonly",tx=>req(tx.objectStore(name).getAll()));
const baseName=path=>path.replace(/\\/g,"/").split("/").pop();
const stem=name=>baseName(name).replace(/\.[^.]*$/,"");
async function savePlaylist(p){
    return transaction(["playlists"],"readwrite",async tx=>{
        const store=tx.objectStore("playlists"),existing=await req(store.index("name").getKey(p.name));
        if(existing!==undefined)p.id=existing;
        await req(store.put(p));
    });
}
async function saveEvents(events){
    const normalized=await fingerprint(events);
    return transaction(["plays"],"readwrite",async tx=>{
        const s=tx.objectStore("plays"),ids=new Set(await req(s.getAllKeys()));let n=0;
        for(const e of normalized){
            if(ids.has(e.id))continue;
            ids.add(e.id);s.put(e);n++;
        }
        return n;
    });
}
async function importFile(filename,body){
    const blob=body instanceof Blob?body:new Blob([body]);
    if(blob.size>MAX_BYTES)throw Error("File exceeds 150 MiB");
    const result={playlists:0,entries:0,saved_albums:0,plays:0,excluded:0,warnings:[]};let accepted=0;
    async function process(path,input){
        const name=stem(path),kind=name.toLowerCase();
        if(/\.csv$/i.test(path)){
            if(kind==="saved_albums"){
                const albums=parseAlbums(input);
                await transaction(["meta"],"readwrite",tx=>req(tx.objectStore("meta").put({key:"albums",value:albums})));
                result.saved_albums+=albums.length;
            }else{
                const p=parsePlaylist(name,input);await savePlaylist(p);
                result.entries+=p.tracks.length;if(kind!=="liked")result.playlists++;
            }
        }else if(/\.json$/i.test(path)){
            const parsed=parseHistory(input);result.plays+=await saveEvents(parsed.events);result.excluded+=parsed.excluded;
        }else throw Error("Unsupported format");
        accepted++;
    }
    if(/\.zip$/i.test(filename)){
        const entries=zipEntries(new Uint8Array(await blob.arrayBuffer()));
        for(const entry of entries){
            try{await process(entry.name,await extractEntry(entry));}
            catch(err){result.warnings.push(baseName(entry.name)+": "+err.message);}
        }
    }else await process(filename,await blob.text());
    if(!accepted)throw Error(result.warnings.join("; ")||"No supported files");
    return result;
}
export async function clearLocalData(){
    return transaction(["playlists","plays","wrapped","meta"],"readwrite",tx=>{
        for(const name of ["playlists","plays","wrapped","meta"])tx.objectStore(name).clear();
    });
}
export async function localApi(path,options={}){
    const [route,search=""]=path.split("?"),p=new URLSearchParams(search);
    if(route==="import"&&options.method==="POST")return importFile(p.get("filename")||"export.json",options.body);
    if(route==="wrapped"&&options.method==="POST"){
        const values=JSON.parse(options.body);
        for(const [y,v] of Object.entries(values))if(!/^\d{4}$/.test(y)||Number(y)<1||!Number.isInteger(v)||v<0||v>600000)throw Error("Invalid year or minutes");
        await transaction(["wrapped"],"readwrite",tx=>{for(const [year,minutes] of Object.entries(values))tx.objectStore("wrapped").put({year:Number(year),minutes});});
        return {ok:true};
    }
    if(route==="playlists")return playlistSummary(await all("playlists"));
    if(route.startsWith("playlists/")){
        const id=Number(route.split("/")[1]),playlist=await transaction(["playlists"],"readonly",tx=>req(tx.objectStore("playlists").get(id)));
        if(!playlist)throw Error("Playlist not found");
        return playlistDetail(playlist,p.get("q")||"",Math.max(1,Math.min(500,Number(p.get("limit")||100))),Math.max(0,Number(p.get("offset")||0)));
    }
    if(route==="stats"){
        const snapshot=await transaction(["plays","playlists","wrapped","meta"],"readonly",async tx=>{
            const [events,playlists,wrapped,albums]=await Promise.all([
                req(tx.objectStore("plays").getAll()),req(tx.objectStore("playlists").getAll()),
                req(tx.objectStore("wrapped").getAll()),req(tx.objectStore("meta").get("albums"))
            ]);
            return {events,playlists,wrapped,albums:albums?.value||[]};
        });
        return stats(snapshot.events,snapshot.playlists,snapshot.wrapped,snapshot.albums,Object.fromEntries(p));
    }
    throw Error("Unknown local API route");
}
