import {coalescer} from "./bounded-cache.js";
import {createLoadingController} from "./loading.js";
import {calendarBounds,monthDays,monthIndex,monthLabel,timelineLayout} from "./calendar.js";
import {buildReport} from "./report.js";
import {localApi, clearLocalData, serverAnalysis, discardSession, prefetchLocal, cancelLocalPrefetch} from "./worker-client.js";
import {displayName,playlistLabel} from "./playlist-name.js";
import {csvText,safeArtwork} from "./extras.js";
import {drawRecap} from "./recap-card.js";
import {t, setLanguage, locale, translateError} from "./i18n.js";
import {validateNotes,replaceEra,replaceReview,replaceClassification,eraKey,pairKey,NOTE_BYTES} from "./research-notes.js";

const $ = s => document.querySelector(s);
const root = $("#content"), mode = document.documentElement.dataset.mode || "prod";
const localMode=mode==="dev", production=mode==="prod";
if(production)document.querySelectorAll("[data-import-only]").forEach(el=>el.remove());
if(localMode){window.addEventListener("pagehide",discardSession);window.addEventListener("pageshow",e=>{if(e.persisted)location.reload();});}
const ownerMode=mode==="admin";
function sessionExpired(){document.body.hidden=true;location.replace("/login");}
if(ownerMode){
    // Passive checks do not extend the server-side idle timeout.
    const checkSession=async()=>{if(document.hidden)return;try{const r=await fetch("/api/session",{cache:"no-store"});if(r.status===401)sessionExpired();}catch{}};
    // Hide private content before a document can be placed in the back/forward cache.
    window.addEventListener("pagehide",()=>{document.body.hidden=true;});
    window.addEventListener("pageshow",e=>{if(e.persisted)location.reload();});
    document.addEventListener("visibilitychange",checkSession);
    setInterval(checkSession,60000);
}
const esc = v => String(v ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const tr = (key, values) => esc(t(key, values));
const fmt = (n,d=0) => Number(n||0).toLocaleString(locale(),{maximumFractionDigits:d});
const hours = ms => fmt(ms/3600000,2)+" h";
const percent = n => fmt(n*100,1)+" %";
const readPref=(key,fallback)=>{try{return localStorage.getItem(key)||fallback;}catch{return fallback;}};
const writePref=(key,value)=>{try{localStorage.setItem(key,value);}catch{}};
function applyTheme(value){
    const theme=value==="copper"?"copper":"mint";
    document.documentElement.dataset.theme=theme;$("#theme").value=theme;writePref("music-archive-theme",theme);
}
applyTheme(readPref("music-archive-theme","mint"));
$("#theme").onchange=e=>applyTheme(e.target.value);
function applyLanguage(value){
    const language=setLanguage(value);
    document.documentElement.lang=language;$("#language").value=language;writePref("music-archive-language",language);
    document.querySelectorAll("[data-i18n]").forEach(el=>el.textContent=t(el.dataset.i18n));
    for(const [id,key] of [["language","Language"],["theme","Accent theme"],["year","Period"],["tz","IANA time zone"],["filterbar","Listening filters"],["nav","Explore"]])$("#"+id).setAttribute("aria-label",t(key));
    $("#workspace-mode").textContent=t(localMode?"Temporary demo":production?"Public archive · read only":"Private administration");
    $("#privacy-footer").textContent=t(localMode?"Imported data is discarded when you leave or reload.":production?"Public listening statistics · read only":"Keep this preview private");
}
applyLanguage(readPref("music-archive-language","en"));
const sharedRead=coalescer();
const api=async(path,options,onProgress)=>{
    if(localMode)return localApi(path,options,onProgress);
    if(production&&options?.method&&options.method!=="GET")throw Error("Read-only archive.");
    const request=async()=>{
        if(path.startsWith("analysis?")){
            try{return await serverAnalysis(path);}catch(error){if(ownerMode&&error.message==="Owner authentication required.")sessionExpired();throw error;}
        }
        const response=await fetch("api/"+path,options),data=await response.json();
        if(ownerMode&&response.status===401)sessionExpired();
        if(!response.ok)throw Error(typeof data.detail==="string"?data.detail:"Request failed");
        return data;
    };
    // Only default-options reads of the immutable PROD archive may be coalesced.
    return production&&!options?sharedRead(path,request):request();
};
const routes={
    overview:["Overview","A summary of your listening history and music library."],
    artists:["Rankings","Explore the artists, tracks and albums you listen to most."],
    tracks:["Rankings","Explore the artists, tracks and albums you listen to most."],
    albums:["Rankings","Explore the artists, tracks and albums you listen to most."],
    movements:["Rankings","Compare your music rankings between two periods."],
    evolution:["Rankings","Explore your ranking history across all recorded years."],
    multi:["Rankings","Compare several artists across recorded years."],
    records:["Listening","Find your most active periods and listening habits."],
    playlists:["Playlists","Browse your imported playlist snapshots."],
    search:["Search archive","Find music across your listening history and imported playlists."],
    research:["Music research","Explore collection relationships, musical history and data quality."],
    recap:["Music recap","Create and download a personal listening summary."],
    wrapped:["Official Wrapped archive","Preserve manually transcribed official annual rankings."],
    imports:["Import data","Import your Spotify history and playlist files."]
};
const rankNames={artists:"Artists",tracks:"Tracks",albums:"Albums"};
const rankTabs=page=>'<div class="tabs">'+Object.entries({...rankNames,movements:"Ranking changes",evolution:"Ranking history",multi:"Compare artists"}).map(([k,label])=>'<a href="#'+k+'" class="'+(k===page?"selected":"")+'" '+(k===page?'aria-current="page"':"")+' >'+tr(label)+'</a>').join("")+'</div>';
let movementSettings=null,movementFilter="all",calendarYear="";
let data,metric="ms",run=0,activePlaylist=null,offset=0,query="",rankQuery="",playlistQuery="",collectionFilter="all",activityTab="activity",timelineMode=null,importing=false;
let libraryTab="collections",scopeId="",compareA="",compareB="",compareMode="shared",compareOffset=0,compareQuery="",listeningPlaylist="";

const empty=(message="No data for this selection.")=>'<div class="empty">'+tr(message)+'</div>';
const loading=()=>'<div class="empty loading-placeholder"><span class="loading-mark" aria-hidden="true"></span><span>'+tr("Loading…")+'</span></div>';
const loadingIndicator=$("#loading-indicator");
const viewLoading=createLoadingController({show:()=>{loadingIndicator.hidden=false;},hide:()=>{loadingIndicator.hidden=true;},busy:value=>root.setAttribute("aria-busy",String(value))});
const panel=(title,description,body,actions="",rawTitle=false)=>'<article class="panel"><div class="panel-head"><div><h2>'+(rawTitle?esc(title):tr(title))+'</h2>'+(description?'<p>'+tr(description)+'</p>':"")+'</div>'+actions+'</div>'+body+'</article>';
const link=(href,label)=>'<a class="text-button" href="'+href+'">'+tr(label)+' →</a>';
const stat=(name,value,detail="")=>'<div class="stat-row"><div><span>'+tr(name)+'</span>'+(detail?'<small>'+tr(detail)+'</small>':"")+'</div><strong>'+esc(value)+'</strong></div>';
const unknown=(value,key)=>value===key?t(key):value;
const missing=()=>{
    if(data.events)return "";
    const hasHistory=!!data.history_start;
    return '<div class="notice"><h3>'+tr(hasHistory?"No listening events in this period":production?"No listening history published":"Import your listening history")+'</h3><p>'+tr(hasHistory?"Try another period or reset the filters.":production?"Listening statistics will appear when the archive owner publishes an update.":"Import Extended Streaming History to unlock listening time, rankings and records.")+'</p>'+(hasHistory||production?"":link("#imports","Import files"))+'</div>';
};
const toggle=(id,options,current,style="tabs")=>'<div class="'+style+'" id="'+id+'">'+options.map(([key,label])=>'<button type="button" data-choice="'+key+'" class="'+(current===key?"selected":"")+'" aria-pressed="'+(current===key)+'">'+tr(label)+'</button>').join("")+'</div>';
function bindToggle(id,handler){$("#"+id).querySelectorAll("[data-choice]").forEach(b=>b.onclick=()=>handler(b.dataset.choice));}
function bars(items){
    if(!items.length)return empty();
    const max=items.reduce((m,x)=>Math.max(m,x.value),1);
    return '<div class="bars">'+items.map(x=>'<div class="barrow"><span class="barlabel" title="'+esc(x.name)+'">'+esc(x.name)+'</span><div class="bartrack"><div class="barfill" style="width:'+100*x.value/max+'%"></div></div><span class="barvalue">'+esc(x.label??fmt(x.value))+'</span></div>').join("")+'</div>';
}
function line(items,unit){
    if(!items.length)return empty();
    const highest=items.reduce((m,x)=>Math.max(m,x.value),0);
    const target=Math.max(unit==="tracks"?.25:.01,highest/4),power=10**Math.floor(Math.log10(target)),factor=[1,2,2.5,5,10].find(n=>n*power>=target)||10;
    const stepSize=unit==="tracks"?Math.max(1,Math.ceil(factor*power)):factor*power,max=stepSize*4;
    const {points,segments}=timelineLayout(items),x=p=>55+p.fraction*570,y=v=>190-v/max*165;
    let svg='<svg class="chart" viewBox="0 0 655 225" role="img" aria-label="'+tr("Timeline")+'">';
    for(const f of [0,.25,.5,.75,1])svg+='<line x1="55" x2="625" y1="'+y(max*f)+'" y2="'+y(max*f)+'" class="gridline"/><text x="46" y="'+(y(max*f)+4)+'" text-anchor="end">'+esc(fmt(max*f,2))+'</text>';
    for(const segment of segments)if(segment.length>1){
        const coords=segment.map(v=>x(v)+","+y(v.value)).join(" ");
        svg+='<polygon class="area" points="'+x(segment[0])+',190 '+coords+' '+x(segment.at(-1))+',190"/><polyline class="series" points="'+coords+'"/>';
    }
    let previous=-1;
    points.forEach((v,i)=>{
        svg+='<circle cx="'+x(v)+'" cy="'+y(v.value)+'" r="3" class="point"><title>'+esc(v.name)+': '+esc(fmt(v.value,2))+' '+tr(unit)+'</title></circle>';
        if(i===points.length-1||(v.fraction-previous>=.17&&v.fraction<=.83)){svg+='<text x="'+x(v)+'" y="213" text-anchor="middle">'+esc(v.name)+'</text>';previous=v.fraction;}
    });
    return svg+'</svg>'+(segments.length>1?'<p class="movement-note">'+tr("Missing periods are not connected in this chart.")+'</p>':"");
}
const timeSeries=rows=>rows.map(x=>({name:x.label,value:x.ms/3600000,label:hours(x.ms)}));
const wrappedSeries=()=>data.wrapped.map(x=>({name:String(x.year),value:x.minutes,label:fmt(x.minutes)+" min"}));
const rankedBars=rows=>bars(rows.slice(0,5).map(x=>({name:unknown(x.name,"Unknown artist"),value:x.ms,label:hours(x.ms)})));
function table(headers,rows){
    if(!rows.length)return empty();
    return '<div class="tablewrap" tabindex="0" role="region" aria-label="'+esc(t("Data table"))+'"><table><thead><tr>'+headers.map(x=>'<th scope="col">'+tr(x)+'</th>').join("")+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(x=>'<td>'+x+'</td>').join("")+'</tr>').join("")+'</tbody></table></div>';
}
function overview(){
    const has=data.events>0,period=$("#year").value;
    const mode=timelineMode||(period==="all"?"years":"months");
    const hero='<article class="panel hero"><div class="hero-main"><span class="eyebrow">'+tr("Total listening time")+'</span><strong>'+esc(has?hours(data.total_ms):"—")+'</strong><p>'+tr("Time actually played, including partial listens.")+'</p><p style="margin-top:12px">'+tr("Archive coverage (UTC)")+': '+esc(data.history_start?data.history_start.slice(0,10)+" – "+data.history_end.slice(0,10):t("No listening history imported"))+'</p></div><div class="hero-side">'+
        stat("Tracks played",has?fmt(data.unique_tracks):"—","Distinct Spotify track IDs (or artist and title if missing).")+
        stat("Artists listened to",has?fmt(data.unique_artists):"—","Primary artist as recorded in the export.")+
        stat("Plays with listening time",has?fmt(data.positive_events):"—","Events with more than 0 ms played; not Spotify’s official stream count.")+
        stat("Playback events",has?fmt(data.events):"—","Every imported music event, including zero-duration events.")+'</div></article>';
    root.innerHTML=hero+missing()+
        panel("Listening over time","Actual listening time, in hours.",line(timeSeries(data[mode]),"h"),toggle("timeline", [["years","By year"],["months","By month"]],mode,"segment"))+
        '<div class="split">'+panel("Top artists by time","",rankedBars(data.artists),link("#artists","View rankings"))+
        panel("Top tracks by time","",rankedBars(data.tracks),link("#tracks","View rankings"))+'</div>'+
        '<div class="split">'+panel("Imported library","Playlist snapshots, independent of listening filters.",
            stat("Imported playlists",fmt(data.playlists))+stat("Unique Spotify tracks in library",fmt(data.library_tracks))+stat("Playlist entries",fmt(data.library_entries),"Includes repeated tracks across collections.")+stat("Local music files",fmt(data.local_tracks))+stat("Saved albums",fmt(data.saved_albums)),link("#playlists","Browse playlists"))+
        panel("Wrapped archive","Official minutes entered manually, separate from actual history.",data.wrapped.length?bars(wrappedSeries()):empty("No Wrapped totals entered."),production?"":link("#imports","Add Wrapped totals"))+'</div>';
    bindToggle("timeline",v=>{timelineMode=v;overview();});
}
function rank(page){
    const nav=rankTabs(page);
    function draw(q){
        const matching=data[page].map((r,i)=>({...r,rank:i+1})).filter(r=>(r.name+" "+(r.artist||"")).toLocaleLowerCase(locale()).includes(q.toLocaleLowerCase(locale())));
        return table(["Rank",page==="artists"?"Artist":page==="tracks"?"Track":"Album","Plays with listening time","Time listened","Share of listening time"],matching.map(r=>{
            const share=data.total_ms?r.ms/data.total_ms:0;
            return [fmt(r.rank),'<button class="rank-entity" data-entity="'+esc(r.key)+'" data-name="'+esc(r.name)+'">'+esc(unknown(unknown(r.name,"Unknown artist"),"Unknown album"))+'</button>'+(r.artist?'<small>'+esc(unknown(r.artist,"Unknown artist"))+'</small>':""),fmt(r.plays),hours(r.ms),percent(share)+'<div class="rank-share"><span style="width:'+Math.min(100,share*100)+'%"></span></div>'];
        }));
    }
    root.innerHTML=nav+missing()+'<div id="rank-detail" aria-live="polite"></div>'+panel(rankNames[page],"Top 100 results. Search filters this ranking.",
        '<div class="toolbar"><input id="search" value="'+esc(rankQuery)+'" placeholder="'+tr("Search ranking")+'" aria-label="'+tr("Search ranking")+'"><label>'+tr("Sort by")+' <select id="metric" aria-label="'+tr("Sort by")+'"><option value="ms">'+tr("Time listened")+'</option><option value="plays">'+tr("Plays with listening time")+'</option></select></label></div><div id="ranking">'+draw(rankQuery)+'</div>','<button id="ranking-csv">'+tr("Download CSV")+'</button>');
    $("#metric").value=metric;$("#metric").onchange=e=>{metric=e.target.value;refresh();};
    $("#search").oninput=e=>{rankQuery=e.target.value;$("#ranking").innerHTML=draw(rankQuery);};
    $("#ranking-csv").onclick=()=>{const q=rankQuery.toLocaleLowerCase(locale()),rows=data[page].map((r,i)=>({...r,rank:i+1})).filter(r=>(r.name+" "+(r.artist||"")).toLocaleLowerCase(locale()).includes(q));downloadCsv([["Category",page,"Year",$("#year").value,"Time zone",$("#tz").value,"Since",$("#since").value,"Until",$("#until").value,"Metric",metric],["Rank","Name","Artist","Listening milliseconds","Positive events"],...rows.map(r=>[r.rank,r.name,r.artist,r.ms,r.plays])],"music-archive-"+page+".csv");};
    let entityTicket=0;
    $("#ranking").onclick=async e=>{const b=e.target.closest("[data-entity]");if(!b)return;const view=$("#rank-detail"),ticket=run,seq=++entityTicket;view.innerHTML=loading();view.scrollIntoView({block:"nearest"});
        try{const a=await analysisRequest("entity",{type:page,entity:b.dataset.entity,year:$("#year").value,tz:$("#tz").value,until:$("#until").value,since:$("#since").value});if(ticket!==run||seq!==entityTicket)return;
            view.innerHTML=panel(b.dataset.name,"Listening details for the selected period.",stat("Total listening time",hours(a.total_ms))+stat("Plays with listening time",fmt(a.plays))+stat("Active listening days",fmt(a.active_days))+stat("First known listen (UTC)",a.first?.slice(0,10)||"—")+stat("Last listen in period (UTC)",a.last?.slice(0,10)||"—")+line(timeSeries(a.monthly),"h")+(page!=="tracks"?table(["Track","Plays with listening time","Time listened"],a.top_tracks.map(x=>[esc(x.title),fmt(x.plays),hours(x.ms)])):""),'<button class="text-button" id="close-entity">'+tr("Close details")+'</button>',true);
            $("#close-entity").onclick=()=>{entityTicket++;view.innerHTML="";};
        }catch(err){if(ticket===run&&seq===entityTicket)view.textContent=translateError(err);}
    };
}
function movementForm(s){
    const select=(name,label,opts)=>'<label>'+tr(label)+'<select name="'+name+'">'+opts.map(([v,l])=>'<option value="'+esc(v)+'" '+(String(s[name])===String(v)?"selected":"")+'>'+tr(l)+'</option>').join("")+'</select></label>';
    const date=(name,label)=>'<label>'+tr(label)+'<input type="date" name="'+name+'" value="'+esc(s[name])+'" required></label>';
    const years=data.available_years.map(y=>[y,y]);
    const preset=(side)=>'<label>'+tr("Choose a year")+'<select data-preset="'+side+'"><option value="">'+tr("Custom dates")+'</option>'+years.map(([v,l])=>'<option value="'+esc(v)+'" '+(s["start_"+side]===v+"-01-01"&&s["end_"+side]===v+"-12-31"?"selected":"")+'>'+esc(l)+'</option>').join("")+'</select></label>';
    return '<form id="movement-form"><div class="movement-periods"><fieldset><legend>'+tr("Earlier / reference period")+'</legend>'+preset("a")+date("start_a","Start date")+date("end_a","End date")+'</fieldset><fieldset><legend>'+tr("Compared period")+'</legend>'+preset("b")+date("start_b","Start date")+date("end_b","End date")+'</fieldset></div><div class="movement-controls">'+select("type","Ranking category",[["artists","Artists"],["tracks","Tracks"],["albums","Albums"]])+select("metric","Sort by",[["ms","Time listened"],["plays","Plays with listening time"]])+select("limit","Ranking size",[[10,"Top 10"],[25,"Top 25"],[50,"Top 50"],[100,"Top 100"]])+'<label>'+tr("Time zone")+'<input name="tz" value="'+esc(s.tz)+'" required></label><button class="primary">'+tr("Compare rankings")+'</button></div></form>';
}
const movementNames={entered:"Entered top",exited:"Left top",up:"Moved up",down:"Moved down",same:"Unchanged",unavailable:"Not comparable"};
async function movements(ticket){
    const nav=rankTabs("movements");
    if(!data.history_start){root.innerHTML=nav+missing();return;}
    if(!movementSettings){
        const years=data.available_years,last=years.at(-1),first=years.at(-2)||last;
        movementSettings={start_a:first+"-01-01",end_a:first+"-12-31",start_b:last+"-01-01",end_b:last+"-12-31",type:"artists",metric:"ms",limit:"25",tz:$("#tz").value};
        if(first===last){movementSettings.end_a=last+"-06-30";movementSettings.start_b=last+"-07-01";}
    }
    const s=movementSettings;
    root.innerHTML=nav+panel("Compare rankings","Choose any two date ranges. These dates and time zone replace the global listening filters.",movementForm(s))+'<div id="movement-result" aria-live="polite">'+loading()+'</div>';
    const form=$("#movement-form");
    form.querySelectorAll("[data-preset]").forEach(el=>el.onchange=()=>{if(el.value){form.elements["start_"+el.dataset.preset].value=el.value+"-01-01";form.elements["end_"+el.dataset.preset].value=el.value+"-12-31";}});
    form.querySelectorAll('input[type="date"]').forEach(el=>el.onchange=()=>{form.querySelector('[data-preset="'+el.name.at(-1)+'"]').value="";});
    form.onsubmit=e=>{e.preventDefault();movementSettings=Object.fromEntries(new FormData(form));movementFilter="all";refresh();};
    const target=$("#movement-result");
    let a;try{a=await analysisRequest("ranking-comparison",s);}catch(err){if(ticket===run)target.textContent=translateError(err);return;}
    if(ticket!==run)return;
    const value=r=>r?esc(a.metric==="ms"?hours(r.ms):fmt(r.plays)):"—";
    const rank=r=>r?"#"+fmt(r.rank):tr("Not heard");
    const coverage=p=>p.first?esc(p.first+" – "+p.last):tr("No positive-duration events");
    const period=(p,label)=>'<div><h3>'+tr(label)+'</h3><p>'+esc(p.start+" – "+p.end)+'</p>'+stat("Total listening time",hours(p.ms))+stat("Plays with listening time",fmt(p.plays))+stat("Active listening days",fmt(p.active_days))+stat("Observed listening dates",coverage(p).replace(/&amp;/g,"&"))+'</div>';
    const warning=(!a.comparable?'<div class="notice">'+tr("One or both periods have no recorded listening. Rank movements cannot be calculated.")+'</div>':"")+
        (a.a.outside_archive||a.b.outside_archive?'<div class="notice">'+tr("One or both periods extend outside the recorded archive. Results may be incomplete.")+'</div>':"")+
        (s.start_a<=s.end_b&&s.start_b<=s.end_a?'<div class="notice">'+tr("The periods overlap; shared listening events contribute to both rankings.")+'</div>':"");
    const filters=[["all","All movements"],...Object.entries(movementNames).filter(([k])=>k!=="unavailable")];
    target.innerHTML=warning+panel("Period summary","Totals are not adjusted for unequal period length.",'<div class="movement-summary">'+period(a.a,"Reference period")+period(a.b,"Compared period")+'</div>')+
        panel("Ranking changes","Union of both selected top lists. Ranks are calculated across every heard entity, including those outside the selected top.",'<div class="movement-counts">'+Object.entries(movementNames).filter(([k])=>k!=="unavailable").map(([k,label])=>'<div><small>'+tr(label)+'</small><strong>'+fmt(a.counts[k])+'</strong></div>').join("")+'</div><div class="toolbar"><label>'+tr("Movement filter")+' <select id="movement-filter">'+filters.map(([k,label])=>'<option value="'+k+'">'+tr(label)+'</option>').join("")+'</select></label><input id="movement-search" placeholder="'+tr("Search ranking")+'" aria-label="'+tr("Search ranking")+'"></div><div id="movement-table"></div><button id="movement-csv" class="text-button">'+tr("Download CSV")+'</button><p class="movement-note">'+tr("A top-list entry does not necessarily mean a first-ever listen. Ties are ordered by name and identity.")+'</p>');
    const filteredRows=()=>{const q=$("#movement-search").value.toLocaleLowerCase(locale());return a.rows.filter(r=>(movementFilter==="all"||r.status===movementFilter)&&(r.name+" "+(r.artist||"")).toLocaleLowerCase(locale()).includes(q));};
    $("#movement-csv").onclick=()=>downloadCsv([["Category",a.type,"Metric",a.metric,"Top",a.limit,"Reference start",s.start_a,"Reference end",s.end_a,"Compared start",s.start_b,"Compared end",s.end_b,"Time zone",s.tz],["Name","Artist","Reference rank","Compared rank","Rank change","Movement","Reference milliseconds","Compared milliseconds","Reference positive events","Compared positive events"],...filteredRows().map(r=>[r.name,r.artist,r.a?.rank,r.b?.rank,r.delta,r.status,r.a?.ms,r.b?.ms,r.a?.plays,r.b?.plays])],"music-archive-ranking-changes.csv");
    function draw(){
        const rows=filteredRows();
        $("#movement-table").innerHTML=table([a.type==="artists"?"Artist":a.type==="tracks"?"Track":"Album","Reference rank","Compared rank","Rank change","Movement",a.metric==="ms"?"Reference listening time":"Reference plays",a.metric==="ms"?"Compared listening time":"Compared plays"],rows.map(r=>[
            '<span class="track-name">'+esc(r.name)+'</span>'+(r.artist?'<small>'+esc(r.artist)+'</small>':""),rank(r.a),rank(r.b),
            '<span class="rank-change '+(r.delta>0?"gain":r.delta<0?"loss":"")+'">'+(r.delta===null?"—":r.delta>0?"↑ +"+fmt(r.delta):r.delta<0?"↓ −"+fmt(-r.delta):"— 0")+'</span>',
            tr(movementNames[r.status]),value(r.a),value(r.b)]));
    }
    $("#movement-filter").value=movementFilter;$("#movement-filter").onchange=e=>{movementFilter=e.target.value;draw();};$("#movement-search").oninput=draw;draw();
}
let evolutionSettings=null,evolutionOffset=0,evolutionEntity="",evolutionChart="rank";
const annualStatuses={first:"First observed top entry",retained:"Stayed in top",returned:"Returned to top",after_gap:"In top after missing year",exited:"Left top",unheard:"No recorded plays for this item",outside:"Outside top",unobserved:"No listening data for year"};
const annualRank=r=>r===null?"—":"#"+fmt(r);
const annualChange=d=>d===null?"—":d>0?"↑ +"+fmt(d):d<0?"↓ −"+fmt(-d):"0";
function evolutionPlot(detail,years,mode,limit){
    const W=720,H=250,left=56,right=18,top=20,bottom=40,innerW=W-left-right,innerH=H-top-bottom;
    const plot=detail.timeline.map(r=>({year:r.year,v:mode==="rank"?r.rank:r.share,observed:r.status!=="unobserved"}));
    const max=mode==="rank"?Math.max(1,limit,...plot.map(r=>r.v??0)):Math.max(.01,...plot.map(r=>r.v??0));
    // Log rank scale avoids hiding top positions when a rank is in the thousands.
    const Y=v=>mode==="rank"?top+innerH*Math.log(Math.max(1,v))/Math.log(Math.max(2,max)):top+innerH*(1-v/max);
    const X=i=>left+(plot.length===1?innerW/2:i*innerW/(plot.length-1));
    const ticks=mode==="rank"?[1,10,25,50,100,250,500,1000,2500,5000,10000,100000].filter(v=>v<=max):[0,max/4,max/2,max*.75,max];
    let paths="",points="",segment=[];
    const flush=()=>{if(segment.length>1)paths+='<polyline class="series" fill="none" points="'+segment.join(" ")+'"/>';segment=[];};
    plot.forEach((p,i)=>{
        if(p.v===null||!p.observed){flush();return;}
        const x=X(i),y=Y(p.v);segment.push(x+","+y);
        points+='<circle class="point" cx="'+x+'" cy="'+y+'" r="4"><title>'+esc(p.year+" · "+(mode==="rank"?annualRank(p.v):percent(p.v)))+'</title></circle>';
    });flush();
    const grids=ticks.map(v=>'<line class="gridline" x1="'+left+'" y1="'+Y(v)+'" x2="'+(W-right)+'" y2="'+Y(v)+'"/><text x="'+(left-7)+'" y="'+(Y(v)+4)+'" text-anchor="end">'+esc(mode==="rank"?"#"+fmt(v):percent(v))+'</text>').join("");
    const labels=plot.map((p,i)=>plot.length<=12||i===0||i===plot.length-1||i%Math.ceil(plot.length/10)===0?'<text x="'+X(i)+'" y="'+(H-12)+'" text-anchor="middle">'+p.year+'</text>':"").join("");
    return '<svg class="chart evolution-chart" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+tr(mode==="rank"?"Annual rank chart":"Annual listening share chart")+'">'+grids+paths+points+labels+'</svg><p class="movement-note">'+tr(mode==="rank"?"Rank chart uses a logarithmic scale. Gaps are not connected.":"Share of total recorded listening time in each year. Gaps are not connected.")+'</p>';
}
async function evolution(ticket){
    const nav=rankTabs("evolution");
    if(!data.history_start){root.innerHTML=nav+missing();return;}
    const years=data.available_years.map(Number).sort((a,b)=>a-b);
    if(!years.length){root.innerHTML=nav+empty();return;}
    if(!evolutionSettings)evolutionSettings={from_year:String(years[0]),to_year:String(years.at(-1)),type:"artists",metric:"ms",limit:"25",tz:$("#tz").value,scope:"top",sort:"best",q:""};
    if(pendingEvolution){evolutionSettings.type=pendingEvolution.type;evolutionSettings.q=pendingEvolution.q;evolutionSettings.scope="all";evolutionOffset=0;pendingEvolution=null;}
    const s=evolutionSettings;
    const select=(name,label,opts)=>'<label>'+tr(label)+'<select name="'+name+'">'+opts.map(([v,l])=>'<option value="'+esc(v)+'" '+(String(s[name])===String(v)?"selected":"")+'>'+tr(l)+'</option>').join("")+'</select></label>';
    const yearOptions=Array.from({length:Math.min(100,years.at(-1)-years[0]+1)},(_,i)=>String(years.at(-1)-i)).reverse().map(v=>[v,v]);
    const controls='<form id="evolution-form" class="movement-controls evolution-controls">'+select("from_year","First year",yearOptions)+select("to_year","Last year",yearOptions)+select("type","Ranking category",[["artists","Artists"],["tracks","Tracks"],["albums","Albums"]])+select("metric","Sort by",[["ms","Time listened"],["plays","Plays with listening time"]])+select("limit","Ranking size",[[10,"Top 10"],[25,"Top 25"],[50,"Top 50"],[100,"Top 100"]])+select("scope","Show entities",[["top","Ever in selected top"],["all","All heard entities"]])+select("sort","Order results",[["best","Best historical rank"],["years","Years in top"],["streak","Longest top streak"],["returns","Returns to top"],["recent","Last year rank"],["share","Peak listening share"],["name","Name"]])+'<label>'+tr("Time zone")+'<input name="tz" value="'+esc(s.tz)+'" required></label><label class="evolution-query">'+tr("Search ranking")+'<input name="q" value="'+esc(s.q)+'" placeholder="'+tr("Search all heard entities")+'"></label><button class="primary">'+tr("Apply")+'</button></form>';
    root.innerHTML=nav+panel("Ranking history","Choose a year range and top size. Search includes entities outside the top.",controls)+'<div id="evolution-result" aria-live="polite">'+loading()+'</div>';
    const form=$("#evolution-form");
    form.onsubmit=e=>{e.preventDefault();evolutionSettings=Object.fromEntries(new FormData(form));evolutionOffset=0;evolutionEntity="";refresh();};
    const target=$("#evolution-result");
    let a;try{a=await analysisRequest("ranking-history",{...s,offset:evolutionOffset,entity:evolutionEntity});}catch(err){if(ticket===run)target.textContent=translateError(err);return;}
    if(ticket!==run)return;
    const yearCoverage=a.years.map(y=>'<span class="year-coverage '+(!y.observed?"coverage-missing":y.boundary?"coverage-boundary":"")+'" title="'+esc(y.first?y.first+" – "+y.last:t("No listening data for year"))+'">'+y.year+'<small>'+tr(!y.observed?"No data":y.boundary?"Archive boundary":"Recorded")+'</small></span>').join("");
    const detail=a.detail;
    const detailBlock=detail?panel("Annual detail","All ranks, shares and movements refer to the selected year range and ranking metric.",
        '<div class="evolution-detail-heading"><h3>'+esc(detail.name)+'</h3>'+(detail.artist?'<small>'+esc(detail.artist)+'</small>':"")+'</div><div class="movement-summary"><div>'+stat("Best historical rank",annualRank(detail.best_rank))+stat("Years in top",fmt(detail.top_years))+stat("Longest top streak",fmt(detail.longest_streak))+stat("Top streak ending in last selected year",fmt(detail.current_streak))+'</div><div>'+stat("Returns to top",fmt(detail.returns))+stat("First observed top year",detail.first_top??"—")+stat("Last observed top year",detail.last_top??"—")+stat("Peak listening share",detail.peak_share===null?"—":percent(detail.peak_share))+'</div></div><div class="toolbar"><label>'+tr("Chart")+' <select id="evolution-chart-mode"><option value="rank" '+(evolutionChart==="rank"?"selected":"")+'>'+tr("Rank")+'</option><option value="share" '+(evolutionChart==="share"?"selected":"")+'>'+tr("Listening share")+'</option></select></label></div><div id="evolution-chart">'+evolutionPlot(detail,a.years,evolutionChart,a.limit)+'</div>'+table(["Year","Rank","Rank change","Movement","Time listened","Listening share","Plays with listening time"],detail.timeline.map(y=>[String(y.year),annualRank(y.rank),'<span class="rank-change '+(y.delta>0?"gain":y.delta<0?"loss":"")+'">'+annualChange(y.delta)+'</span>',tr(annualStatuses[y.status]),y.ms===null?"—":hours(y.ms),y.share===null?"—":percent(y.share),y.plays===null?"—":fmt(y.plays)])), '<button class="text-button" id="close-evolution-detail">'+tr("Close details")+'</button>'):"";
    const results=table([a.type==="artists"?"Artist":a.type==="tracks"?"Track":"Album","Best historical rank","Years in top","Longest top streak","Returns to top","Last year rank","Peak listening share"],a.rows.map(r=>['<button class="rank-entity" data-evolution-id="'+esc(r.id)+'">'+esc(r.name)+'</button>'+(r.artist?'<small>'+esc(r.artist)+'</small>':""),annualRank(r.best_rank),fmt(r.top_years),fmt(r.longest_streak),fmt(r.returns),annualRank(r.recent_rank),r.peak_share===null?"—":percent(r.peak_share)]));
    target.innerHTML=panel("Archive coverage","Boundary years may be partial; missing years are unknown, not proof of no listening.",'<p>'+esc(a.coverage_start||"—")+' – '+esc(a.coverage_end||"—")+'</p><div class="year-coverage-list">'+yearCoverage+'</div>')+detailBlock+
        panel("Historical ranking summary","Select a name for annual positions, listening shares and top entries or exits.",results+'<div class="toolbar evolution-pagination"><button id="evolution-prev" '+(a.offset===0?"disabled":"")+'>'+tr("Previous")+'</button><small>'+fmt(a.total? a.offset+1:0)+'–'+fmt(Math.min(a.total,a.offset+a.rows.length))+' / '+fmt(a.total)+'</small><button id="evolution-next" '+(a.offset+a.rows.length>=a.total?"disabled":"")+'>'+tr("Next")+'</button></div><p class="movement-note">'+tr("A return requires a recorded year outside the top after an earlier top appearance. Missing years break verified streaks but do not prove an exit.")+'</p>');
    $("#evolution-prev").onclick=()=>{evolutionOffset=Math.max(0,evolutionOffset-a.page_size);refresh();};
    $("#evolution-next").onclick=()=>{evolutionOffset+=a.page_size;refresh();};
    target.querySelectorAll("[data-evolution-id]").forEach(b=>b.onclick=()=>{evolutionEntity=b.dataset.evolutionId;refresh();});
    if(detail){
        $("#close-evolution-detail").onclick=()=>{evolutionEntity="";refresh();};
        $("#evolution-chart-mode").onchange=e=>{evolutionChart=e.target.value;$("#evolution-chart").innerHTML=evolutionPlot(detail,a.years,evolutionChart,a.limit);};
        $("#evolution-chart").closest("article").scrollIntoView({block:"nearest"});
    }
}

