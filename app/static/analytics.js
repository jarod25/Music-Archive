// Shared, deterministic analytics for both editions. No network access in this module.
const DAY=86400000, GAP=30*60000;
const music=t=>!t.uri||t.uri.startsWith("spotify:track:")||t.uri.startsWith("spotify:local:");
const key=t=>t.uri||JSON.stringify([t.artist||null,t.title]);
const inc=(m,k,n=1)=>m.set(k,(m.get(k)||0)+n);
const countRows=m=>[...m].map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name));
const validISRC=t=>/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test((t.isrc||"").toUpperCase())?(t.isrc||"").toUpperCase():null;
const uniqueTracks=tracks=>{
    const m=new Map();
    for(const t of tracks)if(music(t)){
        const k=key(t),old=m.get(k);
        if(!old)m.set(k,{...t});
        else{
            for(const f of ["artist","album","album_uri","artist_uris","isrc","release_date","duration"])if(!old[f]&&t[f])old[f]=t[f];
            if(t.added&&(!old.added||t.added<old.added))old.added=t.added;
        }
    }
    return m;
};
const playlistSet=p=>uniqueTracks(p.tracks);
const pick=(playlists,id)=>playlists.find(p=>String(p.id)===String(id));
const summary=(a,b)=>{
    let shared=0;const [small,big]=a.size<b.size?[a,b]:[b,a];
    for(const k of small.keys())if(big.has(k))shared++;
    const union=a.size+b.size-shared;
    return {a:a.size,b:b.size,shared,only_a:a.size-shared,only_b:b.size-shared,similarity:union?shared/union:null};
};
const publicTrack=t=>({uri:t.uri,title:t.title,artist:t.artist,album:t.album,isrc:t.isrc||null,duration:t.duration||0,release_date:t.release_date||null});
export function libraryAnalysis(playlists,params={}){
    const selected=pick(playlists,params.id),scope=selected?[selected]:playlists;
    const tracks=uniqueTracks(scope.flatMap(p=>p.tracks)),credits=new Map(),albums=new Map(),decades=new Map(),adds=new Map(),codes=new Map();
    let duration=0,unknownRelease=0,unknownAdded=0,isrcCount=0,durationKnown=0,entries=0;
    for(const p of scope)entries+=p.tracks.filter(music).length;
    for(const t of tracks.values()){
        if(t.duration>0){duration+=t.duration;durationKnown++;}
        inc(credits,t.artist||"Unknown artist");
        if(t.album){const k=t.album_uri||JSON.stringify([t.artist||null,t.album]);if(!albums.has(k))albums.set(k,{name:t.album,artist:t.artist,count:0});albums.get(k).count++;}
        const y=/^\d{4}(?:-|$)/.test(t.release_date||"")?Number(t.release_date.slice(0,4)):0;
        if(y>0)inc(decades,String(Math.floor(y/10)*10)+"s");else unknownRelease++;
        if(t.added&&!t.added.startsWith("1970"))inc(adds,t.added.slice(0,7));else unknownAdded++;
        const isrc=validISRC(t);
        if(isrc){isrcCount++;if(t.uri?.startsWith("spotify:track:")){if(!codes.has(isrc))codes.set(isrc,[]);codes.get(isrc).push(publicTrack(t));}}
    }
    const versions=[...codes].filter(([,v])=>v.length>1).map(([isrc,tracks])=>({isrc,tracks})).sort((a,b)=>b.tracks.length-a.tracks.length||a.isrc.localeCompare(b.isrc));
    return {scope:selected?{id:selected.id,name:selected.name}:null,collections:scope.length,entries,unique:tracks.size,repeated_entries:entries-tracks.size,duration,duration_known:durationKnown,artist_credits:credits.size,albums:albums.size,
        credits:countRows(credits).slice(0,30),top_albums:[...albums.values()].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name)).slice(0,30),
        decades:countRows(decades).sort((a,b)=>a.name.localeCompare(b.name)),unknown_release:unknownRelease,
        additions:[...adds].map(([name,count])=>({name,count})).sort((a,b)=>a.name.localeCompare(b.name)),unknown_added:unknownAdded,isrc_count:isrcCount,
        version_count:versions.length,versions:versions.slice(0,100)};
}
export function comparePlaylists(playlists,params={}){
    const a=pick(playlists,params.a),b=pick(playlists,params.b);
    if(!a||!b||a.id===b.id)throw Error("Choose two different playlists.");
    const A=playlistSet(a),B=playlistSet(b),s=summary(A,B);
    const mode=["shared","only_a","only_b"].includes(params.mode)?params.mode:"shared";
    const source=mode==="only_b"?B:A,other=mode==="only_b"?A:B;
    const q=(params.q||"").toLowerCase(),matches=[];
    for(const [k,t] of source)if((mode==="shared"?other.has(k):!other.has(k))&&((t.title||"")+" "+(t.artist||"")).toLowerCase().includes(q))matches.push(publicTrack(t));
    const offset=Math.max(0,Number(params.offset)||0);
    return {...s,left:a.name,right:b.name,results:matches.length,tracks:matches.slice(offset,offset+100)};
}
export function similarPlaylists(playlists,params={}){
    const a=pick(playlists,params.id);
    if(!a)return [];
    const A=playlistSet(a);
    return playlists.filter(p=>p.id!==a.id).map(p=>({id:p.id,name:p.name,...summary(A,playlistSet(p))})).filter(x=>x.shared>0).sort((a,b)=>b.similarity-a.similarity||b.shared-a.shared||a.name.localeCompare(b.name)).slice(0,100);
}
function localClock(tz){
    if(tz==="UTC")return ts=>ts.slice(0,10);
    const f=new Intl.DateTimeFormat("en-CA",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit"});
    return ts=>{const p=Object.fromEntries(f.formatToParts(new Date(ts)).filter(x=>x.type!=="literal").map(x=>[x.type,x.value]));return p.year.padStart(4,"0")+"-"+p.month+"-"+p.day;};
}
export function historyAnalysis(events,playlists=[],params={}){
    const {year="all",tz="UTC",until="",id}=params,dayOf=localClock(tz);
    const sorted=[...events].filter(e=>e.ms>0).sort((a,b)=>a.ts<b.ts?-1:a.ts>b.ts?1:0);
    const firstTrack=new Map(),firstArtist=new Map(),seen=new Set(),active=new Set(),discovery=new Map(),annual=new Map(),repeat=new Map();
    const selected=pick(playlists,id),member=new Set(selected?selected.tracks.filter(t=>t.uri?.startsWith("spotify:track:")).map(t=>t.uri):[]);
    let plays=0,total=0,repeated=0,newTracks=0,newArtists=0,matched=0,matchedMs=0,matchedIds=new Set(),sessions=0,session=null,best=null;
    const finish=()=>{if(session){sessions++;if(!best||session.ms>best.ms)best={...session};session=null;}};
    for(const e of sorted){
        const day=dayOf(e.ts);if(until&&day>until)continue;
        const y=String(Number(day.slice(0,4))),k=key(e),artist=e.artist||null;
        const yt=annual.get(y)||{year:y,ms:0,plays:0,tracks:new Set(),artists:new Set(),days:new Set()};
        yt.ms+=e.ms;yt.plays++;yt.tracks.add(k);if(artist)yt.artists.add(artist);yt.days.add(day);annual.set(y,yt);
        const isNewTrack=!firstTrack.has(k),isNewArtist=artist&&!firstArtist.has(artist);
        if(isNewTrack)firstTrack.set(k,e.ts);if(isNewArtist)firstArtist.set(artist,e.ts);
        if(year!=="all"&&Number(year)!==Number(y))continue;
        total+=e.ms;plays++;active.add(day);
        if(seen.has(k))repeated++;seen.add(k);
        const month=day.slice(0,7),d=discovery.get(month)||{month,tracks:0,artists:0};
        if(isNewTrack){d.tracks++;newTracks++;}if(isNewArtist){d.artists++;newArtists++;}discovery.set(month,d);
        const item=repeat.get(k)||{title:e.title,artist:e.artist,plays:0,ms:0,first:firstTrack.get(k),last:e.ts};
        item.plays++;item.ms+=e.ms;item.last=e.ts;repeat.set(k,item);
        if(member.has(e.uri)){matched++;matchedMs+=e.ms;matchedIds.add(e.uri);}
        const end=Date.parse(e.ts),start=end-e.ms;
        if(session&&start-session.end>GAP)finish();
        if(!session)session={start,end,ms:0,plays:0};
        session.start=Math.min(session.start,start);session.end=Math.max(session.end,end);session.ms+=e.ms;session.plays++;
    }
    finish();
    let longest=0,streak=0,prev=null,streakStart=null,bestStart=null,bestEnd=null;
    for(const day of [...active].sort()){
        if(prev!==null&&Date.parse(day)-Date.parse(prev)===DAY)streak++;else{streak=1;streakStart=day;}
        if(streak>longest){longest=streak;bestStart=streakStart;bestEnd=day;}prev=day;
    }
    return {plays,total_ms:total,active_days:active.size,average_active_day_ms:active.size?total/active.size:null,repeated_events:repeated,repeat_share:plays?repeated/plays:null,
        longest_streak:{days:longest,start:bestStart,end:bestEnd},sessions,longest_session:best?{start:new Date(best.start).toISOString(),end:new Date(best.end).toISOString(),ms:best.ms,plays:best.plays}:null,
        new_tracks:newTracks,new_artists:newArtists,discovery:[...discovery.values()].sort((a,b)=>a.month.localeCompare(b.month)),
        annual:[...annual.values()].map(x=>({year:x.year,ms:x.ms,plays:x.plays,tracks:x.tracks.size,artists:x.artists.size,active_days:x.days.size})).sort((a,b)=>Number(a.year)-Number(b.year)),
        replayed:[...repeat.values()].sort((a,b)=>b.plays-a.plays||b.ms-a.ms).slice(0,100),
        playlist:selected?{name:selected.name,unique_tracks:member.size,matched_tracks:matchedIds.size,matched_events:matched,matched_ms:matchedMs}:null};
}
export function entityAnalysis(events,params={}){
    const {type,entity,year="all",tz="UTC",until=""}=params,dayOf=localClock(tz);
    if(!["artists","tracks","albums"].includes(type))throw Error("Unknown ranking category");
    const monthly=new Map(),tracks=new Map(),days=new Set();
    let first=null,last=null,total=0,plays=0;
    for(const e of events){
        if(e.ms<=0)continue;
        const artist=e.artist||"Unknown artist",album=e.album||"Unknown album",track=e.uri||JSON.stringify([artist,e.title]);
        const k=type==="artists"?artist:type==="albums"?JSON.stringify([artist,album]):track;
        if(k!==entity)continue;
        const day=dayOf(e.ts);if(until&&day>until)continue;
        if(!first||e.ts<first)first=e.ts;
        if(year!=="all"&&Number(year)!==Number(day.slice(0,4)))continue;
        if(!last||e.ts>last)last=e.ts;
        total+=e.ms;plays++;days.add(day);
        inc(monthly,day.slice(0,7),e.ms);
        const r=tracks.get(track)||{title:e.title,artist:e.artist,ms:0,plays:0};r.ms+=e.ms;r.plays++;tracks.set(track,r);
    }
    return {first,last,total_ms:total,plays,active_days:days.size,monthly:[...monthly].sort(([a],[b])=>a.localeCompare(b)).map(([label,ms])=>({label,ms})),top_tracks:[...tracks.values()].sort((a,b)=>b.ms-a.ms).slice(0,30)};
}

// Compare complete rankings, not just the previously returned top 100.
function validDay(s){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(s||""))return false;
    const d=new Date(s+"T00:00:00Z");
    return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s;
}
export function rankingComparison(events,params={}){
    const {type="artists",metric="ms",tz="UTC",start_a,end_a,start_b,end_b}=params;
    const limit=Number(params.limit||25);
    if(!["artists","tracks","albums"].includes(type)||!["ms","plays"].includes(metric)||![10,25,50,100].includes(limit))throw Error("Invalid ranking comparison settings.");
    if(![start_a,end_a,start_b,end_b].every(validDay)||start_a>end_a||start_b>end_b)throw Error("Choose valid start and end dates.");
    const dayOf=localClock(tz);
    const periods=[{start:start_a,end:end_a},{start:start_b,end:end_b}].map(p=>({...p,items:new Map(),ms:0,plays:0,days:new Set(),first:null,last:null}));
    let coverageStart=null,coverageEnd=null;
    for(const e of events){
        const day=dayOf(e.ts);
        if(!coverageStart||day<coverageStart)coverageStart=day;
        if(!coverageEnd||day>coverageEnd)coverageEnd=day;
        if(e.ms<=0)continue;
        const artist=e.artist||"Unknown artist",album=e.album||"Unknown album";
        const id=type==="artists"?artist:type==="tracks"?(e.uri||JSON.stringify([artist,e.title])):JSON.stringify([artist,album]);
        const name=type==="artists"?artist:type==="tracks"?e.title:album;
        for(const p of periods){
            if(day<p.start||day>p.end)continue;
            p.ms+=e.ms;p.plays++;p.days.add(day);
            if(!p.first||day<p.first)p.first=day;if(!p.last||day>p.last)p.last=day;
            const r=p.items.get(id)||{id,name,artist:type==="artists"?null:artist,ms:0,plays:0};
            r.ms+=e.ms;r.plays++;p.items.set(id,r);
        }
    }
    const compareText=(a,b)=>a<b?-1:a>b?1:0;
    for(const p of periods){
        p.ranked=[...p.items.values()].sort((a,b)=>b[metric]-a[metric]||compareText(a.name,b.name)||compareText(a.id,b.id));
        p.ranked.forEach((r,i)=>r.rank=i+1);
    }
    const [a,b]=periods,ids=new Set([...a.ranked.slice(0,limit),...b.ranked.slice(0,limit)].map(r=>r.id));
    const comparable=a.plays>0&&b.plays>0;
    const rows=[...ids].map(id=>{
        const old=a.items.get(id),now=b.items.get(id),inA=!!old&&old.rank<=limit,inB=!!now&&now.rank<=limit;
        const delta=comparable&&old&&now?old.rank-now.rank:null;
        return {id,name:(now||old).name,artist:(now||old).artist,a:old||null,b:now||null,delta,
            status:!comparable?"unavailable":!inA&&inB?"entered":inA&&!inB?"exited":delta>0?"up":delta<0?"down":"same"};
    }).sort((x,y)=>(x.b?.rank??Infinity)-(y.b?.rank??Infinity)||(x.a?.rank??Infinity)-(y.a?.rank??Infinity));
    const summarize=p=>({start:p.start,end:p.end,ms:p.ms,plays:p.plays,distinct:p.items.size,active_days:p.days.size,first:p.first,last:p.last,
        outside_archive:!coverageStart||p.start<coverageStart||p.end>coverageEnd});
    return {type,metric,limit,comparable,coverage_start:coverageStart,coverage_end:coverageEnd,a:summarize(a),b:summarize(b),rows,
        counts:Object.fromEntries(["entered","exited","up","down","same","unavailable"].map(s=>[s,rows.filter(r=>r.status===s).length]))};
}

export function analysis(playlists,events,params={}){
    switch(params.kind){
        case "library":return libraryAnalysis(playlists,params);
        case "compare":return comparePlaylists(playlists,params);
        case "similar":return similarPlaylists(playlists,params);
        case "history":return historyAnalysis(events,playlists,params);
        case "entity":return entityAnalysis(events,params);
        case "ranking-comparison":return rankingComparison(events,params);
        default:throw Error("Unknown analysis");
    }
}
