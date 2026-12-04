import {validatePlaylistLabel} from "./playlist-name.js";
// Development demo: imported contents exist only in this worker's memory.
import {parsePlaylist,parseAlbums,parseHistory,fingerprint,stats,playlistSummary,playlistDetail} from "./local-core.js";
import {analysis} from "./analytics.js";
import {makeBackup,validateBackup} from "./backup.js";
import {MAX_BYTES,zipEntries,extractEntry} from "./local-zip.js";
let playlists=new Map(),events=new Map(),wrapped=new Map(),albums=[],nextId=1;
const cache=new Map();
const snapshot=()=>({playlists:[...playlists.values()],events:[...events.values()],wrapped:[...wrapped.values()],albums});
export function clearMemory(){playlists.clear();events.clear();wrapped.clear();albums=[];nextId=1;cache.clear();}
async function importFile(filename,body){
    const blob=body instanceof Blob?body:new Blob([body]);
    if(blob.size>MAX_BYTES)throw Error("File exceeds 150 MiB");
    const result={playlists:0,entries:0,saved_albums:0,plays:0,excluded:0,warnings:[]};let accepted=0;
    const basename=p=>p.replace(/\\/g,"/").split("/").pop();
    async function process(path,input){
        const name=basename(path).replace(/\.[^.]*$/,"");
        if(/\.csv$/i.test(path)){
            if(name.toLowerCase()==="saved_albums"){albums=parseAlbums(input);result.saved_albums+=albums.length;}
            else {
                const p=parsePlaylist(name,input),old=playlists.get(p.name);
                p.id=old?.id??nextId++;if(old?.display_name)p.display_name=old.display_name;playlists.set(p.name,p);
                result.entries+=p.tracks.length;if(name.toLowerCase()!=="liked")result.playlists++;
            }
        }else if(/\.json$/i.test(path)){
            const parsed=parseHistory(input);
            for(const e of await fingerprint(parsed.events))if(!events.has(e.id)){events.set(e.id,e);result.plays++;}
            result.excluded+=parsed.excluded;
        }else throw Error("Unsupported format");
        accepted++;cache.clear();
    }
    if(/\.zip$/i.test(filename)){
        for(const entry of zipEntries(new Uint8Array(await blob.arrayBuffer()))){
            try{await process(entry.name,await extractEntry(entry));}catch(e){result.warnings.push(basename(entry.name)+": "+e.message);}
        }
    }else await process(filename,await blob.text());
    if(!accepted)throw Error(result.warnings.join("; ")||"No supported files");
    return result;
}
function cached(path,fn){
    if(cache.has(path))return cache.get(path);
    const value=fn();cache.set(path,value);while(cache.size>6)cache.delete(cache.keys().next().value);return value;
}
export async function memoryApi(path,options={}){
    const [route,search=""]=path.split("?"),p=new URLSearchParams(search);
    if(route==="import"&&options.method==="POST")return importFile(p.get("filename")||"export.json",options.body);
    if(route==="wrapped"&&options.method==="POST"){
        const values=JSON.parse(options.body);
        for(const [y,v] of Object.entries(values))if(!/^\d{4}$/.test(y)||Number(y)<1||!Number.isInteger(v)||v<0||v>600000)throw Error("Invalid year or minutes");
        for(const [year,minutes] of Object.entries(values))wrapped.set(Number(year),{year:Number(year),minutes});
        cache.clear();return {ok:true};
    }
    if(route==="wrapped")return [...wrapped.values()];
    if(route==="playlists")return cached(path,()=>playlistSummary([...playlists.values()]));
    if(/^playlists\/\d+\/label$/.test(route)&&options.method==="POST"){
        const id=Number(route.split("/")[1]),p=[...playlists.values()].find(x=>x.id===id);
        if(!p)throw Error("Playlist not found");
        const label=validatePlaylistLabel(JSON.parse(options.body).label);
        if(label)p.display_name=label;else delete p.display_name;
        cache.clear();return {ok:true};
    }
    if(route.startsWith("playlists/")){
        const id=Number(route.split("/")[1]),playlist=[...playlists.values()].find(x=>x.id===id);
        if(!playlist)throw Error("Playlist not found");
        return playlistDetail(playlist,p.get("q")||"",Math.max(1,Math.min(500,Number(p.get("limit")||100))),Math.max(0,Number(p.get("offset")||0)));
    }
    if(route==="stats")return cached(path,()=>{const s=snapshot();return stats(s.events,s.playlists,s.wrapped,s.albums,Object.fromEntries(p));});
    if(route==="analysis")return cached(path,()=>analysis([...playlists.values()],["history","entity","ranking-comparison","ranking-history","search","recap","decades"].includes(p.get("kind"))?[...events.values()]:[],Object.fromEntries(p)));
    if(route==="backup")return makeBackup(snapshot());
    if(route==="restore"&&options.method==="POST"){
        const s=await validateBackup(options.body);
        clearMemory();for(const x of s.playlists){playlists.set(x.name,x);nextId=Math.max(nextId,x.id+1);}
        for(const e of s.events)events.set(e.id,e);for(const w of s.wrapped)wrapped.set(w.year,w);albums=s.albums;
        return {ok:true};
    }
    throw Error("Unknown local API route");
}