let multiSettings=null,multiSelection=[],multiMode="rank";
const multiColors=["#42D9A0","#60A5FA","#E9A064","#C4B5FD","#F472B6","#F4C46B"];
function multiPlot(a){
    const W=760,H=310,left=62,right=22,top=20,bottom=40,rank=multiMode==="rank";
    const val=r=>rank?r.rank:multiMode==="share"?r.share:r.ms===null?null:r.ms/3600000;
    const values=a.series.flatMap(s=>s.timeline.map(val)).filter(v=>v!==null);
    const max=Math.max(rank?2:multiMode==="share"?.01:1,...values);
    const X=i=>left+(a.years.length===1?(W-left-right)/2:i*(W-left-right)/(a.years.length-1));
    const Y=v=>top+(H-top-bottom)*(rank?Math.log(Math.max(1,v))/Math.log(max):1-v/max);
    const format=v=>rank?annualRank(v):multiMode==="share"?percent(v):fmt(v,1)+" h";
    const ticks=rank?[1,2,5,10,25,50,100,250,500,1000,2500,5000,10000,100000].filter(v=>v<=max):[0,max/4,max/2,max*.75,max];
    const grid=ticks.map(v=>'<line class="gridline" x1="'+left+'" x2="'+(W-right)+'" y1="'+Y(v)+'" y2="'+Y(v)+'"/><text x="'+(left-6)+'" y="'+(Y(v)+4)+'" text-anchor="end">'+esc(format(v))+'</text>').join("");
    const labels=a.years.map((y,i)=>a.years.length<=12||i===0||i===a.years.length-1||i%Math.ceil(a.years.length/10)===0?'<text x="'+X(i)+'" y="'+(H-12)+'" text-anchor="middle">'+y.year+'</text>':"").join("");
    const lines=a.series.map((s,j)=>{
        const color=multiColors[j],dash=["","8 4","2 4","12 4 2 4","5 3","1 3"][j];let out="",segment=[];
        const flush=()=>{if(segment.length>1)out+='<polyline fill="none" stroke="'+color+'" stroke-width="2.5" stroke-dasharray="'+dash+'" points="'+segment.join(" ")+'"/>';segment=[];};
        s.timeline.forEach((r,i)=>{const v=val(r);if(v===null){flush();return;}const x=X(i),y=Y(v);segment.push(x+","+y);out+='<circle cx="'+x+'" cy="'+y+'" r="3.5" fill="'+color+'"><title>'+esc(s.name+" · "+r.year+" · "+format(v))+'</title></circle>';});flush();return out;
    }).join("");
    return '<div class="multi-legend">'+a.series.map((s,i)=>'<span><i style="background:'+multiColors[i]+'"></i>'+esc(s.name)+'</span>').join("")+'</div><svg class="chart evolution-chart" role="img" aria-label="'+tr("Multi-artist comparison chart")+'" viewBox="0 0 '+W+' '+H+'">'+grid+lines+labels+'</svg><p class="movement-note">'+tr(rank?"Rank chart uses a logarithmic scale. Gaps are not connected.":"Unobserved years are gaps, not zero listening.")+'</p>';
}
async function multiArtists(ticket){
    const nav=rankTabs("multi");
    if(!data.history_start){root.innerHTML=nav+missing();return;}
    const years=data.available_years.map(Number).sort((a,b)=>a-b);
    if(!years.length){root.innerHTML=nav+empty();return;}
    if(!multiSettings){multiSettings={from_year:String(Math.max(years[0],years.at(-1)-99)),to_year:String(years.at(-1)),tz:$("#tz").value,metric:"ms",q:""};multiSelection=data.artists.slice(0,3).map(x=>x.name);}
    const s=multiSettings,opts=Array.from({length:Math.min(100,years.at(-1)-years[0]+1)},(_,i)=>String(years.at(-1)-i)).reverse().map(v=>[v,v]);
    root.innerHTML=nav+panel("Compare artists","Select up to six artists. Ranks are calculated against every artist heard, not just the selected artists.",
        '<form id="multi-form" class="movement-controls">'+choice("from_year","First year",opts,s.from_year)+choice("to_year","Last year",opts,s.to_year)+choice("metric","Sort by",[["ms","Time listened"],["plays","Plays with listening time"]],s.metric)+'<label>'+tr("Time zone")+'<input name="tz" value="'+esc(s.tz)+'" required></label><label class="evolution-query">'+tr("Search artists")+'<input name="q" maxlength="500" value="'+esc(s.q)+'"></label><button class="primary">'+tr("Apply")+'</button></form><div id="multi-selected" class="multi-legend"></div><div id="multi-options"></div>')+'<div id="multi-result" aria-live="polite">'+loading()+'</div>';
    $("#multi-form").onsubmit=e=>{e.preventDefault();multiSettings=Object.fromEntries(new FormData(e.target));refresh();};
    $("#multi-selected").innerHTML=multiSelection.map((id,i)=>'<button data-remove-artist="'+i+'" aria-label="'+esc(t("Remove artist")+": "+id)+'">'+esc(id)+' ×</button>').join("");
    $("#multi-selected").querySelectorAll("[data-remove-artist]").forEach(b=>b.onclick=()=>{multiSelection.splice(Number(b.dataset.removeArtist),1);refresh();});
    const a=await analysisRequest("multi-artists",{...s,selected:JSON.stringify(multiSelection)});if(ticket!==run)return;
    const options=(a.options||[]).filter(x=>!multiSelection.includes(x));
    $("#multi-options").innerHTML='<div class="toolbar"><label>'+tr("Add artist")+' <select id="multi-add-select">'+options.map(x=>'<option value="'+esc(x)+'">'+esc(x)+'</option>').join("")+'</select></label><button id="multi-add" '+(!options.length||multiSelection.length>=6?"disabled":"")+'>'+tr("Add artist")+'</button></div><p>'+tr("Search to find artists outside the first 50 results.")+'</p>';
    $("#multi-add").onclick=()=>{const name=$("#multi-add-select").value;if(name&&!multiSelection.includes(name)&&multiSelection.length<6){multiSelection.push(name);refresh();}};
    const target=$("#multi-result");
    if(!a.series?.length){target.innerHTML=empty("Select artists to compare.");return;}
    const draw=()=>{
        const value=r=>multiMode==="rank"?annualRank(r.rank):multiMode==="share"?r.share===null?"—":percent(r.share):r.ms===null?"—":hours(r.ms);
        $("#multi-chart").innerHTML=multiPlot(a)+table(["Year",...a.series.map(s=>s.name)],a.years.map((y,i)=>[String(y.year),...a.series.map(s=>value(s.timeline[i]))]));
    };
    target.innerHTML=panel("Artist comparison","Boundary years may be partial; missing years are unknown, not proof of no listening.",'<p>'+esc(a.coverage_start)+" – "+esc(a.coverage_end)+'</p><div class="toolbar"><label>'+tr("Chart")+' <select id="multi-chart-mode"><option value="rank" '+(multiMode==="rank"?"selected":"")+'>'+tr("Rank")+'</option><option value="share" '+(multiMode==="share"?"selected":"")+'>'+tr("Listening share")+'</option><option value="ms" '+(multiMode==="ms"?"selected":"")+'>'+tr("Time listened")+'</option></select></label><button id="multi-csv">'+tr("Download CSV")+'</button></div><div id="multi-chart"></div>');
    $("#multi-chart-mode").onchange=e=>{multiMode=e.target.value;draw();};
    $("#multi-csv").onclick=()=>downloadCsv([["Time zone",s.tz,"Metric",s.metric],["Year","Artist","Rank","Listening milliseconds","Share","Positive events"],...a.series.flatMap(s=>s.timeline.map(r=>[r.year,s.name,r.rank,r.ms,r.share,r.plays]))],"music-archive-artists.csv");
    draw();
}

