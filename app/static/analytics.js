import {artistKey,albumKey,identityKey,validSpotifyId} from "./identity-resolution.js";
import {auditIdentities} from "./spotify-identities.js";
import {localClock} from "./clock.js";
import {orderedYearSweep} from "./ordered-year.js";
import {PackedAnnualItems} from "./packed-annual.js";
import {stableBestRows} from "./best-rows.js";
import {quality,collectionListening,genealogy,candidates,archaeology,timeMachine,consumeResearch,chronological} from "./research.js";
import {listeningLifecycle} from "./lifecycle.js";
import {listeningConcentration} from "./concentration.js";
import {playlistDiversity} from "./playlist-diversity.js";
import {musicalProfile,musicalChaos} from "./musical-profile.js";
import {classify} from "./classifications.js";
import {platformCategories} from "./platform.js";
import {playlistLabel} from "./playlist-name.js";
import {archiveSearch,recap,listeningDecades} from "./extras.js";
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
        if(!old)m.set(k,t);
        else{
            // Keep immutable input references until enrichment actually changes a field.
            let merged=old;
            for(const f of ["artist","album","album_uri","artist_uris","isrc","release_date","duration"])if(!merged[f]&&t[f]){
                if(merged===old)merged={...old};merged[f]=t[f];
            }
            if(t.added&&(!merged.added||t.added<merged.added)){
                if(merged===old)merged={...old};merged.added=t.added;
            }
            if(merged!==old)m.set(k,merged);
        }
    }
    return m;
};
const playlistSet=p=>uniqueTracks(p.tracks);
function playlistIdentitySet(p){
    const ids=new Set();for(const t of p.tracks)if(music(t))ids.add(key(t));return ids;
}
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
    let entries=0;
    function* musicEntries(){for(const p of scope)for(const t of p.tracks)if(music(t)){entries++;yield t;}}
    const tracks=uniqueTracks(musicEntries()),credits=new Map(),albums=new Map(),decades=new Map(),adds=new Map(),codes=new Map();
    let duration=0,unknownRelease=0,unknownAdded=0,isrcCount=0,durationKnown=0;
    for(const t of tracks.values()){
        if(t.duration>0){duration+=t.duration;durationKnown++;}
        const ak=artistKey(t)||"Unknown artist",credit=credits.get(ak)||{name:t.artist||"Unknown artist",count:0};credit.count++;credits.set(ak,credit);
        if(t.album){const k=t.album_id||(!validSpotifyId(t.album_uri,"album")?t.album_uri:null)||JSON.stringify([artistKey(t),t.album]);if(!albums.has(k))albums.set(k,{name:t.album,artist:t.artist,count:0});albums.get(k).count++;}
        const y=/^\d{4}(?:-|$)/.test(t.release_date||"")?Number(t.release_date.slice(0,4)):0;
        if(y>0)inc(decades,String(Math.floor(y/10)*10)+"s");else unknownRelease++;
        if(t.added&&!t.added.startsWith("1970"))inc(adds,t.added.slice(0,7));else unknownAdded++;
        const isrc=validISRC(t);
        if(isrc){isrcCount++;if(t.uri?.startsWith("spotify:track:")){if(!codes.has(isrc))codes.set(isrc,[]);codes.get(isrc).push(t);}}
    }
    let versionCount=0;
    function* repeatedCodes(){for(const [isrc,tracks] of codes)if(tracks.length>1){versionCount++;yield {isrc,tracks};}}
    const versions=stableBestRows(repeatedCodes(),(a,b)=>b.tracks.length-a.tracks.length||a.isrc.localeCompare(b.isrc),100)
        .map(({isrc,tracks})=>({isrc,tracks:tracks.map(publicTrack)}));
    const rankCount=(a,b)=>b.count-a.count||a.name.localeCompare(b.name);
    function* creditRows(){yield* credits.values();}
    return {scope:selected?{id:selected.id,name:selected.name,display_name:selected.display_name||null}:null,collections:scope.length,entries,unique:tracks.size,repeated_entries:entries-tracks.size,duration,duration_known:durationKnown,artist_credits:credits.size,albums:albums.size,
        credits:stableBestRows(creditRows(),rankCount,30),top_albums:stableBestRows(albums.values(),rankCount,30),
        decades:countRows(decades).sort((a,b)=>a.name.localeCompare(b.name)),unknown_release:unknownRelease,
        additions:[...adds].map(([name,count])=>({name,count})).sort((a,b)=>a.name.localeCompare(b.name)),unknown_added:unknownAdded,isrc_count:isrcCount,
        version_count:versionCount,versions};
}
export function comparePlaylists(playlists,params={}){
    const a=pick(playlists,params.a),b=pick(playlists,params.b);
    if(!a||!b||a.id===b.id)throw Error("Choose two different playlists.");
    const mode=["shared","only_a","only_b"].includes(params.mode)?params.mode:"shared";
    // Only the displayed side needs enriched metadata; membership on the other
    // side is exactly the identity set. Materialize public rows for one page.
    const source=playlistSet(mode==="only_b"?b:a),other=playlistIdentitySet(mode==="only_b"?a:b);
    const s=mode==="only_b"?summary(other,source):summary(source,other);
    const q=(params.q||"").toLowerCase(),tracks=[];
    const offset=Math.trunc(Math.max(0,Number(params.offset)||0));let results=0;
    for(const [k,t] of source)if((mode==="shared"?other.has(k):!other.has(k))&&(!q||((t.title||"")+" "+(t.artist||"")).toLowerCase().includes(q))){
        if(results>=offset&&tracks.length<100)tracks.push(publicTrack(t));results++;
    }
    return {...s,left:playlistLabel(a),right:playlistLabel(b),results,tracks};
}
export function similarPlaylists(playlists,params={}){
    const a=pick(playlists,params.id);
    if(!a)return [];
    const A=playlistIdentitySet(a);
    function* matches(){for(const p of playlists)if(p.id!==a.id){
        const counts=summary(A,playlistIdentitySet(p));
        if(counts.shared>0)yield {id:p.id,name:p.name,display_name:p.display_name||null,...counts};
    }}
    return stableBestRows(matches(),(a,b)=>b.similarity-a.similarity||b.shared-a.shared||a.name.localeCompare(b.name),100);
}
// Preserve stable ordering for equal timestamps. Already sorted arrays can be
// reused without a second million-element array.
export function historyAnalysis(events,playlists=[],params={},normalized=false){return consumeResearch(historyReducer(playlists,params,normalized,normalized),chronological(events));}
export function* historyReducer(playlists=[],params={},normalized=false,streamYears=false){
    const {year="all",tz="UTC",until="",since="",id}=params,dayOf=localClock(tz,false,normalized);
    checkPeriod(params);
    const firstTrack=new Map(),firstArtist=new Set(),active=new Set(),discovery=new Map(),annual=new Map(),repeat=new Map();
    const annualRows=[];
    const finalizeYear=x=>annualRows.push({year:x.year,ms:x.ms,plays:x.plays,tracks:x.tracks.size,artists:x.artists.size,active_days:x.days.size});
    const sweep=streamYears?orderedYearSweep(annual,finalizeYear):null;
    const selected=pick(playlists,id),member=new Set(selected?selected.tracks.filter(t=>t.uri?.startsWith("spotify:track:")).map(t=>t.uri):[]);
    let plays=0,total=0,repeated=0,newTracks=0,newArtists=0,matched=0,matchedMs=0,matchedIds=new Set(),sessions=0,session=null,best=null;
    const finish=()=>{if(session){sessions++;if(!best||session.ms>best.ms)best={...session};session=null;}};
    for(let e=yield;e!==null;e=yield)if(e.ms>0){
        const day=dayOf(e.ts);if(until&&day>until)continue;
        if(sweep)sweep(e.ts);
        const y=String(Number(day.slice(0,4))),k=key(e),artist=artistKey(e);
        if(!since||day>=since){
            let yt=annual.get(y);
            if(!yt){yt={year:y,ms:0,plays:0,tracks:new Set(),artists:new Set(),days:new Set()};annual.set(y,yt);}
            yt.ms+=e.ms;yt.plays++;yt.tracks.add(k);if(artist)yt.artists.add(artist);yt.days.add(day);
        }
        const isNewTrack=!firstTrack.has(k),isNewArtist=artist&&!firstArtist.has(artist);
        if(isNewTrack)firstTrack.set(k,e.ts);if(isNewArtist)firstArtist.add(artist);
        if((since&&day<since)||(year!=="all"&&Number(year)!==Number(y)))continue;
        total+=e.ms;plays++;active.add(day);
        // The repeat catalog is populated for every selected observation;
        // its membership is exactly the previous redundant seen set.
        let item=repeat.get(k);
        if(item)repeated++;
        else{item={title:e.title,artist:e.artist,plays:0,ms:0,first:firstTrack.get(k),last:e.ts};repeat.set(k,item);}
        const month=day.slice(0,7);let d=discovery.get(month);
        if(!d){d={month,tracks:0,artists:0};discovery.set(month,d);}
        if(isNewTrack){d.tracks++;newTracks++;}if(isNewArtist){d.artists++;newArtists++;}
        item.plays++;item.ms+=e.ms;item.last=e.ts;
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
    for(const x of annual.values())finalizeYear(x);
    annualRows.sort((a,b)=>Number(a.year)-Number(b.year));
    return {plays,total_ms:total,active_days:active.size,average_active_day_ms:active.size?total/active.size:null,repeated_events:repeated,repeat_share:plays?repeated/plays:null,
        longest_streak:{days:longest,start:bestStart,end:bestEnd},sessions,longest_session:best?{start:new Date(best.start).toISOString(),end:new Date(best.end).toISOString(),ms:best.ms,plays:best.plays}:null,
        new_tracks:newTracks,new_artists:newArtists,discovery:[...discovery.values()].sort((a,b)=>a.month.localeCompare(b.month)),
        annual:annualRows,
        replayed:stableBestRows(repeat.values(),(a,b)=>b.plays-a.plays||b.ms-a.ms,100),
        playlist:selected?{name:selected.name,display_name:selected.display_name||null,unique_tracks:member.size,matched_tracks:matchedIds.size,matched_events:matched,matched_ms:matchedMs}:null};
}
export function entityAnalysis(events,params={}){return consumeResearch(entityReducer(params),events);}
export function* entityReducer(params={},normalized=false){
    const {type,entity,year="all",tz="UTC",until="",since=""}=params,dayOf=localClock(tz,false,normalized);
    checkPeriod(params);
    if(!["artists","tracks","albums"].includes(type))throw Error("Unknown ranking category");
    const monthly=new Map(),tracks=new Map(),days=new Set();
    let first=null,last=null,total=0,plays=0;
    for(let e=yield;e!==null;e=yield){
        if(e.ms<=0)continue;
        const artist=e.artist||"Unknown artist",album=e.album||"Unknown album",track=e.uri||JSON.stringify([artist,e.title]);
        const k=identityKey(type,e);
        if(k!==entity)continue;
        const day=dayOf(e.ts);if(until&&day>until)continue;
        if(!first||e.ts<first)first=e.ts;
        if((since&&day<since)||(year!=="all"&&Number(year)!==Number(day.slice(0,4))))continue;
        if(!last||e.ts>last)last=e.ts;
        total+=e.ms;plays++;days.add(day);
        inc(monthly,day.slice(0,7),e.ms);
        const r=tracks.get(track)||{title:e.title,artist:e.artist,ms:0,plays:0};r.ms+=e.ms;r.plays++;tracks.set(track,r);
    }
    return {first,last,total_ms:total,plays,active_days:days.size,monthly:[...monthly].sort(([a],[b])=>a.localeCompare(b)).map(([label,ms])=>({label,ms})),top_tracks:stableBestRows(tracks.values(),(a,b)=>b.ms-a.ms,30)};
}

// Compare complete rankings, not just the previously returned top 100.
function validDay(s){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(s||""))return false;
    const d=new Date(s+"T00:00:00Z");
    return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s;
}
export function rankingComparison(events,params={},windowScope=true){return consumeResearch(rankingComparisonReducer(params,windowScope),events);}
export function* rankingComparisonReducer(params={},windowScope=true,normalized=false){
    const {type="artists",metric="ms",tz="UTC",start_a,end_a,start_b,end_b}=params;
    const limit=Number(params.limit||25);
    if(!["artists","tracks","albums"].includes(type)||!["ms","plays"].includes(metric)||![10,25,50,100].includes(limit))throw Error("Invalid ranking comparison settings.");
    if(![start_a,end_a,start_b,end_b].every(validDay)||start_a>end_a||start_b>end_b)throw Error("Choose valid start and end dates.");
    const dayOf=localClock(tz,false,normalized);
    const periods=[{start:start_a,end:end_a},{start:start_b,end:end_b}].map(p=>({...p,items:new Map(),ms:0,plays:0,days:new Set(),first:null,last:null}));
    let coverageStart=null,coverageEnd=null,previousDay=null,activePeriods=periods;
    for(let e=yield;e!==null;e=yield){
        const day=dayOf(e.ts);
        if(!coverageStart||day<coverageStart)coverageStart=day;
        if(!coverageEnd||day>coverageEnd)coverageEnd=day;
        if(e.ms<=0)continue;
        // Coverage must include the complete archive, including zero-duration
        // observations. Only identities outside both windows can be skipped.
        if(windowScope){
            if(day!==previousDay){previousDay=day;activePeriods=periods.filter(p=>day>=p.start&&day<=p.end);}
            if(!activePeriods.length)continue;
        }
        const artist=e.artist||"Unknown artist",album=e.album||"Unknown album";
        const id=identityKey(type,e);
        const name=type==="artists"?artist:type==="tracks"?e.title:album;
        for(const p of activePeriods){
            if(!windowScope&&(day<p.start||day>p.end))continue;
            p.ms+=e.ms;p.plays++;p.days.add(day);
            if(!p.first||day<p.first)p.first=day;if(!p.last||day>p.last)p.last=day;
            const r=p.items.get(id)||{id,name,artist:type==="artists"?null:artist,ms:0,plays:0};
            if(name<r.name||(name===r.name&&(artist||"")<(r.artist||"")&&type!=="artists")){r.name=name;r.artist=type==="artists"?null:artist;}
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

// Annual rankings are calculated from all positive-duration events, before any top-N truncation.
// A gap without observations never establishes an exit or a return on its own.
const orderedText=(a,b)=>a<b?-1:a>b?1:0;
export function annualRankingHistory(events,params={},scopeAggregates=true,boundedSummaries=true,normalized=false){return consumeResearch(annualRankingReducer(params,scopeAggregates,boundedSummaries,normalized,normalized),events);}
export function* annualRankingReducer(params={},scopeAggregates=true,boundedSummaries=true,normalized=false,compactItems=false,sealYears=false){
    const {type="artists",metric="ms",tz="UTC",q="",entity="",sort="best",scope="top"}=params;
    const limit=Number(params.limit||25),offset=Math.max(0,Number(params.offset)||0),pageSize=Number(params._page_size)===100?100:25;
    if(!["artists","tracks","albums"].includes(type)||!["ms","plays"].includes(metric)||![10,25,50,100].includes(limit)||!["best","years","streak","returns","recent","share","name"].includes(sort)||!["top","all"].includes(scope))throw Error("Invalid ranking history settings.");
    const dayOf=localClock(tz,false,normalized),annual=new Map(),catalog=new Map();
    // Binary lookup in sealed arrays is economical for the bounded top view
    // and selected multi-artist timelines; broad search retains hash lookup.
    const seal=compactItems&&normalized&&sealYears&&(params.kind==="multi-artists"||scope==="top"&&!q&&!entity);
    const catalogRows=[],liveYears=new Map();
    const sweep=seal?orderedYearSweep(liveYears,items=>items.seal(catalog,catalogRows)):null;
    // Keep full-history coverage and global metadata tie-breaking, but do not
    // retain identity counters for years that cannot appear in the response.
    const lower=params.from_year?Number(params.from_year):1,upper=params.to_year?Number(params.to_year):9999;
    const scoped=scopeAggregates&&Number.isInteger(lower)&&Number.isInteger(upper)&&lower>=1&&upper<=9999&&lower<=upper;
    let first=null,last=null;
    for(let e=yield;e!==null;e=yield){
        const day=dayOf(e.ts);
        if(!first||day<first)first=day;if(!last||day>last)last=day;
        const year=Number(day.slice(0,4));
        if(sweep)sweep(e.ts);
        if(!annual.has(year)){
            const items=!scoped||year>=lower&&year<=upper?(compactItems?new PackedAnnualItems():new Map()):null;
            annual.set(year,{year,ms:0,plays:0,items,first:day,last:day});
            if(sweep&&items)liveYears.set(year,items);
        }
        const p=annual.get(year);
        if(day<p.first)p.first=day;if(day>p.last)p.last=day;
        if(e.ms<=0)continue;
        const artist=e.artist||"Unknown artist",album=e.album||"Unknown album";
        const id=identityKey(type,e);
        const name=type==="artists"?artist:type==="tracks"?e.title:album;
        const existing=catalog.get(id);
        // Reuse the catalog's canonical string in every year to avoid
        // retaining a newly constructed identity string for each year.
        const canonicalId=compactItems?(existing?.id??id):id;
        if(!existing||name<existing.name||(name===existing.name&&type!=="artists"&&artist<(existing.artist||""))){
            const item={id:canonicalId,name,artist:type==="artists"?null:artist};
            if(seal){item.ordinal=existing?.ordinal??catalogRows.length;catalogRows[item.ordinal]=item;}
            catalog.set(id,item);
        }
        if(!p.items)continue;
        if(compactItems)p.items.add(canonicalId,e.ms);
        else{
            let r=p.items.get(id);if(!r){r={id,ms:0,plays:0};p.items.set(id,r);}
            r.ms+=e.ms;r.plays++;if(!scopeAggregates)p.items.set(id,r);
        }
        p.ms+=e.ms;p.plays++;
    }
    if(sweep)for(const items of liveYears.values())items.seal(catalog,catalogRows);
    const available=[...annual.keys()].sort((a,b)=>a-b);
    if(!available.length)return {years:[],rows:[],total:0,offset:0,detail:null,coverage_start:null,coverage_end:null};
    const start=Number(params.from_year||available[0]),end=Number(params.to_year||available.at(-1));
    if(!Number.isInteger(start)||!Number.isInteger(end)||start<1||end>9999||start>end||end-start>=100)throw Error("Choose a valid year range of at most 100 years.");
    const years=[],candidates=new Set();
    for(let year=start;year<=end;year++){
        const p=annual.get(year);
        if(p?.plays){
            if(compactItems)p.items.rank(metric,catalog,orderedText,limit,candidates);
            else{
                const ranked=[...p.items.values()].sort((a,b)=>b[metric]-a[metric]||orderedText(catalog.get(a.id).name,catalog.get(b.id).name)||orderedText(a.id,b.id));
                ranked.forEach((r,i)=>{r.rank=i+1;if(i<limit)candidates.add(r.id);});
            }
        }
        years.push({year,observed:!!p?.plays,ms:p?.ms||0,plays:p?.plays||0,distinct:p?.items?.size||0,
            first:p?.first||null,last:p?.last||null,boundary:!first||year<=Number(first.slice(0,4))||year>=Number(last.slice(0,4))});
    }
    // Search all entities heard in the selected years when requested, not only top members.
    if(scope==="all"||q||entity)for(const y of years)for(const id of annual.get(y.year)?.items?.keys()||[])candidates.add(id);
    const query=q.trim().toLowerCase();
    const yearItems=years.map(y=>annual.get(y.year)?.items);
    let detail=null;
    function summarize(id,withTimeline=false){
        const item=catalog.get(id);
        let best=null,topYears=0,longest=0,current=0,returns=0,everTop=false,observedExit=false,firstTop=null,lastTop=null,peakShare=0,totalMs=0,heardYears=0;
        let previousObserved=false,previousTop=false,previousRank=null;
        const timeline=withTimeline?[]:null;
        for(let i=0;i<years.length;i++){
            const y=years[i],items=yearItems[i];
            let rank=null,rowMs=0,rowPlays=0,heard=false;
            if(compactItems){
                const slot=items?.lookup(id,item.ordinal);
                if(slot!==undefined){heard=true;rank=items.ranks?.[slot]??null;rowMs=items.values[slot*2];rowPlays=items.values[slot*2+1];}
            }else{
                const r=items?.get(id);
                if(r){heard=true;rank=r.rank??null;rowMs=r.ms;rowPlays=r.plays;}
            }
            const top=rank!==null&&rank<=limit,share=y.observed?(rowMs||0)/y.ms:null;
            if(heard){heardYears++;totalMs+=rowMs;if(best===null||rank<best)best=rank;}
            if(share!==null)peakShare=Math.max(peakShare,share);
            let status="unobserved";
            if(y.observed){
                if(top){
                    topYears++;if(firstTop===null)firstTop=y.year;lastTop=y.year;
                    if(!everTop)status="first";
                    else if(previousTop)status="retained";
                    else if(observedExit){status="returned";returns++;}
                    else status="after_gap";
                    everTop=true;observedExit=false;current++;longest=Math.max(longest,current);
                }else{
                    status=previousTop?"exited":rank===null?"unheard":"outside";
                    if(everTop)observedExit=true;
                    current=0;
                }
            }else current=0;
            if(withTimeline){
                const delta=y.observed&&previousObserved&&rank!==null&&previousRank!==null?previousRank-rank:null;
                timeline.push({year:y.year,rank,ms:y.observed?(rowMs||0):null,plays:y.observed?(rowPlays||0):null,share,top,status,delta});
            }
            previousObserved=y.observed;previousRank=rank;previousTop=top;
        }
        return {id:item.id,name:item.name,artist:item.artist,best_rank:best,top_years:topYears,longest_streak:longest,current_streak:current,returns,first_top:firstTop,last_top:lastTop,peak_share:heardYears?peakShare:null,total_ms:totalMs,heard_years:heardYears,recent_rank:previousRank,...(withTimeline?{timeline}: {})};
    }
    if(params.kind==="multi-artists"){
        let selected;try{selected=JSON.parse(params.selected||"[]");}catch{throw Error("Invalid artist selection");}
        if(!Array.isArray(selected)||selected.length>6||selected.some(v=>typeof v!=="string"||v.length>2000))throw Error("Invalid artist selection");
        const chosen=[...new Set(selected)];
        const ids=new Set();for(const y of years)for(const id of annual.get(y.year)?.items?.keys()||[])ids.add(id);
        const matches=item=>((item.name+" "+(item.artist||"")+" "+(params._identity?.aliases(item.id)||"")).toLowerCase().includes(query));
        function* matching(){for(const id of ids)if(matches(catalog.get(id)))yield id;}
        const options=boundedSummaries?stableBestRows(matching(),orderedText,50):[...matching()].sort(orderedText).slice(0,50);
        const series=chosen.filter(id=>catalog.has(id)).map(id=>summarize(id,true));
        const names=Object.fromEntries([...options,...chosen].filter(id=>catalog.has(id)&&catalog.get(id).name!==id).map(id=>[id,catalog.get(id).name]));
        return {years,options,series,coverage_start:first,coverage_end:last,...(Object.keys(names).length?{option_names:names}:{})};
    }
    let total=0;
    function* matchingSummaries(){
        for(const id of candidates){
            const item=catalog.get(id);
            if(entity===id)detail=summarize(id,true);
            if((item.name+" "+(item.artist||"")+" "+(params._identity?.aliases(item.id)||"")).toLowerCase().includes(query)){
                const row=summarize(id);
                if(row.heard_years&&(scope==="all"||query||row.top_years)){total++;yield row;}
            }
        }
    }
    const asc=v=>v??Infinity;
    const ordering={best:(a,b)=>asc(a.best_rank)-asc(b.best_rank),years:(a,b)=>b.top_years-a.top_years,streak:(a,b)=>b.longest_streak-a.longest_streak,returns:(a,b)=>b.returns-a.returns,recent:(a,b)=>asc(a.recent_rank)-asc(b.recent_rank),share:(a,b)=>(b.peak_share??-1)-(a.peak_share??-1),name:(a,b)=>orderedText(a.name,b.name)};
    const compare=(a,b)=>ordering[sort](a,b)||orderedText(a.name,b.name)||orderedText(a.id,b.id);
    const pageEnd=Math.floor(offset+pageSize),bounded=boundedSummaries&&Number.isSafeInteger(pageEnd)&&pageEnd<=4096;
    let rows;
    if(scope==="all"&&sort==="name"){
        // Every candidate was heard in the selected years. Name ordering
        // needs only catalog metadata; compute full summaries for the page
        // and explicit detail instead of every matching identity.
        if(candidates.has(entity))detail=summarize(entity,true);
        function* matchingItems(){for(const id of candidates){
            const item=catalog.get(id);
            if((item.name+" "+(item.artist||"")+" "+(params._identity?.aliases(item.id)||"")).toLowerCase().includes(query)){total++;yield item;}
        }}
        const named=bounded?stableBestRows(matchingItems(),compare,pageEnd):[...matchingItems()].sort(compare);
        rows=named.slice(offset,offset+pageSize).map(item=>summarize(item.id));
    }else{
        const summaries=bounded?stableBestRows(matchingSummaries(),compare,pageEnd):[...matchingSummaries()].sort(compare);
        rows=summaries.slice(offset,offset+pageSize);
    }
    return {years,rows,total,offset,page_size:pageSize,detail,coverage_start:first,coverage_end:last,limit,metric,type,
        observed_years:years.filter(y=>y.observed).length};
}

// Inclusive local-date filters. The year preset intersects the date range.
function checkPeriod({year="all",since="",until=""}={}){
    if(year!=="all"&&(!/^\d{1,4}$/.test(year)||Number(year)<1))throw Error("Invalid year");
    if((since&&!validDay(since))||(until&&!validDay(until))||(since&&until&&since>until))throw Error("Invalid start date");
}
function inPeriod(day,{year="all",since="",until=""}){
    return (!since||day>=since)&&(!until||day<=until)&&(year==="all"||Number(year)===Number(day.slice(0,4)));
}
export function listeningInsights(events,params={},reuseAggregates=true,normalized=false){return consumeResearch(insightsReducer(params,reuseAggregates,normalized,normalized),chronological(events));}
export function* insightsReducer(params={},reuseAggregates=true,normalized=false,streamMonths=false){
    checkPeriod(params);
    const dayOf=localClock(params.tz||"UTC",false,normalized),artists=new Map(),tracks=new Map(),months=new Map(),seen=new Map();
    const platforms=new Map();
    let lastDay,lastSelected,lastMonth,lastMonthRow,lastActiveDay;
    let ms=0,plays=0,repeat=0,gapSum=0,gaps=0,consecutive=0,previous=null,shuffleOn=0,shuffleOff=0,shuffleUnknown=0;
    const top=map=>{let best;for(const entry of map)if(!best||entry[1]>best[1]||entry[1]===best[1]&&orderedText(entry[0],best[0])<0)best=entry;return best;};
    const finished=[];
    let nextSweep="";
    function finishMonth(m){
        return {month:m.month,ms:m.ms,plays:m.plays,active_days:m.days.size,artists:m.artists.size,
                tracks:m.tracks.size,discoveries:m.discoveries,top_artist:params._identity?.label(top(m.artists)?.[0])||top(m.artists)?.[0]||null,
                top_track_id:top(m.tracks)?.[0]};
    }
    function sweep(ts){
        // Only trusted, lexically ordered ISO dates opt in. Even a legacy
        // source offset and a target IANA offset together differ by <48h.
        // On source day 3 no previous local month can receive another row;
        // on days 1/2 retain the previous month. Keep calendar extremes on
        // the original path to avoid Intl era / extended-year ambiguities.
        const source=ts.slice(0,7),edge=ts.slice(8,10)>="03";
        const year=Number(source.slice(0,4)),month=Number(source.slice(5,7));
        if(year<3){nextSweep="0003-01-01";return;}
        if(year>9997||month<1||month>12){nextSweep="~";return;}
        const previous=month===1?String(year-1).padStart(4,"0")+"-12":source.slice(0,5)+String(month-1).padStart(2,"0");
        const following=month===12?String(year+1).padStart(4,"0")+"-01":source.slice(0,5)+String(month+1).padStart(2,"0");
        const before=edge?source:previous;
        nextSweep=edge?following+"-01":source+"-03";
        for(const [key,m] of months)if(key<before){
            finished.push(finishMonth(m));months.delete(key);
            if(m===lastMonthRow){lastMonthRow=null;lastMonth=null;}
        }
    }
    for(let e=yield;e!==null;e=yield)if(e.ms>0){
        const day=dayOf(e.ts),artist=e.artist||"Unknown artist",id=e.uri||JSON.stringify([artist,e.title]),time=Date.parse(e.ts);
        const prior=seen.get(id);seen.set(id,time);
        if(!reuseAggregates||day!==lastDay){lastDay=day;lastSelected=inPeriod(day,params);}
        if(!lastSelected)continue;
        const ak=artistKey(e)||"Unknown artist";ms+=e.ms;plays++;inc(artists,ak,e.ms);
        const platform=platformCategories.includes(e.platform)?e.platform:"unknown";
        let p=platforms.get(platform);if(!p){p={platform,ms:0,plays:0};platforms.set(platform,p);}
        p.ms+=e.ms;p.plays++;if(!reuseAggregates)platforms.set(platform,p);
        let t=tracks.get(id);if(!t){t={name:e.title,artist,ms:0,plays:0};tracks.set(id,t);}
        t.ms+=e.ms;t.plays++;if(!reuseAggregates)tracks.set(id,t);
        if(streamMonths&&e.ts>=nextSweep)sweep(e.ts);
        // Keep only a single hot month and active day; a still-live earlier
        // month retains its original Map/Set.
        const month=day.slice(0,7);
        let m=reuseAggregates&&month===lastMonth?lastMonthRow:months.get(month);
        if(!m){m={month,ms:0,plays:0,days:new Set(),artists:new Map(),tracks:new Map(),discoveries:0};months.set(month,m);}
        lastMonth=month;lastMonthRow=m;
        m.ms+=e.ms;m.plays++;
        if(!reuseAggregates||day!==lastActiveDay){m.days.add(day);lastActiveDay=day;}
        inc(m.artists,ak,e.ms);inc(m.tracks,id,e.ms);if(prior===undefined)m.discoveries++;if(!reuseAggregates)months.set(month,m);
        if(prior!==undefined){repeat++;gapSum+=time-prior;gaps++;}
        if(previous===id)consecutive++;previous=id;
        if(e.shuffle===true||e.shuffle===1)shuffleOn++;else if(e.shuffle===false||e.shuffle===0)shuffleOff++;else shuffleUnknown++;
    }
    const artistTimes=[...artists.values()].sort((a,b)=>b-a),share=n=>ms?artistTimes.slice(0,n).reduce((a,b)=>a+b,0)/ms:null;
    const concentration=ms?artistTimes.reduce((a,b)=>a+(b/ms)**2,0):0;
    const thresholds=[1,10,50,100].map(hours=>({hours,tracks:0}));
    for(const t of tracks.values())for(const threshold of thresholds)if(t.ms>=threshold.hours*3600000)threshold.tracks++;
    let monthly;
    if(streamMonths){
        for(const m of months.values())finished.push(finishMonth(m));
        monthly=finished.sort((a,b)=>orderedText(a.month,b.month)).map(({top_track_id,...rest})=>({...rest,top_track:tracks.get(top_track_id)?.name||null}));
    }else monthly=[...months.values()].sort((a,b)=>orderedText(a.month,b.month)).map(m=>({month:m.month,ms:m.ms,plays:m.plays,active_days:m.days.size,artists:m.artists.size,tracks:m.tracks.size,discoveries:m.discoveries,top_artist:params._identity?.label(top(m.artists)?.[0])||top(m.artists)?.[0]||null,top_track:tracks.get(top(m.tracks)?.[0])?.name||null}));
    return {ms,plays,distinct_artists:artists.size,distinct_tracks:tracks.size,top1:share(1),top5:share(5),top10:share(10),effective_artists:concentration?1/concentration:null,
        repeat_events:repeat,mean_repeat_gap_ms:gaps?gapSum/gaps:null,consecutive_repeats:consecutive,
        shuffle:{on:shuffleOn,off:shuffleOff,unknown:shuffleUnknown},thresholds,platforms:[...platforms.values()].sort((a,b)=>b.ms-a.ms||orderedText(a.platform,b.platform)),
        months:monthly,
        most_replayed:stableBestRows(tracks.values(),(a,b)=>b.plays-a.plays||b.ms-a.ms||orderedText(a.name,b.name),25)};
}
// Private DEV journal only; never exposed by the public server.
// The DEV journal owns a descending index of canonical UTC timestamps.
// Find date boundaries without scanning or copying the entire history.
function journalRange(rows,{year="all",since="",until=""},pad=false){
    let lower=since,upper=until;
    if(year!=="all"){
        const y=String(Number(year)).padStart(4,"0"),first=y+"-01-01",last=y+"-12-31";
        if(!lower||lower<first)lower=first;
        if(!upper||upper>last)upper=last;
    }
    if(lower&&upper&&lower>upper)return [0,0];
    // IANA offsets are less than 24 hours. Expand the UTC candidate range
    // by a day on either side; the caller still applies exact local filters.
    // Avoid extended-year strings at the limits of the supported calendar.
    if(pad===-1){
        // Strictly interior UTC days always satisfy the local period, even
        // across DST and date-line offsets. Empty interior is valid.
        if(lower==="9999-12-31"||upper==="0001-01-01")return [0,0];
        if(lower)lower=new Date(Date.parse(lower+"T00:00:00Z")+86400000).toISOString().slice(0,10);
        if(upper)upper=new Date(Date.parse(upper+"T00:00:00Z")-86400000).toISOString().slice(0,10);
        if(lower&&upper&&lower>upper)return [0,0];
    }else if(pad){
        if(lower)lower=lower==="0001-01-01"?"":new Date(Date.parse(lower+"T00:00:00Z")-86400000).toISOString().slice(0,10);
        if(upper)upper=upper==="9999-12-31"?"":new Date(Date.parse(upper+"T00:00:00Z")+86400000).toISOString().slice(0,10);
    }
    function boundary(day,strict){
        let lo=0,hi=rows.length;
        while(lo<hi){
            const mid=lo+Math.floor((hi-lo)/2),d=rows[mid].ts.slice(0,10);
            if(strict?d>=day:d>day)lo=mid+1;else hi=mid;
        }
        return lo;
    }
    return [upper?boundary(upper,false):0,lower?boundary(lower,true):rows.length];
}
export function listeningJournal(events,params={},presorted=false,indexedUTC=false,fastLocal=true,bulkLocal=true){
    checkPeriod(params);
    const dayOf=localClock(params.tz||"UTC"),q=(params.q||"").toLowerCase(),offset=Math.max(0,Math.floor(Number(params.offset)||0));
    const ordered=presorted?events:[...events].sort((a,b)=>orderedText(b.ts,a.ts)||orderedText(a.id||"",b.id||""));
    const pageSize=Number(params._page_size)===200?200:50;
    const project=e=>({ts:e.ts,title:e.title,artist:e.artist,album:e.album,ms:e.ms,skipped:e.skipped,shuffle:e.shuffle});
    // Time zone validation above still applies. With no filters, every event
    // qualifies, so page access needs no full history scan.
    const hasPeriod=(params.year!==undefined&&params.year!=="all")||!!params.since||!!params.until;
    const archiveIndex=indexedUTC&&presorted&&Array.isArray(ordered);
    const indexed=archiveIndex&&(!params.tz||params.tz==="UTC");
    if(Array.isArray(ordered)&&(!hasPeriod||indexed)){
        const [start,end]=hasPeriod?journalRange(ordered,params):[0,ordered.length];
        if(!q)return {total:end-start,offset,page_size:pageSize,rows:ordered.slice(Math.min(end,start+offset),Math.min(end,start+offset+pageSize)).map(project)};
        const rows=[];let total=0;
        for(let i=start;i<end;i++){
            const e=ordered[i];
            if(!((e.title||"")+" "+(e.artist||"")+" "+(e.album||"")).toLowerCase().includes(q))continue;
            if(total>=offset&&rows.length<pageSize)rows.push(project(e));
            total++;
        }
        return {total,offset,page_size:pageSize,rows};
    }
    const rows=[];let total=0;
    // At calendar extremes Intl may emit an era or a year beyond four digits.
    // Retain the full scan there to preserve the established public semantics.
    const safeBounds=archiveIndex&&(!ordered.length||(ordered[0].ts<"9999-01-01"&&ordered.at(-1).ts>="0002-01-01"));
    if(fastLocal&&safeBounds&&hasPeriod){
        const [start,end]=journalRange(ordered,params,true);
        const [insideStart,insideEnd]=journalRange(ordered,params,-1);
        if(bulkLocal&&!q){
            // The interior UTC days are guaranteed to satisfy the local date
            // filter. Count them arithmetically; materialize only the requested
            // page. Scan the uncertain boundary days in their original order.
            const lo=Math.max(start,Math.min(end,insideStart));
            const hi=Math.max(lo,Math.min(end,insideEnd));
            function boundaryScan(a,b){
                for(let i=a;i<b;i++){
                    const e=ordered[i];
                    if(!inPeriod(dayOf(e.ts),params))continue;
                    if(total>=offset&&rows.length<pageSize)rows.push(project(e));
                    total++;
                }
            }
            boundaryScan(start,lo);
            const pageStart=Math.min(hi,lo+Math.max(0,offset-total));
            const pageEnd=Math.min(hi,pageStart+pageSize-rows.length);
            for(let i=pageStart;i<pageEnd;i++)rows.push(project(ordered[i]));
            total+=hi-lo;
            boundaryScan(hi,end);
            return {total,offset,page_size:pageSize,rows};
        }
        for(let i=start;i<end;i++){
            const e=ordered[i];
            // Reject textual misses before any costly time-zone conversion.
            if(q&&!((e.title||"")+" "+(e.artist||"")+" "+(e.album||"")).toLowerCase().includes(q))continue;
            if((i<insideStart||i>=insideEnd)&&!inPeriod(dayOf(e.ts),params))continue;
            if(total>=offset&&rows.length<pageSize)rows.push(project(e));
            total++;
        }
        return {total,offset,page_size:pageSize,rows};
    }
    function* candidates(){
        if(safeBounds&&hasPeriod){
            const [start,end]=journalRange(ordered,params,true);
            for(let i=start;i<end;i++)yield ordered[i];
        }else yield* ordered;
    }
    for(const e of candidates()){
        if((hasPeriod&&!inPeriod(dayOf(e.ts),params))||(q&&!((e.title||"")+" "+(e.artist||"")+" "+(e.album||"")).toLowerCase().includes(q)))continue;
        if(total>=offset&&rows.length<pageSize)rows.push(project(e));
        total++;
    }
    return {total,offset,page_size:pageSize,rows};
}

export function analysis(playlists,events,params={},notes={},normalized=false){
    switch(params.kind){
        case "library":return libraryAnalysis(playlists,params);
        case "compare":return comparePlaylists(playlists,params);
        case "similar":return similarPlaylists(playlists,params);
        case "history":return historyAnalysis(events,playlists,params,normalized);
        case "entity":return entityAnalysis(events,params);
        case "ranking-comparison":return rankingComparison(events,params);
        case "ranking-history":return annualRankingHistory(events,params,true,true,normalized);
        case "multi-artists":return annualRankingHistory(events,{...params,type:"artists"},true,true,normalized);
        case "search":return archiveSearch(playlists,events,params);
        case "recap":return recap(events,params);
        case "decades":return listeningDecades(playlists,events,params);
        case "insights":return listeningInsights(events,params,true,normalized);
        case "journal":return listeningJournal(events,params);
        case "identity-audit":return auditIdentities(playlists,events);
        case "quality":return quality(playlists,events,params,normalized);
        case "collection-listening":return collectionListening(playlists,events,params);
        case "genealogy":return genealogy(playlists,params);
        case "track-candidates":return candidates(playlists,params);
        case "archaeology":return archaeology(events,params);
        case "time-machine":return timeMachine(events,params);
        case "musical-profile":return musicalProfile(events,params,true,normalized);
        case "musical-chaos":return musicalChaos(playlists,events,params);
        case "classifications":return classify(playlists,events,params,notes);
        case "lifecycle":return listeningLifecycle(events,params,normalized);
        case "concentration":return listeningConcentration(events,params,normalized);
        case "playlist-diversity":return playlistDiversity(playlists,params);
        default:throw Error("Unknown analysis");
    }
}