function listeningCalendar(){
    const available=[...new Set(data.days.map(x=>x.label.slice(0,4)))];
    if(!available.length)return empty();
    if(!available.includes(calendarYear))calendarYear=available.at(-1);
    const y=calendarYear,first=new Date(y+"-01-01T00:00:00Z"),last=new Date(y+"-12-31T00:00:00Z"),offset=(first.getUTCDay()+6)%7;
    const values=new Map(data.days.map(x=>[x.label,x.ms])),max=Math.max(1,...data.days.filter(x=>x.label.startsWith(y+"-")).map(x=>x.ms));
    const cells=[],monthLabels=[];let date=new Date(first),index=offset;
    const monthFormat=new Intl.DateTimeFormat(locale(),{month:"short",timeZone:"UTC"});
    for(let i=0;i<offset;i++)cells.push('<span class="calendar-pad"></span>');
    while(date<=last){
        const day=date.toISOString().slice(0,10),ms=values.get(day)||0,level=ms?Math.ceil(4*ms/max):0;
        if(date.getUTCDate()===1)monthLabels.push('<span style="grid-column:'+(Math.floor(index/7)+1)+'">'+esc(monthFormat.format(date))+'</span>');
        index++;
        cells.push('<button type="button" class="calendar-day" data-day="'+day+'" data-ms="'+ms+'" tabindex="'+(day===y+"-01-01"?"0":"-1")+'" style="--level:'+level+'" aria-label="'+esc(day+" · "+hours(ms))+'" title="'+esc(day+" · "+hours(ms))+'"></button>');
        date.setUTCDate(date.getUTCDate()+1);
    }
    return '<div class="toolbar"><label>'+tr("Year")+' <select id="calendar-year">'+available.map(v=>'<option value="'+v+'" '+(v===y?"selected":"")+'>'+v+'</option>').join("")+'</select></label><span id="calendar-value" aria-live="polite"></span></div><div class="calendar-scroll"><div class="calendar-months" aria-hidden="true">'+monthLabels.join("")+'</div><div class="calendar-days">'+cells.join("")+'</div></div><div class="heat-legend">'+tr("Less")+[0,1,2,3,4].map(v=>'<i style="--intensity:'+(v? v/4:.06)+'"></i>').join("")+tr("More")+'</div>';
}

async function records(ticket=run){
    const nav=toggle("activitytabs",[["activity","Activity"],["monthly","Monthly calendar"],["records","Personal records"],["countries","Countries & skips"],["discovery","Sessions & discovery"],["annual","Compare years"],["playlist-listening","Playlist listening"],["insights","Listening insights"],...(localMode?[["journal","Listening journal"]]:[])],activityTab);
    let body="";
    if(activityTab==="activity"){
        const labels=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"],max=Math.max(1,...data.heat.flat());
        let heat='<div class="heat-scroll"><div class="heat"><span></span>'+Array.from({length:24},(_,i)=>'<span>'+(i%3===0?i:"")+'</span>').join("");
        data.heat.forEach((row,i)=>{heat+='<span>'+tr(labels[i])+'</span>'+row.map((v,h)=>'<i style="--intensity:'+(v?.18+.82*v/max:.07)+'" title="'+tr(labels[i])+" "+h+":00 · "+esc(hours(v))+'"></i>').join("");});
        heat+='</div></div><div class="heat-legend">'+tr("Less")+[.07,.25,.5,.75,1].map(v=>'<i style="--intensity:'+v+'"></i>').join("")+tr("More")+'</div>';
        body=panel("Monthly listening","Actual listening time, in hours.",line(timeSeries(data.months),"h"))+
            panel("Weekly listening rhythm","Time is assigned to the end of each playback event in the selected time zone.",heat+'<p style="margin-top:12px">'+esc(data.tz)+'</p>')+panel("Daily listening calendar","Each cell is one calendar day. Blank days mean no positive listening in the selected history; missing export data cannot be distinguished from silence.",listeningCalendar()+'<p class="movement-note">'+tr("Use arrow keys to navigate days, Home or End to jump to the beginning or end of the year.")+'</p>');
    }else if(activityTab==="records"){
        const names={day:"Most active day",week:"Most active week",month:"Most active month",year:"Most active year"};
        body=panel("Personal records","Time is assigned to the end of each playback event in the selected time zone.",'<div class="record-list">'+Object.keys(names).map(k=>'<article><h3>'+tr(names[k])+'</h3><strong>'+esc(data.records[k]?hours(data.records[k].ms):"—")+'</strong><p>'+esc(data.records[k]?.label||t("No record yet"))+'</p></article>').join("")+'</div>');
    }else if(activityTab==="countries"){
        let region;try{region=new Intl.DisplayNames([locale()],{type:"region"});}catch{}
        const countries=timeSeries(data.countries).map(r=>{let name=r.name;try{name=r.name==="??"?t("Unknown country"):region?.of(r.name)||r.name;}catch{}return {...r,name};}).sort((a,b)=>b.value-a.value);
        body='<div class="split">'+panel("Listening time by country","Connection country in the Spotify export; not necessarily your physical location.",bars(countries))+
            panel("Skip rate","Share of events marked as skipped, among events with a known skip flag.",'<div class="hero-main" style="border:0;padding:0"><strong>'+esc(data.skip_rate===null?"—":percent(data.skip_rate))+'</strong>'+(data.skip_rate===null?'<p>'+tr("No skip information available.")+'</p>':"")+'</div>')+'</div>';
    }else{
        root.innerHTML=nav+missing()+loading();
        bindToggle("activitytabs",v=>{activityTab=v;refresh();});
        if(activityTab==="monthly"){await monthlyView(ticket,nav);return;}
        if(activityTab==="insights"||activityTab==="journal"){await insightView(ticket,nav);return;}
        await advancedListening(ticket,nav);return;
    }
    root.innerHTML=nav+missing()+body;
    bindToggle("activitytabs",v=>{activityTab=v;refresh();});
    if($("#calendar-year")){
        $("#calendar-year").onchange=e=>{calendarYear=e.target.value;records(ticket);};
        const days=[...document.querySelectorAll(".calendar-day")];
        function selectDay(b,focus=false){days.forEach(x=>x.tabIndex=x===b?0:-1);$("#calendar-value").textContent=b.dataset.day+" · "+hours(Number(b.dataset.ms));if(focus)b.focus();}
        days.forEach((b,i)=>{b.onclick=()=>selectDay(b);b.onkeydown=e=>{const movement={ArrowUp:-1,ArrowDown:1,ArrowLeft:-7,ArrowRight:7,Home:-i,End:days.length-1-i}[e.key];if(movement===undefined)return;e.preventDefault();selectDay(days[Math.max(0,Math.min(days.length-1,i+movement))],true);};});
    }
}
let selectedMonth="";
async function monthlyView(ticket,nav){
    const bounds=calendarBounds(data,$("#year").value);
    if(!bounds){root.innerHTML=nav+missing()+empty();bindToggle("activitytabs",v=>{activityTab=v;refresh();});return;}
    const params={year:$("#year").value,tz:$("#tz").value,since:$("#since").value,until:$("#until").value};
    const insights=await analysisRequest("insights",params);if(ticket!==run)return;
    const min=monthIndex(bounds.low.slice(0,7)),max=monthIndex(bounds.high.slice(0,7));
    let current=monthIndex(selectedMonth);
    if(current===null||current<min||current>max)current=max;
    const summaries=new Map(insights.months.map(m=>[m.month,m]));
    const monthFormat=new Intl.DateTimeFormat(locale(),{month:"long",year:"numeric",timeZone:"UTC"});
    const render=()=>{
        selectedMonth=monthLabel(current);
        const {offset,days}=monthDays(selectedMonth,bounds,data.days),m=summaries.get(selectedMonth),peak=Math.max(1,...days.map(d=>d.ms||0));
        const first=days.find(d=>d.available)?.date;
        const label=monthFormat.format(new Date(selectedMonth+"-01T00:00:00Z"));
        const cells=Array.from({length:offset},()=>'<span aria-hidden="true"></span>').concat(days.map(d=>{
            const value=d.available?hours(d.ms):t("Outside selected coverage");
            return '<button type="button" class="month-day" data-date="'+d.date+'" data-ms="'+(d.ms??"")+'" tabindex="'+(d.date===first?"0":"-1")+'" '+(d.available?"":'disabled')+' style="--level:'+Math.ceil(4*(d.ms||0)/peak)+'" aria-label="'+esc(d.date+" · "+value)+'" aria-pressed="false"><strong>'+d.day+'</strong><small>'+esc(d.available?hours(d.ms):"—")+'</small></button>';
        })).join("");
        root.innerHTML=nav+panel("Monthly calendar","Days outside the selected archive bounds are unavailable. A zero inside the bounds means no recorded positive listening, not proof of no listening.",
            '<form id="month-form" class="toolbar"><button type="button" id="month-prev" '+(current<=min?"disabled":"")+'>'+tr("Previous")+'</button><label>'+tr("Month")+' <input type="month" name="month" min="'+monthLabel(min)+'" max="'+monthLabel(max)+'" value="'+selectedMonth+'" required></label><button>'+tr("Apply")+'</button><button type="button" id="month-next" '+(current>=max?"disabled":"")+'>'+tr("Next")+'</button></form><h3>'+esc(label)+'</h3>'+
            '<div class="month-grid">'+["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(v=>'<span class="month-weekday">'+tr(v)+'</span>').join("")+cells+'</div><p id="month-day-detail" aria-live="polite"></p><p class="movement-note">'+tr("Use arrow keys to navigate days, Home or End to jump within the month.")+'</p>')+
            panel("Monthly summaries","Discoveries are first observed in the entire archive.",
                '<div class="movement-summary"><div>'+stat("Total listening time",hours(m?.ms||0))+stat("Plays with listening time",fmt(m?.plays||0))+stat("Active listening days",fmt(m?.active_days||0))+stat("New tracks in period",fmt(m?.discoveries||0))+'</div><div>'+stat("Artists listened to",fmt(m?.artists||0))+stat("Tracks played",fmt(m?.tracks||0))+stat("Top artist",m?.top_artist||"—")+stat("Top track",m?.top_track||"—")+'</div></div>');
        bindToggle("activitytabs",v=>{activityTab=v;refresh();});
        $("#month-form").onsubmit=e=>{e.preventDefault();const n=monthIndex(new FormData(e.target).get("month"));if(n!==null&&n>=min&&n<=max){current=n;render();}};
        $("#month-prev").onclick=()=>{if(current>min){current--;render();$("#month-prev").focus();}};
        $("#month-next").onclick=()=>{if(current<max){current++;render();$("#month-next").focus();}};
        const buttons=[...root.querySelectorAll(".month-day:not(:disabled)")];
        const select=(b,focus=false)=>{buttons.forEach(x=>{x.tabIndex=x===b?0:-1;x.setAttribute("aria-pressed",String(x===b));});$("#month-day-detail").textContent=b.dataset.date+" · "+hours(Number(b.dataset.ms));if(focus)b.focus();};
        buttons.forEach((b,i)=>{b.onclick=()=>select(b);b.onkeydown=e=>{const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:-i,End:buttons.length-1-i}[e.key];if(delta===undefined)return;e.preventDefault();select(buttons[Math.max(0,Math.min(buttons.length-1,i+delta))],true);};});
        if(buttons.length)select(buttons[0]);
    };
    render();
}

const analysisRequest=(kind,params={})=>api("analysis?"+new URLSearchParams({kind,...params}));
const libraryNav=()=>toggle("librarytabs",[["collections","Collections"],["library","Library statistics"],["compare","Compare playlists"],["versions","Recording versions"]],libraryTab);
function bindLibraryNav(){bindToggle("librarytabs",v=>{libraryTab=v;activePlaylist=null;refresh();});}
const options=(rows,value,allowAll=false)=>(allowAll?'<option value="">'+tr("All collections")+'</option>':"")+rows.map(x=>'<option value="'+Number(x.id)+'" '+(String(x.id)===String(value)?"selected":"")+'>'+esc(playlistLabel(x))+'</option>').join("");
const selectPlaylist=(id,label,rows,value,allowAll=false)=>'<label>'+tr(label)+' <select id="'+id+'" aria-label="'+tr(label)+'">'+options(rows,value,allowAll)+'</select></label>';
const countBars=rows=>bars(rows.map(x=>({name:x.name,value:x.count,label:fmt(x.count)})));
const scopeControl=rows=>'<div class="toolbar">'+selectPlaylist("scope","Collection",rows,scopeId,true)+'</div>';
function bindScope(){const el=$("#scope");if(el)el.onchange=e=>{scopeId=e.target.value;refresh();};}
const simpleTrackTable=rows=>table(["Track","Artist","Album","Track duration"],rows.map(x=>[esc(x.title),esc(x.artist||"—"),esc(x.album||"—"),esc(hours(x.duration))]));
async function libraryView(ticket,rows){
    const nav=libraryNav();
    root.innerHTML=nav+loading();bindLibraryNav();
    if(libraryTab==="compare"){
        if(rows.length<2){root.innerHTML=nav+panel("Compare playlists","",empty("Import at least two playlists to compare them."));bindLibraryNav();return;}
        if(!rows.some(x=>String(x.id)===compareA))compareA=String(rows[0].id);
        if(!rows.some(x=>String(x.id)===compareB)||compareA===compareB)compareB=String(rows.find(x=>String(x.id)!==compareA).id);
        const [c,similar]=await Promise.all([analysisRequest("compare",{a:compareA,b:compareB,mode:compareMode,q:compareQuery,offset:compareOffset}),analysisRequest("similar",{id:compareA})]);
        if(ticket!==run)return;
        const controls='<div class="toolbar">'+selectPlaylist("compare-a","First playlist",rows,compareA)+selectPlaylist("compare-b","Second playlist",rows,compareB)+'</div>';
        const summary=stat("Shared tracks",fmt(c.shared))+stat("Only in first playlist",fmt(c.only_a))+stat("Only in second playlist",fmt(c.only_b))+stat("Track-set similarity",c.similarity===null?"—":percent(c.similarity),"Shared tracks divided by the union of distinct track identities.");
        const tabs=toggle("compare-mode",[["shared","Shared tracks"],["only_a","Only in first playlist"],["only_b","Only in second playlist"]],compareMode);
        const list='<form id="compare-search" class="toolbar"><input name="q" value="'+esc(compareQuery)+'" placeholder="'+tr("Track or artist")+'" aria-label="'+tr("Track or artist")+'"><button>'+tr("Search")+'</button></form>'+simpleTrackTable(c.tracks)+
            '<div class="toolbar" style="margin-top:12px"><button id="compare-prev" '+(!compareOffset?"disabled":"")+'>'+tr("Previous")+'</button><small>'+tr("{n} results",{n:fmt(c.results)})+'</small><button id="compare-next" '+(compareOffset+100>=c.results?"disabled":"")+'>'+tr("Next")+'</button></div>';
        root.innerHTML=nav+panel("Compare playlists","Compares distinct current music track identities, not playback history.",controls+summary)+panel("Track list","",tabs+list)+
            panel("Similar playlists","Ranked by track-set similarity to the first playlist.",table(["Collection","Shared tracks","Track-set similarity","Compare"],similar.slice(0,20).map(x=>[esc(playlistLabel(x)),fmt(x.shared),percent(x.similarity),'<button class="text-button" data-similar="'+Number(x.id)+'">'+tr("Compare")+'</button>'])));
        bindLibraryNav();
        $("#compare-a").onchange=e=>{compareA=e.target.value;if(compareB===compareA)compareB=String(rows.find(x=>String(x.id)!==compareA).id);compareOffset=0;refresh();};
        $("#compare-b").onchange=e=>{compareB=e.target.value;if(compareA===compareB)compareA=String(rows.find(x=>String(x.id)!==compareB).id);compareOffset=0;refresh();};
        bindToggle("compare-mode",v=>{compareMode=v;compareOffset=0;refresh();});
        $("#compare-prev").onclick=()=>{compareOffset=Math.max(0,compareOffset-100);refresh();};
        $("#compare-next").onclick=()=>{compareOffset+=100;refresh();};
        $("#compare-search").onsubmit=e=>{e.preventDefault();compareQuery=new FormData(e.target).get("q");compareOffset=0;refresh();};
        document.querySelectorAll("[data-similar]").forEach(b=>b.onclick=()=>{compareB=b.dataset.similar;compareOffset=0;compareQuery="";refresh();});
        return;
    }
    const a=await analysisRequest("library",{id:scopeId});
    if(ticket!==run)return;
    if(libraryTab==="versions"){
        root.innerHTML=nav+panel("Recording versions","Different Spotify track URIs sharing the same ISRC. This does not prove the audio is identical.",scopeControl(rows)+stat("Recording groups",fmt(a.version_count))+stat("Tracks with a valid ISRC",fmt(a.isrc_count))+
            '<p>'+tr("Re-import CSV files to enrich older snapshots with ISRC and album identifiers.")+'</p>')+
            panel("Recording groups","First 100 groups, sorted by number of versions.",a.versions.length?a.versions.map(g=>'<details class="version-group"><summary>'+esc(g.tracks[0]?.title||g.isrc)+' · '+esc(g.isrc)+' · '+tr("{n} versions",{n:fmt(g.tracks.length)})+'</summary>'+simpleTrackTable(g.tracks)+'</details>').join(""):empty());
    }else{
        const additions=a.additions.map(x=>({name:x.name,value:x.count,label:fmt(x.count)}));
        root.innerHTML=nav+panel("Library statistics","Distinct current music tracks, deduplicated by URI or artist and title.",scopeControl(rows)+
            '<div class="hero"><div class="hero-main"><span class="eyebrow">'+tr("Distinct music tracks")+'</span><strong>'+fmt(a.unique)+'</strong><p>'+tr("Excludes episodes and repeated memberships.")+'</p></div><div class="hero-side">'+stat("Music track entries",fmt(a.entries))+stat("Repeated track memberships",fmt(a.repeated_entries))+stat("Total known track duration",hours(a.duration))+stat("Tracks with known duration",fmt(a.duration_known))+stat("Distinct artist credits",fmt(a.artist_credits))+stat("Distinct albums",fmt(a.albums))+'</div></div>')+
            '<div class="split">'+panel("Tracks by artist credit","Artists are grouped by the exact credited name string; collaborations are not split.",countBars(a.credits))+
            panel("Tracks by album release decade","Uses the album release date, not the recording date.",countBars(a.decades)+stat("Unknown release date",fmt(a.unknown_release)))+'</div>'+
            panel("Track additions by month","Earliest known addition among current memberships; this is not a complete historical archive.",line(additions,"tracks")+stat("Unknown addition date",fmt(a.unknown_added)))+
            panel("Albums with most tracks","Distinct tracks in the selected library.",table(["Album","Artist","Tracks"],a.top_albums.map(x=>[esc(x.name),esc(x.artist),fmt(x.count)])));
    }
    bindLibraryNav();bindScope();
}
const platformNames={android:"Android",ios:"iOS",windows:"Windows",macos:"macOS",linux:"Linux",web:"Web player",speaker:"Connected speaker",tv:"TV",console:"Game console",other:"Other platform",unknown:"Unknown platform"};
let journalQuery="",journalOffset=0,journalPeriod="";
async function insightView(ticket,nav){
    const params={year:$("#year").value,tz:$("#tz").value,since:$("#since").value,until:$("#until").value};
    if(activityTab==="journal"){
        if(!localMode)return;
        const period=JSON.stringify(params);
        if(period!==journalPeriod){journalPeriod=period;journalOffset=0;}
        const a=await analysisRequest("journal",{...params,q:journalQuery,offset:journalOffset});
        if(ticket!==run)return;
        const localTime=new Intl.DateTimeFormat(locale(),{timeZone:params.tz,dateStyle:"medium",timeStyle:"medium"});
        const flag=v=>v==null?"—":tr(v?"Yes":"No");
        root.innerHTML=nav+panel("Listening journal","Private temporary session only. Includes zero-duration events; dates are playback end times in the selected time zone.",
            '<form id="journal-search" class="toolbar"><input name="q" aria-label="'+tr("Search")+'" value="'+esc(journalQuery)+'" maxlength="500"><button>'+tr("Search")+'</button></form>'+
            table(["Date and time","Track","Artist","Album","Time listened","Skipped","Shuffle"],a.rows.map(e=>[esc(localTime.format(new Date(e.ts))),esc(e.title),esc(e.artist),esc(e.album),hours(e.ms),flag(e.skipped),flag(e.shuffle)]))+
            '<div class="toolbar evolution-pagination"><button id="journal-prev" '+(a.offset===0?"disabled":"")+'>'+tr("Previous")+'</button><small>'+fmt(a.total?a.offset+1:0)+'–'+fmt(Math.min(a.total,a.offset+a.rows.length))+' / '+fmt(a.total)+'</small><button id="journal-next" '+(a.offset+a.rows.length>=a.total?"disabled":"")+'>'+tr("Next")+'</button></div>');
        $("#journal-search").onsubmit=e=>{e.preventDefault();journalQuery=new FormData(e.target).get("q");journalOffset=0;refresh();};
        $("#journal-prev").onclick=()=>{journalOffset=Math.max(0,journalOffset-a.page_size);refresh();};$("#journal-next").onclick=()=>{journalOffset+=a.page_size;refresh();};
    }else{
        const a=await analysisRequest("insights",params);if(ticket!==run)return;
        const share=v=>v===null?"—":percent(v),known=a.shuffle.on+a.shuffle.off;
        root.innerHTML=nav+missing()+
            panel("Listening diversity","Shares use listening time for the selected period, not genres. Effective artist count equals the inverse sum of squared artist shares.",
                '<div class="movement-summary"><div>'+stat("Artists listened to",fmt(a.distinct_artists))+stat("Tracks played",fmt(a.distinct_tracks))+stat("Effective artist count",a.effective_artists===null?"—":fmt(a.effective_artists,1))+'</div><div>'+stat("Top artist listening share",share(a.top1))+stat("Top 5 artist listening share",share(a.top5))+stat("Top 10 artist listening share",share(a.top10))+'</div></div>')+
            panel("Monthly summaries","Months with positive recorded listening. Discoveries are first observed in the entire archive.",
                table(["Month","Time listened","Plays with listening time","Active listening days","Artists","Tracks","New tracks in period","Top artist","Top track"],a.months.map(m=>[esc(m.month),hours(m.ms),fmt(m.plays),fmt(m.active_days),fmt(m.artists),fmt(m.tracks),fmt(m.discoveries),esc(m.top_artist),esc(m.top_track)])))+
            panel("Replay habits","Repeat events include earlier listens before the selected period. Gaps are measured between playback end times, not continuous listening.",
                stat("Repeat events",fmt(a.repeat_events))+stat("Average gap between listens to the same track",a.mean_repeat_gap_ms===null?"—":hours(a.mean_repeat_gap_ms))+stat("Consecutive repeat events",fmt(a.consecutive_repeats))+table(["Track","Plays with listening time","Time listened"],a.most_replayed.map(x=>[esc(x.name)+'<small>'+esc(x.artist)+'</small>',fmt(x.plays),hours(x.ms)])))+
            panel("Cumulative listening milestones","Number of distinct tracks reaching each listening-time threshold within the selected period.",table(["Listening threshold","Tracks"],a.thresholds.map(x=>[fmt(x.hours)+" h",fmt(x.tracks)])))+
            panel("Shuffle usage","Positive-duration events only. Unknown flags are excluded from the percentage.",stat("Shuffle enabled share",known?percent(a.shuffle.on/known):"—")+stat("Shuffle enabled",fmt(a.shuffle.on))+stat("Shuffle disabled",fmt(a.shuffle.off))+stat("Unknown shuffle flag",fmt(a.shuffle.unknown)))+
            panel("Listening platforms","Coarse categories inferred from the export platform field, not physical devices. Unknown and unrecognized labels are separate.",table(["Platform","Time listened","Plays with listening time","Share of listening time"],a.platforms.map(p=>[tr(platformNames[p.platform]),hours(p.ms),fmt(p.plays),a.ms?percent(p.ms/a.ms):"—"])));
    }
    bindToggle("activitytabs",v=>{activityTab=v;journalOffset=0;refresh();});
}

async function advancedListening(ticket,nav){
    const rows=activityTab==="playlist-listening"?await api("playlists"):[];
    if(ticket!==run)return;
    if(activityTab==="playlist-listening"&&!rows.some(p=>String(p.id)===listeningPlaylist))listeningPlaylist=rows.length?String(rows[0].id):"";
    const a=await analysisRequest("history",{year:$("#year").value,tz:$("#tz").value,until:$("#until").value,since:$("#since").value,id:activityTab==="playlist-listening"?listeningPlaylist:""});
    if(ticket!==run)return;
    let body="";
    if(activityTab==="discovery"){
        const s=a.longest_session,st=a.longest_streak;
        body=panel("Listening habits","Estimates based on positive-duration playback events.",stat("Active listening days",fmt(a.active_days))+stat("Average time per active day",a.average_active_day_ms===null?"—":hours(a.average_active_day_ms))+stat("Repeat plays in selected period",a.repeat_share===null?"—":percent(a.repeat_share),"Positive events after the first occurrence of the same track within the selected period.")+stat("Longest streak of active days",fmt(st.days))+(st.start?'<p>'+esc(st.start+" – "+st.end)+'</p>':""))+
            panel("Listening sessions","Estimated sessions: a gap of more than 30 minutes between playback intervals starts a new session.",stat("Estimated sessions",fmt(a.sessions))+stat("Longest session by listening time",s?hours(s.ms):"—")+(s?'<p>'+esc(s.start.slice(0,16).replace("T"," ")+" – "+s.end.slice(0,16).replace("T"," ")+" UTC")+'</p>':""))+
            panel("Music discovery","First positive-duration listen within the imported archive, not necessarily your first-ever listen.",stat("New tracks in period",fmt(a.new_tracks))+stat("New artists in period",fmt(a.new_artists))+
            table(["Month","New tracks in period","New artists in period"],a.discovery.map(x=>[esc(x.month),fmt(x.tracks),fmt(x.artists)])))+
            panel("Most replayed tracks","Ranked by positive-duration listens in the selected period; first listen refers to the imported archive.",table(["Track","Plays with listening time","Time listened","First known listen (UTC)","Last listen in period (UTC)"],a.replayed.slice(0,30).map(x=>[esc(x.title)+'<small>'+esc(x.artist)+'</small>',fmt(x.plays),hours(x.ms),esc(x.first.slice(0,10)),esc(x.last.slice(0,10))])));
    }else if(activityTab==="annual"){
        body=panel("Compare years","All recorded years within the selected date range. The year filter does not apply to this view; partial years are not adjusted.",line(a.annual.map(x=>({name:x.year,value:x.ms/3600000})),"h")+
            table(["Year","Total listening time","Plays with listening time","Tracks played","Artists listened to","Active listening days"],a.annual.map(x=>[esc(x.year),hours(x.ms),fmt(x.plays),fmt(x.tracks),fmt(x.artists),fmt(x.active_days)])));
    }else{
        const p=a.playlist;
        body=panel("Playlist listening","Matches listening history to the current playlist by exact Spotify track URI. It cannot identify the playlist that started a playback.",rows.length?'<div class="toolbar">'+selectPlaylist("listening-playlist","Collection",rows,listeningPlaylist)+'</div>'+stat("Distinct Spotify tracks in playlist",fmt(p?.unique_tracks))+stat("Playlist tracks heard in period",fmt(p?.matched_tracks))+stat("Listening time for matching tracks",a.plays?hours(p?.matched_ms||0):"—")+stat("Matching playback events",a.plays?fmt(p?.matched_events):"—")+stat("Share of listening time",a.total_ms?percent((p?.matched_ms||0)/a.total_ms):"—"):empty("Import playlists to match them with your listening history."));
    }
    root.innerHTML=nav+missing()+body;
    bindToggle("activitytabs",v=>{activityTab=v;refresh();});
    if($("#listening-playlist"))$("#listening-playlist").onchange=e=>{listeningPlaylist=e.target.value;refresh();};
}

async function playlists(ticket){
    const rows=await api("playlists");if(ticket!==run)return;
    if(libraryTab!=="collections"){await libraryView(ticket,rows);return;}
    root.innerHTML=libraryNav()+panel("Imported library","Playlist snapshots, independent of listening filters.",
        '<div class="toolbar"><input id="playlistsearch" value="'+esc(playlistQuery)+'" placeholder="'+tr("Search playlists")+'" aria-label="'+tr("Search playlists")+'"><select id="collectionfilter" aria-label="'+tr("Collection")+'"><option value="all">'+tr("All collections")+'</option><option value="matching">'+tr("Matching playlists")+'</option><option value="liked">'+tr("Liked tracks")+'</option></select><small id="collectioncount"></small></div><div class="playlistgrid" id="playlistgrid"></div>');
    const labelsByName=new Map(rows.map(p=>[p.name,playlistLabel(p)]));
    function draw(){
        const filtered=rows.filter(x=>(x.name+" "+playlistLabel(x)).toLocaleLowerCase(locale()).includes(playlistQuery.toLocaleLowerCase(locale()))&&(collectionFilter==="all"||(collectionFilter==="matching"&&x.same_content.length)||(collectionFilter==="liked"&&x.kind==="liked")));
        $("#collectioncount").textContent=t("{n} collections",{n:fmt(filtered.length)});
        $("#playlistgrid").innerHTML=filtered.map(x=>'<button data-pid="'+Number(x.id)+'"><strong title="'+esc(x.name)+'">'+esc(playlistLabel(x))+'</strong><small>'+tr("{n} entries",{n:fmt(x.tracks)})+' · '+esc(hours(x.duration))+'</small>'+(x.kind==="liked"?'<small>'+tr("Liked tracks")+'</small>':"")+(x.same_content.length?'<small class="duplicate">'+tr("Identical track set")+': '+esc((x.same_content_labels||x.same_content.map(n=>labelsByName.get(n)||displayName(n))).join(", "))+'</small>':"")+'</button>').join("")||empty();
        document.querySelectorAll("[data-pid]").forEach(b=>b.onclick=()=>{activePlaylist=Number(b.dataset.pid);offset=0;query="";refresh();});
    }
    bindLibraryNav();
    $("#collectionfilter").value=collectionFilter;
    $("#collectionfilter").onchange=e=>{collectionFilter=e.target.value;draw();};
    $("#playlistsearch").oninput=e=>{playlistQuery=e.target.value;draw();};draw();
}
let snapshotState=null;
async function showSnapshots(ticket){
    const pid=activePlaylist;
    if(!snapshotState||snapshotState.pid!==pid)snapshotState={pid,a:"",b:"",mode:"added",q:"",offset:0};
    const s=snapshotState,target=$("#snapshot-content"),seq=(s.seq||0)+1;s.seq=seq;
    target.innerHTML=loading();
    try{
        const p=new URLSearchParams({a:s.a,b:s.b,mode:s.mode,q:s.q,offset:s.offset});
        const data=await api("playlists/"+pid+"/snapshots?"+p);
        if(ticket!==run||s.seq!==seq||!target.isConnected)return;
        const versions=data.versions,c=data.comparison;
        const label=v=>"#"+v.version+" · "+(v.observed_at?v.observed_at.replace("T"," ").slice(0,19)+" UTC":t("Unknown observation date"));
        const change=v=>v===null?"—":fmt(v);
        target.innerHTML=panel("Playlist history","Versions are observed when importing changed track sequences. Import time is not the date a track was added.",
            versions.length?table(["Version","Observed at (UTC)","Tracks","Added occurrences","Removed occurrences","Reordered shared occurrences"],versions.map(v=>[fmt(v.version),esc(v.observed_at?v.observed_at.replace("T"," ").slice(0,19):t("Unknown observation date")),fmt(v.tracks),change(v.added),change(v.removed),change(v.reordered)])):empty("No recorded playlist versions. Import this playlist again to begin recording history."));
        target.innerHTML+='<button id="retention-open" type="button">'+tr("Snapshot retention")+'</button><div id="retention-content"></div>';
        $("#retention-open").onclick=()=>showRetention(ticket,pid,"retained",0);
        if(versions.length<2)return;
        s.a=String(c.a);s.b=String(c.b);
        const choose=(key,title)=>'<label>'+tr(title)+'<select name="'+key+'">'+versions.map(v=>'<option value="'+v.version+'" '+(String(v.version)===s[key]?"selected":"")+'>'+esc(label(v))+'</option>').join("")+'</select></label>';
        const modes=[["added","Added occurrences"],["removed","Removed occurrences"],["reordered","Reordered shared occurrences"],["shared","Shared occurrences"]];
        target.innerHTML+=panel("Compare playlist versions","Repeated occurrences are counted separately. Reordered means a changed relative position among shared occurrences, not every shift caused by an insertion.",
            '<form id="snapshot-form" class="movement-controls">'+choose("a","Reference version")+choose("b","Compared version")+choice("mode","Show entities",modes,s.mode)+'<label>'+tr("Search")+'<input name="q" maxlength="500" value="'+esc(s.q)+'"></label><button class="primary">'+tr("Apply")+'</button></form>'+
            '<div class="movement-summary"><div>'+stat("Added occurrences",fmt(c.added))+stat("Removed occurrences",fmt(c.removed))+'</div><div>'+stat("Shared occurrences",fmt(c.shared))+stat("Reordered shared occurrences",fmt(c.reordered))+'</div></div>'+
            table(["Track","Reference position","Compared position"],c.rows.map(x=>[esc(x.title)+'<small>'+esc(x.artist)+'</small>',change(x.position_a),change(x.position_b)]))+
            '<div class="toolbar evolution-pagination"><button id="snapshot-prev" '+(c.offset===0?"disabled":"")+'>'+tr("Previous")+'</button><small>'+fmt(c.total?c.offset+1:0)+'–'+fmt(Math.min(c.total,c.offset+c.rows.length))+' / '+fmt(c.total)+'</small><button id="snapshot-next" '+(c.offset+c.rows.length>=c.total?"disabled":"")+'>'+tr("Next")+'</button></div>');
        $("#retention-open").onclick=()=>showRetention(ticket,pid,"retained",0);
        $("#snapshot-form").onsubmit=e=>{e.preventDefault();Object.assign(s,Object.fromEntries(new FormData(e.target)),{offset:0});showSnapshots(ticket);};
        $("#snapshot-prev").onclick=()=>{s.offset=Math.max(0,c.offset-100);showSnapshots(ticket);};
        $("#snapshot-next").onclick=()=>{s.offset=c.offset+100;showSnapshots(ticket);};
    }catch(err){if(ticket===run&&s.seq===seq&&target.isConnected)target.textContent=translateError(err);}
}

async function showRetention(ticket,pid,mode,offset){
    const target=$("#retention-content");if(!target)return;target.innerHTML=loading();
    const seq=(target.dataset.seq?Number(target.dataset.seq):0)+1;target.dataset.seq=String(seq);
    try{
        const a=await api("playlists/"+pid+"/snapshots?"+new URLSearchParams({mode,offset}));
        if(ticket!==run||!target.isConnected||target.dataset.seq!==String(seq))return;
        const modes=[["retained","Present in every snapshot"],["absent","Absent from latest snapshot"],["returned","Returned in snapshots"]];
        target.innerHTML=panel("Snapshot retention","Presence in snapshots is not proof of uninterrupted retention between observations.",stat("Recorded snapshots",fmt(a.versions))+stat("Distinct observed identities",fmt(a.distinct))+stat("Present in every snapshot",fmt(a.retained))+stat("Absent from latest snapshot",fmt(a.removed))+stat("Returned in snapshots",fmt(a.returned))+toggle("retention-tabs",modes,mode)+table(["Track","First snapshot","Last snapshot","Snapshots present","Observed returns"],a.rows.map(r=>[esc(r.title)+'<small>'+esc(r.artist)+'</small>',fmt(r.first),fmt(r.last),fmt(r.observations),fmt(r.returns)]))+'<div class="toolbar"><button id="retention-prev" '+(offset?"":"disabled")+'>'+tr("Previous")+'</button><span>'+fmt(a.total?offset+1:0)+'–'+fmt(Math.min(offset+50,a.total))+' / '+fmt(a.total)+'</span><button id="retention-next" '+(offset+50<a.total?"":"disabled")+'>'+tr("Next")+'</button></div>');
        bindToggle("retention-tabs",v=>showRetention(ticket,pid,v,0));
        $("#retention-prev").onclick=()=>showRetention(ticket,pid,mode,Math.max(0,offset-50));$("#retention-next").onclick=()=>showRetention(ticket,pid,mode,offset+50);
    }catch(e){if(ticket===run&&target.isConnected&&target.dataset.seq===String(seq))target.textContent=translateError(e);}
}
async function detail(ticket){
    const d=await api("playlists/"+activePlaylist+"?q="+encodeURIComponent(query)+"&offset="+offset+"&limit=100");if(ticket!==run)return;
    let cumulative=0;
    const rename=localMode?'<form id="playlist-label" class="toolbar"><label>'+tr("Playlist display name")+' <input name="label" maxlength="250" value="'+esc(playlistLabel(d.playlist))+'"></label><button>'+tr("Save name")+'</button><button type="button" id="reset-label">'+tr("Reset name")+'</button></form><p>'+tr("Original import name")+': '+esc(d.playlist.name)+'</p>':"";
    root.innerHTML='<button class="text-button" id="back">← '+tr("All playlists")+'</button>'+
        panel(playlistLabel(d.playlist),"",'<div class="stat-row"><span>'+tr("Track list")+'</span><strong>'+tr("{n} results",{n:fmt(d.total)})+'</strong></div><button id="compare-this" class="text-button">'+tr("Compare this playlist")+' →</button> <button id="snapshot-open" class="text-button">'+tr("Playlist history")+' →</button>'+rename,"",true)+
        '<div id="snapshot-content" aria-live="polite"></div>'+panel("Playlist growth","Reconstructed from surviving tracks with known addition dates; removed tracks are not represented.",line(d.growth.map(x=>({name:x.month,value:cumulative+=x.count})),"tracks"))+
        panel("Track list","",'<form id="searchtracks" class="toolbar"><input name="q" value="'+esc(query)+'" placeholder="'+tr("Track or artist")+'" aria-label="'+tr("Track or artist")+'"><button>'+tr("Search")+'</button></form>'+
        table(["#","Track","Added (UTC)","Track duration"],d.tracks.map(x=>[fmt(x.position+1),((!x.uri||x.uri.startsWith("spotify:track:")||x.uri.startsWith("spotify:local:"))?'<button class="rank-entity" data-library-track="'+esc(JSON.stringify(["tracks",x.uri||JSON.stringify([x.artist||"Unknown artist",x.title])]))+'" data-track-title="'+esc(x.title)+'">'+esc(x.title)+'</button>':'<span class="track-name">'+esc(x.title)+'</span>')+'<small>'+esc(x.artist)+'</small>',esc(x.added?.slice(0,10)||"—"),Math.floor(x.duration/60000)+":"+String(Math.floor(x.duration/1000)%60).padStart(2,"0")]))+
        '<div class="toolbar" style="margin-top:16px;margin-bottom:0"><button id="prev" '+(offset===0?"disabled":"")+'>'+tr("Previous")+'</button><small>'+fmt(Math.min(offset+1,d.total))+'–'+fmt(Math.min(offset+100,d.total))+' / '+fmt(d.total)+'</small><button id="next" '+(offset+100>=d.total?"disabled":"")+'>'+tr("Next")+'</button></div>');
    $("#snapshot-open").onclick=()=>showSnapshots(ticket);
    $("#back").onclick=()=>{activePlaylist=null;refresh();};$("#compare-this").onclick=()=>{compareA=String(activePlaylist);activePlaylist=null;libraryTab="compare";compareOffset=0;refresh();};$("#prev").onclick=()=>{offset=Math.max(0,offset-100);refresh();};$("#next").onclick=()=>{offset+=100;refresh();};
    $("#searchtracks").onsubmit=e=>{e.preventDefault();query=new FormData(e.target).get("q");offset=0;refresh();};
    if(localMode){
        const saveLabel=async label=>{try{await api("playlists/"+activePlaylist+"/label",{method:"POST",body:JSON.stringify({label})});await refresh();}catch(err){$("#status").textContent=translateError(err);}};
        $("#playlist-label").onsubmit=e=>{e.preventDefault();saveLabel(new FormData(e.target).get("label"));};
        $("#reset-label").onclick=()=>saveLabel(null);
    }
    root.querySelectorAll("[data-library-track]").forEach(b=>b.onclick=()=>{searchSettings={q:b.dataset.trackTitle,type:"tracks",offset:0,entity:b.dataset.libraryTrack};searchArt=false;location.hash="search";});
}
// Search and exports never modify the archive.
let searchSettings={q:"",type:"all",offset:0,entity:""},searchArt=false,recapSettings=null;
function downloadBlob(blob,name){
    const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
}
function downloadCsv(rows,name){downloadBlob(new Blob([csvText(rows)],{type:"text/csv;charset=utf-8"}),name);}
function choice(name,label,options,value){
    return '<label>'+tr(label)+'<select name="'+name+'">'+options.map(([k,l])=>'<option value="'+esc(k)+'" '+(String(k)===String(value)?"selected":"")+'>'+tr(l)+'</option>').join("")+'</select></label>';
}
const categoryName={artists:"Artist",tracks:"Track",albums:"Album",playlists:"Collection"};
async function searchArchive(ticket){
    const s=searchSettings;
    root.innerHTML=panel("Search archive","Search all recorded years and current playlist snapshots, including items outside rankings.",
        '<form id="archive-search" class="movement-controls"><label class="evolution-query">'+tr("Search")+'<input name="q" value="'+esc(s.q)+'" required maxlength="500" placeholder="'+tr("Artist, track, album or playlist")+'"></label>'+choice("type","Ranking category",[["all","All categories"],["artists","Artists"],["tracks","Tracks"],["albums","Albums"],["playlists","Playlists"]],s.type)+'<button class="primary">'+tr("Search")+'</button></form>')+'<div id="search-result" aria-live="polite"></div>';
    $("#archive-search").onsubmit=e=>{e.preventDefault();searchSettings={...Object.fromEntries(new FormData(e.target)),offset:0,entity:""};refresh();};
    const target=$("#search-result");
    if(!s.q.trim()){target.innerHTML=empty("Enter a name to search your archive.");return;}
    target.innerHTML=loading();
    const a=await analysisRequest("search",s);if(ticket!==run)return;
    const source=r=>r.library&&r.history?"Library and history":r.history?"Listening history":"Current library";
    const d=a.detail;
    const chronology=d?.chronology;
    const chronologyPanel=chronology?panel("Observed musical chronology","Positive-duration playback and current dated playlist memberships are independent. Missing history can hide earlier listening or additions.",
        stat("First known listen (UTC)",chronology.first||"—")+stat("Last observed play",chronology.last||"—")+stat("Earliest dated current membership",chronology.first_added||"—")+
        (d.type==="tracks"?stat("Signed delay (days)",chronology.delay_days==null?"—":fmt(chronology.delay_days,2))+stat("Reported album release dates",chronology.album_release_dates.join(" · ")||"—")+
            '<p>'+tr("Album dates are not necessarily the original release date of this recording.")+'</p>':"")+
        (d.collections.length?table(["Collection","Earliest dated current membership"],d.collections.map(p=>[esc(p.name),esc(p.added_at||"—")])):"")+
        (d.collection_count>d.collections.length?'<p>'+tr("Only the first 100 collections are displayed.")+'</p>':"")+
        (chronology.album_release_date_count>chronology.album_release_dates.length?'<p>'+tr("Only the first 100 reported album dates are displayed.")+'</p>':"")):"";
    const image=d?.artwork&&safeArtwork(d.artwork)?(searchArt?'<img class="search-cover" src="'+esc(safeArtwork(d.artwork))+'" alt="" referrerpolicy="no-referrer" loading="lazy">':'<button id="load-artwork">'+tr("Load album cover")+'</button><p>'+tr("Album covers are loaded from Spotify only on request.")+'</p>'):"";
    const detail=d?panel(d.name,"",'<div class="search-detail">'+image+'<div><p>'+tr(categoryName[d.type])+' · '+esc(d.artist||"")+'</p>'+stat("Source",t(source(d)))+(d.history?stat("Total listening time",hours(d.ms))+stat("Plays with listening time",fmt(d.plays)):"")+stat("Collections containing this item",fmt(d.collection_count))+'</div></div>'+
        (d.collections.length?'<div class="search-collections">'+d.collections.map(p=>'<button class="text-button" data-search-pid="'+Number(p.id)+'">'+esc(p.name)+' →</button>').join("")+'</div>':"")+
        (d.history&&d.type!=="playlists"?'<button id="open-history" class="text-button">'+tr("View annual ranking history")+' →</button>':""),'<button id="close-search-detail" class="text-button">'+tr("Close details")+'</button>',true):"";
    const lifecycleAction=d?.type==="tracks"&&/^spotify:(track|local):[^\s]+$/u.test(d.id)?'<div class="toolbar"><button id="open-track-lifecycle">'+tr("Explore track lifecycle")+'</button></div><div id="track-lifecycle-result" aria-live="polite"></div>':"";
    target.innerHTML=detail+chronologyPanel+lifecycleAction+panel("Search results","Results combine current playlist metadata and recorded listening history. Artist credits may differ between the two exports.",table(["Name","Ranking category","Source","Time listened"],a.rows.map(r=>[
        '<button class="rank-entity" data-search-key="'+esc(r.key)+'">'+esc(r.name)+'</button>'+(r.artist?'<small>'+esc(r.artist)+'</small>':""),tr(categoryName[r.type]),tr(source(r)),r.history?hours(r.ms):"—"]))+
        '<div class="toolbar evolution-pagination"><button id="search-prev" '+(a.offset===0?"disabled":"")+'>'+tr("Previous")+'</button><small>'+fmt(a.total?a.offset+1:0)+'–'+fmt(Math.min(a.total,a.offset+a.rows.length))+' / '+fmt(a.total)+'</small><button id="search-next" '+(a.offset+a.rows.length>=a.total?"disabled":"")+'>'+tr("Next")+'</button></div>');
    target.querySelectorAll("[data-search-key]").forEach(b=>b.onclick=()=>{searchSettings.entity=b.dataset.searchKey;searchArt=false;refresh();});
    $("#search-prev").onclick=()=>{searchSettings.offset=Math.max(0,s.offset-25);refresh();};$("#search-next").onclick=()=>{searchSettings.offset+=25;refresh();};
    if(d){
        $("#close-search-detail").onclick=()=>{searchSettings.entity="";refresh();};
        if($("#load-artwork"))$("#load-artwork").onclick=()=>{searchArt=true;refresh();};
        if($("#open-track-lifecycle"))$("#open-track-lifecycle").onclick=async()=>{
            const button=$("#open-track-lifecycle"),host=$("#track-lifecycle-result");button.disabled=true;host.innerHTML=loading();
            try{const result=await analysisRequest("track-lifecycle",{entity:d.id});if(ticket===run&&host.isConnected)trackLifecycleView(result,d,host);}
            catch(error){if(ticket===run&&host.isConnected)host.textContent=translateError(error);}
            finally{if(button.isConnected)button.disabled=false;}
        };
        target.querySelectorAll("[data-search-pid]").forEach(b=>b.onclick=()=>{const id=Number(b.dataset.searchPid);libraryTab="collections";pendingPlaylist=id;location.hash="playlists";});
        if($("#open-history"))$("#open-history").onclick=()=>{pendingEvolution={type:d.type,entity:d.id,q:d.name};location.hash="evolution";};
    }
}

function trackLifecycleView(result,detail,host){
    const stats=values=>values.map(([k,v])=>stat(k,v)).join("");
    const choices=[...(result.daily_available?[["daily","Daily"]]:[]),["weekly","Weekly"],["monthly","Monthly"],["annual","Annual"]];
    let granularity="monthly",year="",metric="ms",markers=true,selection="",archive="";
    const additions=detail.collections.filter(p=>p.added_at);
    const counts=new Map(result.addition_counts.map(r=>[r.added_at,r.plays_before_addition]));
    const role=p=>String(p.id)===selection?t("Selection"):String(p.id)===archive?t("Archiving"):"";
    const roleChoice=(id,label)=>'<label>'+tr(label)+'<select id="'+id+'"><option value="">'+tr("Not assigned")+'</option>'+additions.map(p=>'<option value="'+esc(String(p.id))+'">'+esc(p.name)+'</option>').join("")+'</select></label>';
    const phases={intensive:"Intensive listening (inferred)",resurgence:"Resurgence (inferred)"};
    const day=value=>Date.parse(value.slice(0,10)+"T00:00:00Z");
    const bucketEnd=label=>{
        const at=day(label.length===4?label+"-01-01":label.length===7?label+"-01":label);
        if(granularity==="annual"){const d=new Date(at);d.setUTCFullYear(d.getUTCFullYear()+1);return d.getTime();}
        if(granularity==="monthly"){const d=new Date(at);d.setUTCMonth(d.getUTCMonth()+1);return d.getTime();}
        return at+(granularity==="weekly"?7:1)*86400000;
    };
    const bucketStart=label=>day(label.length===4?label+"-01-01":label.length===7?label+"-01":label);
    const value=r=>metric==="plays"?r.plays:r.ms/3600000;
    const unit=()=>metric==="plays"?t("Plays with listening time"):t("Listening time");
    const date=v=>v?.slice(0,10)||"—";
    const num=v=>v==null?"—":fmt(v,2);
    const addYears=new Set(additions.map(p=>p.added_at.slice(0,4)));
    const years=[...new Set([...result.series.annual.map(r=>r.label),...addYears])].sort();
    const selectYear=()=>'<label>'+tr("Year")+'<select id="lifecycle-year"><option value="">'+tr("All years")+'</option>'+years.map(y=>'<option value="'+esc(y)+'" '+(y===year?"selected":"")+'>'+esc(y)+'</option>').join("")+'</select></label>';
    function draw(){
        const rows=result.series[granularity].filter(r=>!year||r.label.slice(0,4)===year);
        let svg=empty("No observed listening in this period.");
        const dated=markers?additions.filter(p=>!year||p.added_at.slice(0,4)===year).map(p=>day(p.added_at)):[];
        if(rows.length||dated.length){
            // Preserve real calendar spacing, including additions outside observed history.
            const start=Math.min(rows.length?bucketStart(rows[0].label):Infinity,...dated);
            const end=Math.max(rows.length?bucketEnd(rows.at(-1).label):-Infinity,...dated.map(d=>d+86400000));
            const span=Math.max(1,end-start);
            const max=rows.reduce((m,r)=>Math.max(m,value(r)),metric==="plays"?1:.01);
            const x=v=>52+Math.max(0,Math.min(1,(v-start)/span))*576,y=v=>174-v/max*138;
            svg='<svg class="chart lifecycle-chart" viewBox="0 0 655 222" role="img" aria-label="'+tr("Observed track listening timeline")+'">';
            for(const p of result.episodes){
                const a=day(p.start),b=day(p.end)+86400000;
                if(b>start&&a<end)svg+='<rect x="'+x(a)+'" y="24" width="'+Math.max(1,x(b)-x(a))+'" height="150" class="lifecycle-intensive"><title>'+tr(phases[p.phase])+' · '+esc(p.start+" – "+p.end)+'</title></rect>';
            }
            for(const g of result.returns){
                const a=day(g.from),b=day(g.to);
                if(b>start&&a<end)svg+='<rect x="'+x(a)+'" y="24" width="'+Math.max(1,x(b)-x(a))+'" height="150" class="lifecycle-dormant"><title>'+tr("Observed dormant interval")+' · '+esc(fmt(g.days,1))+' '+tr("Days")+'</title></rect>';
            }
            for(const f of [0,.5,1])svg+='<line x1="52" x2="628" y1="'+y(max*f)+'" y2="'+y(max*f)+'" class="gridline"/><text x="45" y="'+(y(max*f)+4)+'" text-anchor="end">'+esc(fmt(max*f,2))+'</text>';
            let previous=null;
            for(const r of rows){
                const a=bucketStart(r.label),b=bucketEnd(r.label),at=(a+b)/2,px=x(at),py=y(value(r));
                // No connecting line over an absent period.
                if(previous&&previous.end===a)svg+='<line class="series" x1="'+previous.x+'" y1="'+previous.y+'" x2="'+px+'" y2="'+py+'"/>';
                svg+='<circle class="point" cx="'+px+'" cy="'+py+'" r="2.4"><title>'+esc(r.label+" · "+hours(r.ms)+" · "+fmt(r.plays)+" "+t("Plays with listening time"))+'</title></circle>';
                previous={end:b,x:px,y:py};
            }
            if(markers){
                const mark=(at,label,kind)=>{
                    if(!at)return;const ms=Date.parse(at);if(!Number.isFinite(ms)||ms<start||ms>=end)return;
                    const px=x(ms);svg+='<line class="lifecycle-marker '+kind+'" x1="'+px+'" x2="'+px+'" y1="18" y2="174"><title>'+esc(label+" · "+at)+'</title></line>';
                };
                mark(result.first,t("First known listen (UTC)"),"lifecycle-fact");
                mark(result.last,t("Last observed play"),"lifecycle-fact");
                for(const p of additions)mark(p.added_at,(role(p)?role(p)+" · ":"")+p.name,"lifecycle-addition");
                for(const g of result.returns)mark(g.to,t("Observed rediscoveries"),"lifecycle-return");
                if(result.peak)mark(result.peak.week+"T00:00:00Z",t("Historical peak week"),"lifecycle-peak");
            }
            const stride=Math.max(1,Math.ceil(rows.length/5));for(let i=0;i<rows.length;i+=stride)svg+='<text x="'+x((bucketStart(rows[i].label)+bucketEnd(rows[i].label))/2)+'" y="198" text-anchor="middle">'+esc(rows[i].label)+'</text>';
            svg+='</svg><p class="movement-note">'+esc(unit())+' · '+tr("UTC observation windows; absent archive periods are not connected.")+'</p>'+(!rows.length?empty("No observed listening in this period."):"");
        }
        host.querySelector("#lifecycle-chart-result").innerHTML=svg;
        host.querySelector("#lifecycle-period-table").innerHTML=table(["Period","Plays with listening time","Listening time","Observed days"],rows.slice(-366).map(r=>[esc(r.label),fmt(r.plays),hours(r.ms),fmt(r.observed_days)]))+(rows.length>366?'<p>'+tr("Table shows the last 366 observed periods; choose a year for earlier details.")+'</p>':"");
        host.querySelector("#lifecycle-additions-table").innerHTML=table(["Collection","Playlist role","Playlist addition date","Observed plays before addition"],additions.map(p=>[esc(p.name),esc(role(p)||"—"),esc(p.added_at),counts.has(p.added_at)?fmt(counts.get(p.added_at)):"—"]));
    }
    host.innerHTML=panel("Track listening lifecycle","Observed events and inferred phases are separate. A missing event does not prove that you did not listen.",stats([
        ["First known listen (UTC)",date(result.first)],["Last observed play",date(result.last)],["Historical peak week",result.peak?result.peak.week+" · "+hours(result.peak.ms):"—"],
        ["Peak weekly play count",result.frequency_peak?result.frequency_peak.week+" · "+fmt(result.frequency_peak.plays):"—"],
        ["Adoption window (inferred)",result.adoption?result.adoption.start+" – "+result.adoption.end:"—"],
        ["Days to first intensive period",num(result.metrics.first_intensive_delay_days)],["Mean intensive period (weeks)",num(result.metrics.mean_intensive_weeks)],
        ["Intensive cycles",fmt(result.metrics.cycles)],["Observed rediscoveries",fmt(result.metrics.rediscoveries)],["Longest qualified dormant interval (days)",num(result.metrics.longest_dormancy_days)],
        ["Unverified long gaps",fmt(result.unverified_gap_count)],["Adaptive dormancy threshold (days)",num(result.gap_threshold_days)],["Adaptive intensity threshold (listening share)",result.intensity_threshold==null?"—":percent(result.intensity_threshold)]
    ])+(!result.plays?'<p>'+tr("No positive playback of this identity was observed in the available archive.")+'</p>':"")+(result.insufficient_evidence?'<p>'+tr("Insufficient active weeks for reliable intensity inference (at least four required).")+'</p>':"")+
        (result.ongoing_gap?'<p>'+tr("Open absence at the archive end, not necessarily today.")+' '+esc(fmt(result.ongoing_gap.days,1))+' '+tr("Days")+' · '+tr(result.ongoing_gap.qualified?"Coverage-qualified gap":"Insufficient coverage")+'</p>':"")+
        '<div class="movement-controls"><label>'+tr("Granularity")+'<select id="lifecycle-granularity">'+choices.map(([v,l])=>'<option value="'+v+'" '+(v===granularity?"selected":"")+'>'+tr(l)+'</option>').join("")+'</select></label>'+selectYear()+'<label>'+tr("Metric")+'<select id="lifecycle-metric"><option value="ms">'+tr("Listening time")+'</option><option value="plays">'+tr("Plays with listening time")+'</option></select></label><label><input id="lifecycle-markers" type="checkbox" checked> '+tr("Show dated event markers")+'</label></div><div id="lifecycle-chart-result"></div>'+
        '<p class="movement-note">'+tr("Green shading: inferred intensity; muted shading: qualified gaps; lines: playback bounds, peak, returns and dated playlist additions.")+'</p><details><summary>'+tr("Observed period data")+'</summary><div id="lifecycle-period-table"></div></details>')+
        panel("Inferred phases","Weekly descriptive thresholds; not a diagnosis of preference or emotion.",table(["Phase","Start date","End date","Weeks","Listening time","Relative to historical share peak"],result.episodes.map(p=>[tr(phases[p.phase]),esc(p.start),esc(p.end),fmt(p.weeks),hours(p.ms),percent(p.relative_to_historical_peak)]))+
        (result.declines.length?table(["Phase","Start date","End date"],result.declines.map(p=>[tr("Decline (inferred)"),esc(p.start),esc(p.end)])):"")+
        (result.returns.length?table(["Last observed play","Observed return date","Gap (days)","Observed week coverage"],result.returns.map(g=>[esc(date(g.from)),esc(date(g.to)),fmt(g.days,1),percent(g.coverage)])):""))+
        panel("Dated playlist events","Current dated memberships only; additions never determine listening phases.",'<div class="movement-controls">'+roleChoice("lifecycle-selection","Selection playlist")+roleChoice("lifecycle-archive","Archiving playlist")+'</div><p>'+tr("Playlist roles are local display annotations for this view; they do not change statistics or the archive.")+'</p><div id="lifecycle-additions-table"></div>');
    const gran=host.querySelector("#lifecycle-granularity"),yr=host.querySelector("#lifecycle-year"),met=host.querySelector("#lifecycle-metric"),marker=host.querySelector("#lifecycle-markers");
    const sel=host.querySelector("#lifecycle-selection"),arc=host.querySelector("#lifecycle-archive");
    sel.onchange=()=>{selection=sel.value;if(selection&&selection===archive){archive="";arc.value="";}draw();};
    arc.onchange=()=>{archive=arc.value;if(archive&&archive===selection){selection="";sel.value="";}draw();};
    gran.onchange=()=>{granularity=gran.value;if(granularity==="daily"&&!year){year=years.at(-1)||"";yr.value=year;}draw();};
    yr.onchange=()=>{year=yr.value;draw();};met.onchange=()=>{metric=met.value;draw();};marker.onchange=()=>{markers=marker.checked;draw();};draw();
}

let pendingPlaylist=null,pendingEvolution=null;
let selectedWrappedYear="";
async function wrappedView(ticket){
    const [totals,details]=await Promise.all([api("wrapped"),api("wrapped-details")]);if(ticket!==run)return;
    const years=[...new Set([...totals,...details].map(x=>x.year))].sort((a,b)=>b-a);
    const y=Number(selectedWrappedYear)||years[0]||new Date().getFullYear(),w=details.find(x=>x.year===y)||{},minutes=totals.find(x=>x.year===y)?.minutes;
    const categories=[["artists","Artists"],["tracks","Tracks"],["albums","Albums"]];
    const show=categories.filter(([k])=>w[k]?.length).map(([k,label])=>panel(label,"",table(["Rank","Name","Artist"],w[k].map((r,i)=>[fmt(i+1),esc(r.name),esc(r.artist)])))).join("");
    const controls='<form id="wrapped-year-form" class="toolbar"><label>'+tr("Year")+' <input type="number" min="1" max="9999" name="year" required value="'+y+'"></label><button>'+tr("Apply")+'</button></form><div class="toolbar">'+years.map(v=>'<button data-wrapped-year="'+v+'" '+(v===y?'aria-current="true"':"")+'>'+v+'</button>').join("")+'</div>';
    const edit=production?"":panel("Edit official rankings","Enter only ranks actually shown by Spotify, in order. One entry per line; optionally separate track or album and artist with a tab. Blank lists mean no saved ranks.",
        '<form id="wrapped-detail-form" data-year="'+y+'">'+categories.map(([k,label])=>'<label class="wrapped-field">'+tr(label)+'<textarea name="'+k+'" rows="5" maxlength="7000">'+esc((w[k]||[]).map(r=>r.name+(r.artist?"\t"+r.artist:"")).join("\n"))+'</textarea></label>').join("")+'<button class="primary">'+tr("Save official rankings")+'</button></form><p>'+tr("Official minutes can be edited in Import data.")+'</p>');
    root.innerHTML=panel("Official Wrapped archive","Manually transcribed official figures; never merged into calculated listening statistics.",controls+stat("Year",y)+stat("Minutes listened",minutes==null?"—":fmt(minutes)))+(show||empty("No saved official rankings for this year."))+edit;
    const changeYear=value=>{selectedWrappedYear=value;root.innerHTML=loading();refresh();};
    $("#wrapped-year-form").onsubmit=e=>{e.preventDefault();changeYear(new FormData(e.target).get("year"));};
    root.querySelectorAll("[data-wrapped-year]").forEach(b=>b.onclick=()=>changeYear(b.dataset.wrappedYear));
    if(!production)$("#wrapped-detail-form").onsubmit=async e=>{
        e.preventDefault();const f=new FormData(e.target),value={year:y};
        for(const [k] of categories)value[k]=String(f.get(k)).split(/\r?\n/).filter(v=>v.trim()).map(v=>{const [name,...artist]=v.split("\t");return {name,artist:k==="artists"?null:artist.join(" ").trim()||null};});
        const button=e.target.querySelector("button");button.disabled=true;
        try{await api("wrapped-details",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(value)});await refresh();$("#status").textContent=t("Wrapped saved.");}catch(err){$("#status").textContent=translateError(err);}finally{button.disabled=false;}
    };
}
async function downloadFullReport(s,ticket,button){
    button.disabled=true;button.classList.add("is-loading");button.setAttribute("aria-busy","true");$("#status").textContent=t("Preparing report…");
    const filters={year:"all",since:s.start_a,until:s.end_a,tz:s.tz,metric:s.metric};
    try{
        const stats=await api("stats?"+new URLSearchParams(filters));
        const insights=await analysisRequest("insights",filters),history=await analysisRequest("history",filters),decades=await analysisRequest("decades",{start_a:s.start_a,end_a:s.end_a,tz:s.tz});
        const wrapped=await api("wrapped"),details=await api("wrapped-details");
        if(ticket!==run)return;
        const html=buildReport({stats,insights,history,decades,wrapped,details,start:s.start_a,end:s.end_a,tz:s.tz,metric:s.metric,fictional:demoActive},t,document.documentElement.lang);
        downloadBlob(new Blob([html],{type:"text/html;charset=utf-8"}),"music-archive-report-"+s.start_a+"-"+s.end_a+".html");
        $("#status").textContent=t("Report prepared.");
    }catch(err){if(ticket===run)$("#status").textContent=translateError(err);}finally{button.disabled=false;button.classList.remove("is-loading");button.removeAttribute("aria-busy");}
}

async function recapView(ticket){
    const years=data.available_years||[];
    if(!years.length){root.innerHTML=missing();return;}
    if(!recapSettings){const y=years.at(-1);recapSettings={start_a:y+"-01-01",end_a:y+"-12-31",tz:$("#tz").value,metric:"ms",limit:"5",format:"story",palette:document.documentElement.dataset.theme||"mint",artists:true,tracks:true,albums:false};}
    const s=recapSettings;
    const checked=(name,label)=>'<label class="recap-check"><input type="checkbox" name="'+name+'" '+(s[name]?"checked":"")+'>'+tr(label)+'</label>';
    root.innerHTML=panel("Create your music recap","Calculated from your recorded listening history, not official Spotify Wrapped results.",
        '<form id="recap-form"><div class="movement-controls"><label>'+tr("Start date")+'<input type="date" name="start_a" value="'+esc(s.start_a)+'" required></label><label>'+tr("End date")+'<input type="date" name="end_a" value="'+esc(s.end_a)+'" required></label><label>'+tr("Time zone")+'<input name="tz" value="'+esc(s.tz)+'" required></label>'+choice("metric","Sort by",[["ms","Time listened"],["plays","Plays with listening time"]],s.metric)+choice("limit","Ranking size",[[5,"Top 5"],[10,"Top 10"]],s.limit)+choice("format","Image format",[["story","Story · 1080 × 1920"],["square","Square · 1080 × 1080"],["landscape","Landscape · 1920 × 1080"]],s.format)+choice("palette","Accent",[["mint","Mint"],["copper","Copper"]],s.palette)+'<button class="primary">'+tr("Generate recap")+'</button></div><div class="toolbar recap-checks">'+checked("artists","Artists")+checked("tracks","Tracks")+checked("albums","Albums")+'</div></form>')+'<div id="recap-result" aria-live="polite">'+loading()+'</div>';
    $("#recap-form").onsubmit=e=>{e.preventDefault();const f=new FormData(e.target);recapSettings={...Object.fromEntries(f),artists:f.has("artists"),tracks:f.has("tracks"),albums:f.has("albums")};$("#recap-result").innerHTML=loading();refresh();};
    const params={start_a:s.start_a,end_a:s.end_a,tz:s.tz,metric:s.metric,limit:s.limit};
    const [a,decades]=await Promise.all([analysisRequest("recap",params),analysisRequest("decades",params)]);
    if(ticket!==run)return;
    const target=$("#recap-result");
    if(!a.plays){target.innerHTML=empty("No listening events in this period");return;}
    const labels={title:t("My music recap"),time:t("Minutes listened"),minutes:fmt(Math.round(a.ms/60000)),artists:t("Artists"),tracks:t("Tracks"),days:t("Active listening days"),artistCount:fmt(a.distinct_artists),trackCount:fmt(a.distinct_tracks),dayCount:fmt(a.active_days),topArtists:t("Artists"),topTracks:t("Tracks"),topAlbums:t("Albums"),partial:t("Partial archive coverage · Music Archive"),source:t("Calculated from imported listening history"),metric:t(s.metric==="ms"?"Ranked by listening time":"Ranked by positive-duration listens")};
    const decadeRows=decades.decades.map(r=>[String(r.decade)+"s",hours(r.ms),fmt(r.plays),percent(r.ms/decades.total_ms)]);
    target.innerHTML=(a.partial?'<div class="notice">'+tr("One or both periods extend outside the recorded archive. Results may be incomplete.")+'</div>':"")+panel("Recap preview","Download a PNG created locally in your browser.",'<canvas id="recap-canvas" class="recap-canvas" role="img" aria-label="'+tr("Recap preview")+'"></canvas><div class="toolbar recap-checks"><button id="recap-png" class="primary">'+tr("Download PNG")+'</button><button id="recap-csv">'+tr("Download CSV")+'</button><button id="full-report">'+tr("Download complete report")+'</button></div>')+
        panel("Recap data","The same statistics as the image, available as text.",stat("Total listening time",hours(a.ms))+stat("Plays with listening time",fmt(a.plays))+stat("Tracks played",fmt(a.distinct_tracks))+stat("Artists listened to",fmt(a.distinct_artists))+stat("Active listening days",fmt(a.active_days))+[["artists","Artists"],["tracks","Tracks"],["albums","Albums"]].filter(([kind])=>s[kind]).map(([kind,label])=>'<h3 class="recap-subhead">'+tr(label)+'</h3>'+table(["Rank","Name","Time listened","Plays with listening time"],a[kind].map((r,i)=>[fmt(i+1),esc(r.name)+(r.artist?'<small>'+esc(r.artist)+'</small>':""),hours(r.ms),fmt(r.plays)]))).join(""))+
        panel("Listening by album release decade","Exact Spotify track URI match against imported playlist release dates. Missing or conflicting dates remain separate.",stat("Listening time with matched release decade",percent(decades.matched_ms/decades.total_ms))+stat("Unknown release date",hours(decades.unknown_ms))+stat("Conflicting release decades",hours(decades.ambiguous_ms))+table(["Decade","Time listened","Plays with listening time","Share of listening time"],decadeRows));
    const canvas=$("#recap-canvas");drawRecap(canvas,a,s,labels);
    $("#full-report").onclick=e=>downloadFullReport({...s},ticket,e.currentTarget);
    $("#recap-png").onclick=()=>canvas.toBlob(blob=>{if(blob)downloadBlob(blob,"music-archive-"+s.start_a+"-"+s.end_a+".png");},"image/png");
    $("#recap-csv").onclick=()=>{const rows=[["Music Archive",a.start,a.end,a.tz],["Coverage start",a.coverage_start],["Coverage end",a.coverage_end],["Listening milliseconds",a.ms],["Positive events",a.plays],["Distinct tracks",a.distinct_tracks],["Distinct artists",a.distinct_artists],["Active days",a.active_days],[],["Category","Rank","Name","Artist","Listening milliseconds","Positive events"]];
        for(const [kind,enabled] of [["artists",s.artists],["tracks",s.tracks],["albums",s.albums]])if(enabled)a[kind].forEach((r,i)=>rows.push([kind,i+1,r.name,r.artist,r.ms,r.plays]));
        rows.push([],["Release decade","Listening milliseconds","Positive events"],...decades.decades.map(r=>[r.decade,r.ms,r.plays]),["Unknown",decades.unknown_ms],["Conflicting",decades.ambiguous_ms]);downloadCsv(rows,"music-archive-recap.csv");};
}

let demoActive=false;
function setDemo(active){demoActive=active;$("#demo-banner").hidden=!active;}
// Monotonic UI clock, independent of worker progress and route rendering.
function startImportClock(initialPhase){
    const progress=$("#import-progress"),bar=$("#import-bar"),label=$("#import-progress-text"),elapsed=$("#import-elapsed");
    const start=performance.now();
    const duration=()=>{
        const seconds=Math.max(0,Math.floor((performance.now()-start)/1000));
        const minutes=Math.floor(seconds/60),h=Math.floor(minutes/60);
        return (h?String(h)+":":"")+String(minutes%60).padStart(2,"0")+":"+String(seconds%60).padStart(2,"0");
    };
    const tick=()=>{const value=t("Elapsed: {duration}",{duration:duration()});if(elapsed.textContent!==value)elapsed.textContent=value;};
    const phase=key=>{bar.removeAttribute("value");label.textContent=t(key);};
    progress.hidden=false;phase(initialPhase);tick();
    const timer=setInterval(tick,250);
    return {bar,label,phase,duration,stop(){clearInterval(timer);progress.hidden=true;bar.removeAttribute("value");}};
}
function imports(){
    root.innerHTML=(localMode?panel("Explore with demo data","Fictional listening history and playlists. Only available in an empty session.",'<button id="load-demo" '+(demoActive?"disabled":"")+' >'+tr("Load fictional demo")+'</button>'):"")+panel("Choose your source","",'<div class="source-grid"><div class="source"><h3>'+tr("Spotify Extended Streaming History")+'</h3><p>'+tr("Full listening history (JSON or ZIP). Request it from Spotify privacy settings.")+'</p><a class="text-button" href="https://www.spotify.com/account/privacy/" target="_blank" rel="noopener noreferrer">'+tr("Request Spotify data")+' ↗</a></div><div class="source"><h3>'+tr("Exportify playlists")+'</h3><p>'+tr("Export individual playlists as CSV or all playlists as a ZIP archive.")+'</p><a class="text-button" href="https://exportify.app/" target="_blank" rel="noopener noreferrer">'+tr("Open Exportify")+' ↗</a></div></div>')+
        panel("Import archives","Select CSV, JSON or ZIP files. You can import several files at once.",'<form id="upload" class="upload"><div class="file-picker"><input type="file" id="files" accept=".csv,.json,.zip" multiple required><label class="button" for="files">'+tr("Choose files")+'</label><span id="filecount">'+tr("No file selected")+'</span></div><p>'+tr("Identical listening events are deduplicated. Changed playlists with the same filename retain a new historical version.")+'</p><button class="primary">'+tr("Import selected files")+'</button></form>')+
        panel("Wrapped archive","Optional official minutes",'<form id="wrapped" class="toolbar"><input name="year" type="number" min="1000" max="9999" placeholder="'+tr("Year")+'" aria-label="'+tr("Year")+'" required><input name="minutes" type="number" min="0" max="600000" placeholder="'+tr("Minutes")+'" aria-label="'+tr("Minutes")+'" required><button>'+tr("Save")+'</button></form>'+bars(wrappedSeries()))+
        panel("Privacy",localMode?"Temporary demo":"Private administration",'<p>'+tr(localMode?"Files are processed in memory only. Reloading, closing or leaving the page discards all imported data. Only language and accent preferences are remembered.":"Files are imported into your private working archive. Review the changes before publishing them.")+'</p>'+(localMode?'<button style="margin-top:14px" id="clear-local">'+tr("Delete local data")+'</button>':""))+(localMode?panel("Backup & restore","Optional manual backup file. Nothing is saved automatically.",'<div class="toolbar"><button id="backup">'+tr("Download backup")+'</button><button id="backup-gzip">'+tr("Download compressed backup")+'</button><button id="restore-trigger">'+tr("Restore backup")+'</button><input type="file" id="restore-file" accept=".json,.gz,application/gzip" hidden></div><p>'+tr("Restoring replaces the current temporary session. A downloaded backup is a personal file on your device.")+'</p>'):"");
    if(!localMode&&!production){
        const area=document.createElement("div");
        area.innerHTML=panel("Publish archive","Publish the working archive after review. The previous public version is retained.",'<div class="toolbar"><button class="primary" id="publish-archive" disabled>'+tr("Publish public archive")+'</button><button id="restore-public" disabled>'+tr("Restore previous public archive")+'</button><button id="refresh-public" disabled>'+tr("Refresh public statistics")+'</button></div><p role="status" aria-live="polite" id="publication-controls-status"></p><button id="retry-publication-status" hidden>'+tr("Retry publication status")+'</button><p role="status" aria-live="polite" id="publication-status"></p>');
        root.append(area);
        const buttons=["#publish-archive","#restore-public","#refresh-public"].map(id=>area.querySelector(id)),
            status=area.querySelector("#publication-status"),controlsStatus=area.querySelector("#publication-controls-status"),
            retry=area.querySelector("#retry-publication-status");
        async function updateControls(){
            buttons.forEach(b=>b.disabled=true);
            retry.hidden=true;
            controlsStatus.textContent=t("Checking publication status…");
            try{
                const value=await api("publication");
                if(!area.isConnected)return;
                area.hidden=!value.enabled;
                buttons[0].disabled=!value.enabled;buttons[1].disabled=!value.enabled||!value.previous_available;buttons[2].disabled=!value.enabled||!value.published;
                controlsStatus.textContent="";
            }catch(error){
                if(!area.isConnected)return;
                area.hidden=false;
                controlsStatus.textContent=t("Publication status unavailable.")+" "+translateError(error);
                retry.hidden=false;
            }
        }
        retry.onclick=()=>{if(!importing)void updateControls();};
        void updateControls();
        const actions=[
            ["publication","Publish this working archive to the public site?","Publishing archive…","Archive published: {n} events, {p} playlists."],
            ["publication/restore","Restore the previous public archive? Your working archive will not change.","Restoring public archive…","Public archive restored: {n} events, {p} playlists."],
            ["publication/precompute","Refresh public precomputed statistics? This may take several minutes.","Preparing public statistics…",null]
        ];
        buttons.forEach((button,i)=>button.onclick=async()=>{
            const [path,question,progress,done]=actions[i];
            if(importing||!confirm(t(question)))return;
            importing=true;buttons.forEach(b=>b.disabled=true);status.textContent=t(progress);
            try{
                const result=await api(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirm:true})});
                status.textContent=done?t(done,{n:fmt(result.events),p:fmt(result.playlists)})+(result.durable?"":" "+t("Publication completed; disk synchronization could not be confirmed.")):t("Statistics prepared: {n} dashboards, {p} analyses.",{n:fmt(result.dashboard),p:fmt(result.analysis)});
            }catch(error){status.textContent=translateError(error);}
            finally{importing=false;if(area.isConnected)await updateControls();}
        });
    }
    if(localMode){
        $("#load-demo").onclick=async()=>{if(importing)return;importing=true;try{await api("demo",{method:"POST"});setDemo(true);location.hash="overview";}catch(err){$("#status").textContent=translateError(err);}finally{importing=false;}};
        const backupDownload=async compressed=>{if(importing)return;importing=true;try{$("#status").textContent=t("Preparing backup…");const blob=await api(compressed?"backup?format=gzip":"backup");downloadBlob(blob,"music-archive-backup-"+new Date().toISOString().slice(0,10)+(compressed?".json.gz":".json"));$("#status").textContent=t("Backup prepared.");}catch(err){$("#status").textContent=translateError(err);}finally{importing=false;}};
        $("#backup").onclick=()=>backupDownload(false);
        $("#backup-gzip").onclick=()=>backupDownload(true);
        $("#restore-trigger").onclick=()=>{if(!importing)$("#restore-file").click();};
        $("#restore-file").onchange=async e=>{const file=e.target.files[0];if(!file||importing)return;if(!confirm(t("Replace all local data with this backup?"))){e.target.value="";return;}importing=true;const clock=startImportClock("Restoring backup…");try{$("#status").textContent=t("Restoring backup…");await api("restore",{method:"POST",body:file});setDemo(false);clock.phase("Refreshing dashboard…");await refresh();$("#status").textContent=t("Backup restored.")+" — "+t("Elapsed: {duration}",{duration:clock.duration()});}catch(err){$("#status").textContent=translateError(err)+" — "+t("Elapsed: {duration}",{duration:clock.duration()});}finally{clock.stop();importing=false;e.target.value="";}};
    }
    $("#files").onchange=e=>{$("#filecount").textContent=e.target.files.length?t("{n} files selected",{n:fmt(e.target.files.length)}):t("No file selected");};
    if(localMode)$("#clear-local").onclick=async()=>{if(importing||!confirm(t("Delete every imported playlist, listening event and Wrapped total from this browser?")))return;try{await clearLocalData();setDemo(false);await refresh();$("#status").textContent=t("Local data deleted.");}catch(err){$("#status").textContent=translateError(err);}};
    $("#upload").onsubmit=async e=>{
        e.preventDefault();if(importing)return;importing=true;
        const btn=e.target.querySelector("button"),files=Array.from($("#files").files),messages=[];btn.disabled=true;
        const clock=startImportClock("Reading file…"),{bar,label}=clock;
        let rateKey=null,rateStart=0;
        const show=(i,file,p)=>{const prefix=t("File {n} of {total}: {file}",{n:fmt(i+1),total:fmt(files.length),file:file.name});
            const member=p?t("Archive member {n} of {total}: {file}",{n:fmt(p.entry),total:fmt(p.totalEntries),file:p.name}):"";
            const stages={history:"History records processed: {n} / {total}",validate:"Validating staged events: {n} / {total}",commit:"Committing events: {n} / {total}"};
            const known=p&&Object.hasOwn(stages,p.stage)&&Number.isSafeInteger(p.done)&&Number.isSafeInteger(p.total)&&p.done>=0&&p.done<=p.total;
            const key=known?i+":"+p.entry+":"+p.stage:null,now=performance.now();
            if(key!==rateKey||p?.done===0){rateKey=key;rateStart=now;}
            const seconds=(now-rateStart)/1000;
            const rate=known&&p.stage==="history"&&p.done>0&&seconds>=1?t("Processing rate: {n} records/s",{n:fmt(Math.round(p.done/seconds))}):"";
            const phase=known?t(stages[p.stage],{n:fmt(p.done),total:fmt(p.total)}):t("Reading file…");
            const fraction=known&&p.total>0?t("{n}% of this phase",{n:fmt(Math.floor(100*p.done/p.total))}):"";
            label.textContent=[prefix,member,phase,fraction,rate].filter(Boolean).join(" — ");
            if(known&&p.total>0){bar.max=p.total;bar.value=p.done;}else bar.removeAttribute("value");};
        try{
            for(const [i,file] of files.entries()){
                show(i,file);$("#status").textContent=t("Importing {file}…",{file:file.name});
                try{const r=await api("import?filename="+encodeURIComponent(file.name),{method:"POST",body:file},p=>show(i,file,p));messages.push(t("{file}: {entries} entries, {plays} new events, {excluded} excluded, {albums} saved albums",{file:file.name,entries:fmt(r.entries),plays:fmt(r.plays),excluded:fmt(r.excluded),albums:fmt(r.saved_albums)})+(Number.isInteger(r.duplicates)?" · "+t("{n} duplicate events",{n:fmt(r.duplicates)}):""),...r.warnings);}
                catch(err){messages.push(file.name+": "+t("Import failed")+" — "+translateError(err));}
            }
            clock.phase("Refreshing dashboard…");
            await refresh();$("#status").textContent=[...messages,t("Import processing finished in {duration}.",{duration:clock.duration()})].join("\n");
        }finally{clock.stop();importing=false;btn.disabled=false;}
    };
    $("#wrapped").onsubmit=async e=>{e.preventDefault();if(importing)return;const f=new FormData(e.target);try{await api("wrapped",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({[f.get("year")]:Number(f.get("minutes"))})});await refresh();$("#status").textContent=t("Wrapped saved.");}catch(err){$("#status").textContent=translateError(err);}};
}

let researchTab="quality",researchId="",researchMode="",researchQuery="",researchOffset=0,researchDays="180",researchType="tracks",researchDay="",researchZone="UTC",researchProfileType="";
const researchTabs=[["quality","Data quality"],["collection-listening","Collection vs listening"],["genealogy","Playlist genealogy"],["track-candidates","Track identities"],["archaeology","Musical archaeology"],["time-machine","Time machine"],["musical-eras","Musical eras"],["musical-dna","Musical DNA"],["musical-chaos","Musical chaos"],["classifications","Music classifications"],["lifecycle","Listening lifecycle"],["concentration","Listening concentration"],["playlist-diversity","Playlist diversity"]];
const researchModes={
    "collection-listening":[["unobserved","Not observed in history"],["matched","Observed in history"],["outside","Outside collection"]],
    genealogy:[["shared","Shared tracks"],["exclusive","Exclusive tracks"]],
    "track-candidates":[["all","All candidates"],["isrc","Shared ISRC"],["metadata","Matching metadata"],["family","Possible version family"],["local","Local / Spotify candidates"]],
    archaeology:[["rediscovered","Observed rediscoveries"],["inactive","Long absence"]],
    "musical-chaos":[["playlist","Playlist order"],["listening","Observed listening order"]],
    classifications:[["listening","Observed listening order"],["playlist","Playlist order"]],
    lifecycle:[["tracks","Tracks"],["artists","Artists"]],
    concentration:[["tracks","Tracks"],["artists","Artists"]],
    "playlist-diversity":[["entries","Entries"],["unique","Distinct observed identities"],["artists","Artist credits"],["effective","Effective identities"],["evenness","Normalized entropy"],["duplicates","Duplicate entry share"],["local","Local URI"]]
};
const showMaybe=x=>x==null?"—":esc(x);
const reviewLabels={"same-recording":"Owner: same recording","different-recording":"Owner: different recording","related-version":"Owner: related version","uncertain":"Owner: uncertain"};
let researchNotesBusy=false;
const researchMeter=(label,value)=>'<div class="research-meter"><span>'+tr(label)+'</span><meter min="0" max="1" value="'+value+'" aria-label="'+tr(label)+'"></meter><strong>'+percent(value)+'</strong></div>';
async function researchView(ticket){
    const tab=researchTab,profile=["musical-eras","musical-dna"].includes(tab),chaos=tab==="musical-chaos",classification=tab==="classifications",lifecycle=tab==="lifecycle",concentration=tab==="concentration",orderedView=chaos||classification||lifecycle||concentration;
    const modes=researchModes[tab]||[];
    if(modes.length&&!modes.some(([v])=>v===researchMode))researchMode=modes[0][0];
    const scoped=["collection-listening","genealogy","track-candidates"].includes(tab)||orderedView&&researchMode==="playlist";
    const collections=scoped?await api("playlists"):[];
    if(ticket!==run)return;
    if(scoped&&researchId&&!collections.some(x=>String(x.id)===researchId))researchId="";
    const single=tab==="genealogy"||orderedView;
    if(single&&!researchId&&collections.length)researchId=String(collections[0].id);
    const selectScope=scoped?choice("id","Collection",[...(single?[]:[["","All collections"]]),...collections.map(x=>[String(x.id),playlistLabel(x)])],researchId):"";
    const profileTypes=tab==="musical-eras"?[["eras","Detected eras"],["transitions","Monthly transitions"],["drift","Gradual drift signals"]]:[["years","Annual profiles"],["persistent","Recurring artists"],["movement","Recent share changes"]];
    if(profile&&!profileTypes.some(([v])=>v===researchProfileType))researchProfileType=profileTypes[0][0];
    if(!researchDay)researchDay=new Date().toISOString().slice(0,10);
    const dimensionOptions=[["genre","Genre"],["subgenre","Subgenre"],["language","Language"]];
    if(classification&&!dimensionOptions.some(([v])=>v===researchProfileType))researchProfileType="genre";
    const lifecycleTypes=[["years","Annual profiles"],["cohorts","Return cohorts"]];
    if(lifecycle&&!lifecycleTypes.some(([v])=>v===researchProfileType))researchProfileType="years";
    const concentrationMetrics=[["ms","Listening time"],["plays","Positive-duration events"]];
    if(concentration&&!concentrationMetrics.some(([v])=>v===researchProfileType))researchProfileType="ms";
    const controls=(orderedView?choice("mode","View",modes,researchMode):"")+selectScope+(!orderedView&&modes.length?choice("mode","View",modes,researchMode)+'<label>'+tr("Search")+' <input name="q" maxlength="500" value="'+esc(researchQuery)+'"></label>':"")+
        (profile?choice("profile_type","View",profileTypes,researchProfileType):"")+(classification?choice("profile_type","Classification dimension",dimensionOptions,researchProfileType):"")+(lifecycle?choice("profile_type","View",lifecycleTypes,researchProfileType):"")+(concentration?choice("profile_type","Metric",concentrationMetrics,researchProfileType):"")+
        (tab==="archaeology"?choice("type","Ranking category",[["tracks","Tracks"],["artists","Artists"]],researchType)+choice("limit","Absence threshold",["90","180","365","730"].map(n=>[n,n+" "+t("Days")]),researchDays):"")+
        (tab==="time-machine"?'<label>'+tr("Calendar date")+' <input type="date" name="start_a" required value="'+esc(researchDay)+'"></label>':"")+
        (["quality","time-machine"].includes(tab)||profile||classification||lifecycle||concentration?'<label>'+tr("Time zone")+' <input name="tz" maxlength="100" required value="'+esc(researchZone)+'"></label>':"");
    root.innerHTML=toggle("research-tabs",researchTabs,tab)+panel(researchTabs.find(x=>x[0]===tab)[1],"All imported observations; global listening filters do not apply.",
        '<form id="research-form" class="movement-controls">'+controls+'<button class="primary">'+tr("Apply")+'</button></form>')+'<div id="research-results" aria-live="polite">'+loading()+'</div>';
    bindToggle("research-tabs",v=>{researchTab=v;researchId="";researchMode="";researchQuery="";researchProfileType="";researchOffset=0;refresh();});
    $("#research-form").onsubmit=e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.target));researchId=f.id??researchId;researchMode=f.mode??researchMode;researchQuery=f.q??researchQuery;researchDays=f.limit??researchDays;researchType=f.type??researchType;researchDay=f.start_a??researchDay;researchZone=f.tz??researchZone;researchProfileType=f.profile_type??researchProfileType;researchOffset=0;refresh();};
    const params={offset:researchOffset};
    if(scoped)params.id=researchId;
    if(modes.length){params.mode=researchMode;if(!orderedView)params.q=researchQuery;}
    if(profile){params.mode=tab==="musical-eras"?"eras":"dna";params.type=researchProfileType;}
    if(tab==="archaeology"){params.limit=researchDays;params.type=researchType;}
    if(tab==="time-machine")params.start_a=researchDay;
    if(classification||lifecycle)params.type=researchProfileType;
    if(concentration)params.metric=researchProfileType;
    if(["quality","time-machine"].includes(tab)||profile||classification||lifecycle||concentration)params.tz=researchZone;
    const a=await analysisRequest(profile?"musical-profile":tab,params);if(ticket!==run)return;
    const annotated=tab==="musical-eras"||tab==="track-candidates"||classification;
    const noteSection=tab==="musical-eras"?"eras":tab==="track-candidates"?"reviews":"classifications";
    let notes=annotated?await api("research-notes"+(localMode?"":"?section="+noteSection)):null;if(ticket!==run)return;
    const editable=annotated&&localMode&&!demoActive;
    const labelsByEra=new Map((notes?.eras||[]).map(r=>[eraKey(r),r.label]));
    const reviewsByIdentity=new Map();for(const r of notes?.reviews||[]){if(!reviewsByIdentity.has(r.a))reviewsByIdentity.set(r.a,[]);reviewsByIdentity.get(r.a).push(r);}
    async function saveNotes(next){if(researchNotesBusy)return;researchNotesBusy=true;try{await api("research-notes",{method:"POST",body:JSON.stringify(next)});if(ticket===run)await refresh();}catch(e){if(ticket===run)$("#status").textContent=translateError(e);}finally{researchNotesBusy=false;}}
    const name=r=>esc(r.title)+(r.artist?' <small>'+esc(r.artist)+'</small>':"");
    const stats=values=>values.map(([k,v])=>stat(k,v)).join("");
    let html="";
    if(tab==="quality"){
        const c=a.collection,h=a.history,rate=(n,total)=>fmt(n)+" / "+fmt(total)+(total?" ("+percent(n/total)+")":"");
        const fields=[["Spotify URI",c.spotify_uri],["Local URI",c.local_uri],["Metadata-only identity",c.fallback],["Artist metadata",c.artist],["Album metadata",c.album],["ISRC",c.isrc],["Album release date",c.release],["Playlist addition date",c.addition],["Known duration",c.duration]];
        const hist=[["Spotify URI",h.spotify_uri],["Local URI",h.local_uri],["Artist metadata",h.artist],["Album metadata",h.album],["Known shuffle flag",h.shuffle],["Known platform",h.platform],["Positive-duration events",h.positive]];
        html=panel("Collection metadata","Counts refer to music entries, not unique recordings.",table(["Field","Coverage"],fields.map(([k,n])=>[tr(k),esc(rate(n,c.entries))])))+
        panel("History coverage","Missing months are unobserved, not proof of no listening.",stats([["First observed day",h.first||"—"],["Last observed day",h.last||"—"],["Observed months",fmt(a.observed_months)],["Unobserved interior months",fmt(a.unobserved_months)]])+table(["Field","Coverage"],hist.map(([k,n])=>[tr(k),esc(rate(n,h.events))]))+table(["After month","Before month","Missing months"],a.gaps.map(g=>[esc(g.after),esc(g.before),fmt(g.months)])))+
        panel("Data provenance","Genres and languages are unavailable in the current normalized imports. Dates are observations, not proof of discovery.",'<p>'+tr("Album release dates and playlist addition dates come from CSV; playback timestamps come from history JSON.")+'</p>');
    }else if(tab==="collection-listening"){
        html=panel("Collection vs listening","A missing match means not observed in the available positive-duration history, not never listened.",stats([["Collection identities",fmt(a.collection_tracks)],["Observed in history",fmt(a.matched)],["Not observed in history",fmt(a.unobserved)],["Outside collection",fmt(a.outside)],["Matched listening time",hours(a.matched_ms)],["Dated matches",fmt(a.dated_matches)],["Added before first observed play",fmt(a.added_before_observed)],["Mean signed delay (days)",a.mean_signed_delay_days==null?"—":fmt(a.mean_signed_delay_days,2)],["Median signed delay (days)",a.median_signed_delay_days==null?"—":fmt(a.median_signed_delay_days,2)],["Dated matches added on or after first observed play",fmt(a.nonnegative_dated_matches)],["Mean post-listen addition delay (days)",a.mean_post_listen_delay_days==null?"—":fmt(a.mean_post_listen_delay_days,2)],["Median post-listen addition delay (days)",a.median_post_listen_delay_days==null?"—":fmt(a.median_post_listen_delay_days,2)],["Observed plays before addition",fmt(a.plays_before_addition)]]))+
        panel("Largest addition days","Top 20 UTC days by distinct identities with their earliest dated current membership in this scope. Not a complete record of past additions.",stats([["Dated collection identities",fmt(a.dated_collection_tracks)],["Distinct addition days",fmt(a.addition_day_count)]])+table(["Day","Tracks"],a.largest_addition_days.map(r=>[esc(r.day),fmt(r.tracks)])))+
        panel("Track results","Dates are UTC days; delays use exact elapsed time. The addition is the earliest dated current membership in the selected scope. Negative delays may indicate missing history.",table(["Track","First observed play","Last observed play","Playlist addition date","Signed delay (days)","Observed plays before addition","Listening time"],a.rows.map(r=>[name(r),showMaybe(r.first),showMaybe(r.last),showMaybe(r.added),r.delay_days==null?"—":fmt(r.delay_days,2),r.plays_before_addition==null?"—":fmt(r.plays_before_addition),hours(r.ms)])));
    }else if(tab==="genealogy"){
        html=panel("Playlist genealogy","Shared identities indicate overlap, not confirmed ancestry.",stats([["Collection identities",fmt(a.unique)],["Exclusive tracks",fmt(a.exclusive)],["Shared tracks",fmt(a.shared)]])+table(["Collection","Shared tracks","Selected collection covered","Other collection covered","Jaccard overlap"],a.relations.map(r=>[esc(r.name),fmt(r.shared),percent(r.selected_coverage),percent(r.other_coverage),percent(r.jaccard)])))+
        panel("Directional overlap","The two bars use different denominators. Overlap does not imply historical origin.",a.relations.slice(0,12).map(r=>'<section class="research-overlap"><h3>'+esc(r.name)+'</h3>'+researchMeter("Selected collection covered",r.selected_coverage)+researchMeter("Other collection covered",r.other_coverage)+'</section>').join("")||empty())+
        panel("Track results","Collection counts include the selected collection.",table(["Track","Collections"],a.rows.map(r=>[name(r),fmt(r.collections)])));
    }else if(tab==="track-candidates"){
        const reasons={isrc:"Shared ISRC",metadata:"Matching metadata",family:"Possible version family"};
        html=panel("Track identities","Candidates are evidence for review, not confirmed equivalence. No identities are merged.",stats([["Collection identities",fmt(a.identities)],["Repeated identities",fmt(a.repeated_identities)],["Shared ISRC",fmt(a.isrc_groups)],["Matching metadata",fmt(a.metadata_groups)],["Possible version family",fmt(a.family_groups)],["Local / Spotify candidates",fmt(a.local_groups)]]))+
        panel("Candidate groups","Groups may overlap. At most 20 members per group are displayed.",a.rows.length?a.rows.map((r,i)=>{const ids=new Set(r.members.map(m=>m.id));const reviews=r.members.flatMap(m=>(reviewsByIdentity.get(m.id)||[]).filter(v=>ids.has(v.b)));const option=r.members.map(m=>'<option value="'+esc(m.id)+'">'+esc(m.title+" · "+(m.uri||m.artist||""))+'</option>').join("");return '<details class="version-group"><summary>'+esc(r.title)+' · '+tr(reasons[r.reason])+' · '+fmt(r.identities)+'</summary>'+table(["Track","URI","ISRC"],r.members.map(m=>[name(m),showMaybe(m.uri),showMaybe(m.isrc)]))+(reviews.length?table(["First identity","Second identity","Owner review"],reviews.map(v=>[esc(v.a),esc(v.b),tr(reviewLabels[v.status])])):"")+(editable?'<form class="research-review movement-controls"><label>'+tr("First identity")+'<select name="a">'+option+'</select></label><label>'+tr("Second identity")+'<select name="b">'+option+'</select></label>'+choice("status","Owner review",[["","Remove review"],...Object.entries(reviewLabels)],"uncertain")+'<button>'+tr("Save")+'</button></form>':"")+'</details>';}).join(""):empty());
    }else if(tab==="archaeology"){
        html=panel("Musical archaeology","Gaps are between positive-duration observed plays. Absence is measured at the archive's last positive play, not today.",stats([["First observed day",a.first||"—"],["Last observed day",a.last||"—"],["Observed rediscoveries",fmt(a.rediscovered)],["Long absence",fmt(a.inactive)]]))+
        panel("Track results","UTC dates; incomplete history may create apparent gaps.",table(["Name","First observed play","Last observed play","Longest qualifying gap (days)","Return date","Absence (days)","Returns"],a.rows.map(r=>[name(r),showMaybe(r.first),showMaybe(r.last),fmt(r.gap_days),showMaybe(r.gap_end),fmt(r.inactive_days),fmt(r.returns)])));
    }else if(profile){
        const pct=v=>v==null?"—":percent(v),number=v=>v==null?"—":fmt(v,1);
        const top=r=>r.top.map(x=>esc(x.name)+" ("+percent(x.share)+")").join(" · ")||"—";
        const rules=a.rules,thresholds=tr("At least {events} plays with a known artist, on {days} days, and {share} known-artist listening time. Moderate shift ≥ {moderate}; abrupt shift ≥ {abrupt}.",{events:fmt(rules.min_known_events),days:fmt(rules.min_known_days),share:percent(rules.min_known_share),moderate:percent(rules.moderate),abrupt:percent(rules.abrupt)});
        if(tab==="musical-eras"){
            const labels={first:"First qualified month",gap:"After unobserved months",sparse:"After insufficient evidence",abrupt:"Abrupt observed shift",stable:"Small observed shift",moderate:"Moderate observed shift",unavailable:"Insufficient evidence"};
            html=panel("Musical eras","Heuristic segments of observed artist listening shares; not semantic genres or confirmed life periods.",stats([["Detected eras",fmt(a.era_count)],["Qualified months",fmt(a.qualified_months)],["Insufficiently sampled months",fmt(a.sparse_months)],["Unobserved interior months",fmt(a.unobserved_months)]])+'<p>'+thresholds+'</p>');
            if(researchProfileType==="transitions")html+=panel("Monthly transitions","Total variation is the fraction of artist listening share redistributed between two adjacent qualified months.",table(["From","To","Share redistribution","Classification","Missing months"],a.rows.map(r=>[esc(r.from),esc(r.to),pct(r.distance),tr(labels[r.change]),fmt(r.missing_months)]))+a.rows.filter(r=>r.distance!==null).map(r=>'<div class="research-overlap"><h3>'+esc(r.from+" → "+r.to)+'</h3>'+researchMeter("Share redistribution",r.distance)+'</div>').join(""));
            else if(researchProfileType==="drift")html+=panel("Gradual drift signals","Two moderate monthly shifts and a net shift of at least 60% across three consecutive qualified months.",table(["From","Through","To","First shift","Second shift","Net shift"],a.rows.map(r=>[esc(r.from),esc(r.through),esc(r.to),pct(r.first),pct(r.second),pct(r.net)])));
            else html+=panel("Detected eras","A new segment begins after a gap, insufficient evidence, or an abrupt observed shift.",table(["From","To","Months","Boundary reason","Listening time","Effective artists","Top artists by known listening time","Representative tracks","Owner era name"],a.rows.map((r,i)=>[esc(r.start),esc(r.end),fmt(r.months),tr(labels[r.reason]),hours(r.ms),number(r.effective_artists),top(r),r.tracks.map(x=>esc(x.title)+(x.artist?" — "+esc(x.artist):"")+" ("+hours(x.ms)+")").join("<br>")||"—",editable?'<form class="research-era-label" data-index="'+i+'"><input name="label" maxlength="120" aria-label="'+tr("Owner era name")+'" value="'+esc(labelsByEra.get(eraKey({tz:researchZone,start:r.start,end:r.end}))||"")+'"><button>'+tr("Save")+'</button></form>':esc(labelsByEra.get(eraKey({tz:researchZone,start:r.start,end:r.end}))||"—")])));
        }else{
            html=panel("Musical DNA","Profiles use positive listening time for known artist credits. Missing years and unknown artists are not inferred.",stats([["Observed years",fmt(a.observed_years)],["Qualified years",fmt(a.qualified_years)],["Artists in every qualified year",a.persistent_count==null?"—":fmt(a.persistent_count)]])+'<p>'+thresholds+'</p>');
            if(researchProfileType==="persistent")html+=panel("Recurring artists","Presence in a qualified year is an observation, not continuous listening.",table(["Artist","Qualified years heard","Years in top five","First observed qualified year","Last observed qualified year","Listening time"],a.rows.map(r=>[esc(r.name),fmt(r.years),fmt(r.top_years),esc(r.first),esc(r.last),hours(r.ms)])));
            else if(researchProfileType==="movement")html+=panel("Recent share changes","Only the latest two adjacent qualified years are compared. Share changes are percentage points.",(a.movement_from?'<p>'+esc(a.movement_from)+' → '+esc(a.movement_to)+'</p>':empty("Insufficient evidence"))+table(["Artist","Previous share","Current share","Change (pp)"],a.rows.map(r=>[esc(r.name),pct(r.before),pct(r.after),esc((r.change>0?"+":"")+fmt(r.change*100,1))])));
            else html+=panel("Annual profiles","Redistribution is available only between adjacent qualified years.",table(["Year","Listening time","Known artist share","Effective artists","Qualified","Share redistribution","Top artists by known listening time"],a.rows.map(r=>[esc(r.year),hours(r.ms),pct(r.known_share),number(r.effective_artists),tr(r.qualified?"Yes":"No"),pct(r.previous_distance),top(r)])));
        }
    }else if(tab==="playlist-diversity"){
        const pct=v=>v==null?"—":percent(v),num=v=>v==null?"—":fmt(v,2);
        html=panel("Playlist diversity","Compare current music entries, including repeated entries. Artist credits are kept as exported; missing credits do not become a single artist.",stats([["Collections",fmt(a.collections)],["Entries",fmt(a.entries)],["Repeated entries",fmt(a.duplicates)],["Local URI",fmt(a.local)]]))+
        panel("Playlist composition","Effective artist credits use the distribution of known-credit entries. Release decades describe album metadata, not original recording dates.",table(["Collection","Entries","Distinct observed identities","Duplicate entry share","Artist credits","Artist coverage","Effective identities","Normalized entropy","Top artist credit","Observed release decades","Release date coverage","Local URI"],a.rows.map(r=>[esc(r.name),fmt(r.entries),fmt(r.unique),pct(r.duplicate_share),fmt(r.artist_credits),pct(r.artist_coverage),num(r.effective_artists),num(r.evenness),r.top_artist?esc(r.top_artist.name)+" ("+pct(r.top_artist.share)+")":"—",fmt(r.decades),pct(r.release_coverage),fmt(r.local)])));
    }else if(concentration){
        const pct=v=>v==null?"—":percent(v),num=v=>v==null?"—":fmt(v,2),count=v=>v==null?"—":fmt(v);
        const topShare=(r,p)=>pct(r.top.find(x=>x.percent===p)?.share);
        html=panel("Listening concentration","Positive-duration music observations only. Shares use known identities; unknown artists are excluded from artist shares.",stats([["Distinct observed identities",fmt(a.identities)],["Metadata coverage",pct(a.coverage)],["Effective identities",num(a.effective_identities)],["Gini coefficient",num(a.gini)],["Normalized entropy",num(a.entropy_evenness)],["Share of top 10 identities",pct(a.top10_share)],["Identities for 50% of known weight",count(a.half_identities)],["Identities for 80% of known weight",count(a.eighty_identities)]]))+
        panel("Concentration by top share","Top groups round up to whole identities. Shares are relative to known listening weight.",a.top.map(r=>'<div class="research-overlap"><h3>'+t("Top {n}% of identities",{n:r.percent})+' · '+fmt(r.count)+'</h3>'+(r.share==null?"—":researchMeter("Known share",r.share))+'</div>').join(""))+
        panel("Annual concentration","Higher Gini means a less even distribution; effective identities account for listening weight. These metrics describe observed history, not overall musical taste.",table(["Year","Distinct observed identities","Metadata coverage","Effective identities","Gini coefficient","Top 1% share","Top 10% share","Identities for 50% of known weight"],a.rows.map(r=>[esc(r.year),fmt(r.identities),pct(r.coverage),num(r.effective_identities),num(r.gini),topShare(r,1),topShare(r,10),count(r.half_identities)])));
    }else if(lifecycle){
        const pct=v=>v==null?"—":percent(v),rate=(r,n)=>[fmt(r.days),fmt(r.eligible),fmt(r.returned),fmt(r.censored),pct(r.rate)];
        const bucketLabels={"same-day":"Under 24 hours","1-7":"1–7 days","8-30":"Over 7–30 days","31-90":"Over 30–90 days","91-365":"Over 90–365 days","over-365":"Over 365 days"};
        html=panel("Listening lifecycle","First observed listening is not necessarily discovery. Only a later positive observation counts as a return.",stats([["Distinct observed identities",fmt(a.identities)],["Observed later return",fmt(a.observed_return)],["No later return observed",fmt(a.no_observed_return)],["Unknown artist events",fmt(a.unknown)],["Mean delay to second observation",a.mean_second_delay_ms==null?"—":hours(a.mean_second_delay_ms)],["Last observed day",a.last||"—"]]))+
        panel("Return horizons","Only identities with a full follow-up window before the last observed play are eligible. Missing history can hide returns.",table(["Days","Eligible identities","Observed return within window","Insufficient follow-up","Observed return rate"],a.horizons.map(rate)))+
        panel("Time to second observation","Elapsed UTC duration between first and second distinct playback-end timestamps.",bars(a.delay_buckets.map(r=>({name:t(bucketLabels[r.label]),value:r.count,label:fmt(r.count)}))));
        if(researchProfileType==="cohorts")html+=panel("Return cohorts","Cohorts are grouped by first observed local calendar year, not release year or actual discovery.",a.rows.map(r=>'<section class="version-group"><h3>'+esc(r.year)+' · '+fmt(r.identities)+'</h3>'+table(["Days","Eligible identities","Observed return within window","Insufficient follow-up","Observed return rate"],r.horizons.map(rate))+'</section>').join("")||empty());
        else html+=panel("Annual profiles","First-year listening refers to the first observed calendar year of an identity; older identities are returning identities.",table(["Year","Distinct observed identities","Newly observed identities","Returning identities","Listening time","First-year listening share"],a.rows.map(r=>[esc(r.year),fmt(r.active),fmt(r.new_identities),fmt(r.returning_identities),hours(r.ms),pct(r.first_year_share)])));
    }else if(classification){
        const pct=v=>v==null?"—":percent(v),weight=v=>a.mode==="playlist"?fmt(v):hours(v);
        const tagRows=notes.classifications.filter(r=>r.dimension===researchProfileType);
        html=panel("Music classifications","Only explicitly supplied exact-identity labels are counted. Unknown metadata is never inferred.",stats([["Annotated identities",fmt(a.annotated_identities)],["Matched annotated identities",fmt(a.matched_identities)],["Metadata coverage",pct(a.coverage)],["Known classified weight",weight(a.known_weight)],["Known transition pairs",fmt(a.known_pairs)],["Classification change rate",pct(a.change_rate)]])+
        table(["Classification label","Entries","Distinct identities","Known share","Share of all weight",...(a.mode==="listening"?["First classified listening day","Last classified listening day"]:[])],a.rows.map(r=>[esc(r.label),fmt(r.entries),fmt(r.identities),pct(r.share_known),pct(r.share_all),...(a.mode==="listening"?[showMaybe(r.first_observed_day),showMaybe(r.last_observed_day)]:[])]))+
        (a.mode==="listening"?'<p>'+tr("Classified listening dates use the selected timezone and current sourced labels. They are not verified first-ever genre discoveries.")+'</p>':""))+
        (a.mode==="listening"?panel("Annual classification profile","Only observed annual labels are shown; coverage is calculated separately.",table(["Year","Metadata coverage","Top known labels"],a.years.map(y=>[esc(y.year),pct(y.coverage),y.top.map(r=>esc(r.label)+" ("+pct(r.share_known)+")").join(" · ")||"—"]))):"")+
        panel("Classification provenance","Each exact identity and dimension has one owner-supplied label and source. Sources are not automatically verified.",(editable?'<form id="classification-edit" class="movement-controls"><label>'+tr("Exact track identity")+'<input name="identity" required maxlength="2048"></label><label>'+tr("Classification label")+'<input name="label" maxlength="120"></label><label>'+tr("Source or provenance")+'<input name="source" maxlength="500"></label><button>'+tr("Save")+'</button></form><p>'+tr("Leave the label empty to remove an existing classification.")+'</p><div class="toolbar"><button id="classification-template" type="button">'+tr("Download classification CSV template")+'</button><label>'+tr("Import classification CSV")+' <input id="classification-csv" type="file" accept=".csv,text/csv"></label></div><p>'+tr("CSV columns: identity, dimension, label, source. Existing matching identity/dimension pairs are updated; other annotations are preserved.")+'</p>':"")+table(["Exact track identity","Classification label","Source or provenance"],tagRows.slice(0,100).map(r=>[esc(r.identity),esc(r.label),esc(r.source)]))+(tagRows.length>100?'<p>'+tr("Showing the first 100 annotations; export the complete file for all records.")+'</p>':""));
    }else if(chaos){
        const pct=v=>v==null?"—":percent(v),number=v=>v==null?"—":fmt(v,1);
        html=panel("Musical chaos",a.mode==="playlist"?"Playlist adjacency counts entries in stored order, including repeated entries.":"Observed playback-end order is not a reconstruction of actual queue order.",stats([[a.mode==="playlist"?"Music entries":"Positive-duration events",fmt(a.entries)],["Distinct artists",fmt(a.distinct_artists)],["Effective artists",number(a.effective_artists)],["Top artist share",pct(a.top_artist_share)],["Known artist share",pct(a.weight?a.known_weight/a.weight:null)],["Known album decade",fmt(a.known_decade_entries)],["Eligible transitions",fmt(a.transitions)],["Artist change rate",pct(a.artist_change_rate)],["Track identity change rate",pct(a.track_change_rate)],["Album decade change rate",pct(a.decade_change_rate)],["Transitions with known artists",fmt(a.artist_pairs)],["Transitions with known decades",fmt(a.decade_pairs)]]))+
        (a.mode==="listening"?panel("Excluded transitions","Listening comparisons exclude equal-timestamp groups, overlapping observations and gaps greater than 30 minutes.",stats([["Ambiguous timestamp transitions",fmt(a.ambiguous)],["Overlapping observations",fmt(a.overlap)],["Session boundaries",fmt(a.session_breaks)]])):"")+
        panel("Album decade jumps","Album release metadata is not necessarily the original recording date. Genre and language transitions are unavailable.",table(["Decade difference (years)","Transitions"],a.decade_jumps.map(r=>[esc(r.years===40?"40+":String(r.years)),fmt(r.count)])))+
        panel("Album decade distribution",a.mode==="playlist"?"Weighted by playlist entries with a known album decade.":"Weighted by observed listening time with an unambiguous matched album decade.",table(["Album decade",a.mode==="playlist"?"Music entries":"Listening time"],a.decades.map(r=>[esc(r.decade+"s"),a.mode==="playlist"?fmt(r.weight):hours(r.weight)])));
    }else{
        html=panel("Time machine","Only years with records on this calendar day are listed. Missing years remain unknown.",stat("Observed years",fmt(a.observed_years))+(a.rows.length?a.rows.map(r=>'<section class="version-group"><h3>'+esc(r.day)+'</h3>'+stats([["Listening time",hours(r.ms)],["Positive-duration events",fmt(r.positive)]])+table(["Track","Listening time"],r.tracks.map(m=>[name(m),hours(m.ms)]))+table(["Artist","Listening time"],r.artists.map(m=>[name(m),hours(m.ms)]))+'</section>').join(""):empty()));
    }
    if(a.page_size&&a.total>0)html+='<div class="toolbar"><button id="research-prev" '+(a.offset?"":"disabled")+'>'+tr("Previous")+'</button><span>'+fmt(a.offset+1)+'–'+fmt(Math.min(a.offset+a.page_size,a.total))+' / '+fmt(a.total)+'</span><button id="research-next" '+(a.offset+a.page_size<a.total?"":"disabled")+'>'+tr("Next")+'</button></div>';
    if(annotated)html=panel("Research annotations","Owner annotations are separate from calculated statistics. Era names apply only to the exact timezone and month boundaries.",stat("Named eras",fmt(notes.counts?.eras??notes.eras.length))+stat("Reviewed identity pairs",fmt(notes.counts?.reviews??notes.reviews.length))+stat("Classification annotations",fmt(notes.counts?.classifications??notes.classifications.length))+(editable?'<div class="toolbar"><button id="notes-export">'+tr("Export annotations")+'</button><label>'+tr("Replace annotations from file")+' <input id="notes-import" type="file" accept=".json,application/json"></label></div>':""))+html;
    $("#research-results").innerHTML=html;
    if(editable){
        $("#notes-export").onclick=()=>downloadBlob(new Blob([JSON.stringify(notes)],{type:"application/json"}),"music-archive-research-notes.json");
        $("#notes-import").onchange=async e=>{const file=e.target.files[0];if(!file||researchNotesBusy)return;try{if(file.size>NOTE_BYTES)throw Error("Invalid research annotations.");const next=validateNotes(JSON.parse(await file.text()));if(confirm(t("Replace all research annotations?")))await saveNotes(next);}catch(err){$("#status").textContent=translateError(err);}finally{e.target.value="";}};
        document.querySelectorAll(".research-era-label").forEach(form=>form.onsubmit=e=>{e.preventDefault();try{const r=a.rows[Number(form.dataset.index)],label=new FormData(form).get("label").trim();saveNotes(replaceEra(notes,{tz:researchZone,start:r.start,end:r.end,label}));}catch(err){$("#status").textContent=translateError(err);}});
        if($("#classification-template"))$("#classification-template").onclick=()=>downloadBlob(new Blob(["identity,dimension,label,source\r\n"],{type:"text/csv;charset=utf-8"}),"classification-template.csv");
        if($("#classification-csv"))$("#classification-csv").onchange=async e=>{
            const file=e.target.files[0];if(!file||researchNotesBusy)return;
            if(!confirm(t("Import classifications and update matching identity/dimension pairs?"))){e.target.value="";return;}
            researchNotesBusy=true;
            try{
                const summary=await api("research-notes/classifications-csv",{method:"POST",body:file});
                if(ticket===run){await refresh();$("#status").textContent=t("Classifications imported: {added} added, {updated} updated, {unchanged} unchanged.",{added:fmt(summary.added),updated:fmt(summary.updated),unchanged:fmt(summary.unchanged)});}
            }catch(err){if(ticket===run)$("#status").textContent=translateError(err);}
            finally{researchNotesBusy=false;e.target.value="";}
        };
        if($("#classification-edit"))$("#classification-edit").onsubmit=e=>{e.preventDefault();try{const r=Object.fromEntries(new FormData(e.target));saveNotes(replaceClassification(notes,{identity:r.identity,dimension:researchProfileType,label:r.label.trim(),source:r.source.trim()}));}catch(err){$("#status").textContent=translateError(err);}};
        document.querySelectorAll(".research-review").forEach(form=>form.onsubmit=e=>{e.preventDefault();try{saveNotes(replaceReview(notes,Object.fromEntries(new FormData(form))));}catch(err){$("#status").textContent=translateError(err);}});
    }
    if($("#research-prev"))$("#research-prev").onclick=()=>{researchOffset=Math.max(0,a.offset-a.page_size);refresh();};
    if($("#research-next"))$("#research-next").onclick=()=>{researchOffset=a.offset+a.page_size;refresh();};
}

let warmTimer=null;
function stopWarmup(cancelActive=true){
    if(warmTimer!==null){clearTimeout(warmTimer);warmTimer=null;}
    if(localMode&&cancelActive)cancelLocalPrefetch();
}
function scheduleWarmup(ticket,page){
    if(!localMode||importing||document.hidden||page==="imports"||page==="wrapped")return;
    if(navigator.hardwareConcurrency&&navigator.hardwareConcurrency<=2)return;
    if(navigator.deviceMemory&&navigator.deviceMemory<=2)return;
    const make=(kind,params)=>"analysis?"+new URLSearchParams({kind,...params});
    const filters={year:$("#year").value,tz:$("#tz").value,since:$("#since").value,until:$("#until").value};
    const quality=make("quality",{offset:0,tz:researchZone});
    const concentration=make("concentration",{offset:0,mode:"tracks",metric:"ms",tz:researchZone});
    const insights=make("insights",filters),history=make("history",{...filters,id:""});
    const paths=page==="research"?[concentration,quality,insights]:page==="records"?[insights,history,quality]:[quality,insights,concentration];
    warmTimer=setTimeout(()=>{
        warmTimer=null;
        if(ticket===run&&!importing&&!document.hidden)prefetchLocal(paths);
    },1000);
}
document.addEventListener("visibilitychange",()=>{if(document.hidden)stopWarmup();});
async function refresh(){
    // The next actual worker request can reuse a matching active warm task.
    // Visibility changes still explicitly cancel all speculation.
    stopWarmup(false);
    const ticket=++run,hash=location.hash.slice(1),page=Object.hasOwn(routes,hash)&&!(production&&hash==="imports")?hash:"overview";
    viewLoading.start(ticket);
    if(production&&hash==="imports")history.replaceState(null,"","#overview");
    const [heading,description]=routes[page];
    $("#heading").textContent=t(heading);$("#description").textContent=t(description);
    $("#filterbar").hidden=["playlists","imports","movements","evolution","search","recap","multi","wrapped","research"].includes(page);
    const active=Object.hasOwn(rankNames,page)||["movements","evolution","multi"].includes(page)?"artists":page;
    document.querySelectorAll("nav a").forEach(a=>{const isActive=a.hash==="#"+active;a.classList.toggle("active",isActive);if(isActive)a.setAttribute("aria-current","page");else a.removeAttribute("aria-current");});
    const year=$("#year").value;let rendered=false;
    try{
        if(page==="research"){await researchView(ticket);rendered=true;return;}
        if(page==="wrapped"){await wrappedView(ticket);return;}
        if(page==="search"){await searchArchive(ticket);return;}
        if(page==="playlists"){await(activePlaylist?detail(ticket):playlists(ticket));rendered=true;return;}
        if(page==="imports"){const wrapped=await api("wrapped");if(ticket!==run)return;data={...data,wrapped};imports();return;}
        const params=new URLSearchParams({year:["movements","evolution","recap","multi"].includes(page)?"all":year,tz:$("#tz").value,metric:page==="overview"?"ms":metric,until:["movements","evolution","recap","multi"].includes(page)?"":$("#until").value,since:["movements","evolution","recap","multi"].includes(page)?"":$("#since").value});
        const d=await api("stats?"+params);if(ticket!==run)return;data=d;
        $("#year").innerHTML='<option value="all">'+tr("All years")+'</option>'+data.available_years.map(y=>'<option value="'+esc(y)+'">'+esc(y)+'</option>').join("");
        $("#year").value=data.available_years.includes(year)?year:"all";
        if(year!=="all"&&!data.available_years.includes(year)){await refresh();return;}
        if(page==="overview")overview();else if(page==="recap")await recapView(ticket);else if(page==="movements")await movements(ticket);else if(page==="evolution")await evolution(ticket);else if(page==="multi")await multiArtists(ticket);else if(Object.hasOwn(rankNames,page))rank(page);else if(page==="records")await records(ticket);else if(page==="playlists")await(activePlaylist?detail(ticket):playlists(ticket));else imports();
        rendered=true;
    }catch(err){if(ticket===run){
        const message=t("Error")+" — "+translateError(err);
        $("#status").textContent=message;
        // Never leave an animated placeholder behind after a failed request.
        root.querySelectorAll(".loading-placeholder").forEach(el=>{el.classList.remove("loading-placeholder");el.textContent=message;});
    }}
    finally{viewLoading.finish(ticket);if(ticket===run&&rendered)scheduleWarmup(ticket,page);}
}
$("#language").onchange=e=>{applyLanguage(e.target.value);$("#status").textContent="";refresh();};
$(".skip-link").onclick=e=>{e.preventDefault();root.focus();root.scrollIntoView({block:"start"});};
window.addEventListener("hashchange",()=>{if(location.hash==="#content"){root.focus();return;}root.innerHTML=loading();activePlaylist=pendingPlaylist;pendingPlaylist=null;if(activePlaylist!==null){offset=0;query="";libraryTab="collections";}if(pendingEvolution){evolutionSettings=null;evolutionEntity=pendingEvolution.entity;}rankQuery="";$("#status").textContent="";refresh();$("#heading").setAttribute("tabindex","-1");$("#heading").focus({preventScroll:true});window.scrollTo(0,0);});
["year","tz","until","since"].forEach(id=>$("#"+id).onchange=()=>{timelineMode=null;$("#status").textContent="";refresh();});
$("#clearfilters").onclick=()=>{$("#year").value="all";$("#tz").value="UTC";$("#until").value="";$("#since").value="";timelineMode=null;$("#status").textContent="";refresh();};
refresh();
