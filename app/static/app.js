import {localApi, clearLocalData} from "./local-api.js";
import {t, setLanguage, locale, translateError} from "./i18n.js";

const $ = s => document.querySelector(s);
const root = $("#content"), localMode = document.documentElement.dataset.mode === "local";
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
    $("#workspace-mode").textContent=t(localMode?"Browser-local workspace":"Single-user preview");
    $("#privacy-footer").textContent=t(localMode?"Your data stays in this browser":"Keep this preview private");
}
applyLanguage(readPref("music-archive-language","en"));
const api=async(path,options)=>{
    if(localMode)return localApi(path,options);
    const response=await fetch("api/"+path,options),data=await response.json();
    if(!response.ok)throw Error(typeof data.detail==="string"?data.detail:"Request failed");
    return data;
};
const routes={
    overview:["Overview","A summary of your listening history and music library."],
    artists:["Rankings","Explore the artists, tracks and albums you listen to most."],
    tracks:["Rankings","Explore the artists, tracks and albums you listen to most."],
    albums:["Rankings","Explore the artists, tracks and albums you listen to most."],
    records:["Listening","Find your most active periods and listening habits."],
    playlists:["Playlists","Browse your imported playlist snapshots."],
    imports:["Import data","Import your Spotify history and playlist files."]
};
const rankNames={artists:"Artists",tracks:"Tracks",albums:"Albums"};
let data,metric="ms",run=0,activePlaylist=null,offset=0,query="",rankQuery="",playlistQuery="",collectionFilter="all",activityTab="activity",timelineMode=null,importing=false;
const empty=(message="No data for this selection.")=>'<div class="empty">'+tr(message)+'</div>';
const panel=(title,description,body,actions="",rawTitle=false)=>'<article class="panel"><div class="panel-head"><div><h2>'+(rawTitle?esc(title):tr(title))+'</h2>'+(description?'<p>'+tr(description)+'</p>':"")+'</div>'+actions+'</div>'+body+'</article>';
const link=(href,label)=>'<a class="text-button" href="'+href+'">'+tr(label)+' →</a>';
const stat=(name,value,detail="")=>'<div class="stat-row"><div><span>'+tr(name)+'</span>'+(detail?'<small>'+tr(detail)+'</small>':"")+'</div><strong>'+esc(value)+'</strong></div>';
const unknown=(value,key)=>value===key?t(key):value;
const missing=()=>{
    if(data.events)return "";
    const hasHistory=!!data.history_start;
    return '<div class="notice"><h3>'+tr(hasHistory?"No listening events in this period":"Import your listening history")+'</h3><p>'+tr(hasHistory?"Try another period or reset the filters.":"Import Extended Streaming History to unlock listening time, rankings and records.")+'</p>'+(hasHistory?"":link("#imports","Import files"))+'</div>';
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
    const max=items.reduce((m,x)=>Math.max(m,x.value),1)*1.05;
    const x=i=>items.length===1?338:55+i*570/(items.length-1),y=v=>190-v/max*165;
    const points=items.map((v,i)=>x(i)+","+y(v.value)).join(" ");
    let svg='<svg class="chart" viewBox="0 0 655 225" role="img" aria-label="'+tr("Timeline")+'">';
    for(const f of [0,.25,.5,.75,1])svg+='<line x1="55" x2="625" y1="'+y(max*f)+'" y2="'+y(max*f)+'" class="gridline"/><text x="46" y="'+(y(max*f)+4)+'" text-anchor="end">'+esc(fmt(max*f,1))+'</text>';
    svg+='<polygon class="area" points="'+x(0)+',190 '+points+' '+x(items.length-1)+',190"/><polyline class="series" points="'+points+'"/>';
    const step=Math.max(1,Math.ceil((items.length-1)/5));
    items.forEach((v,i)=>{
        svg+='<circle cx="'+x(i)+'" cy="'+y(v.value)+'" r="3" class="point"><title>'+esc(v.name)+': '+esc(fmt(v.value,2))+' '+tr(unit)+'</title></circle>';
        if(i===items.length-1||(i%step===0&&items.length-1-i>=step*.55))svg+='<text x="'+x(i)+'" y="213" text-anchor="middle">'+esc(v.name)+'</text>';
    });
    return svg+'</svg>';
}
const timeSeries=rows=>rows.map(x=>({name:x.label,value:x.ms/3600000,label:hours(x.ms)}));
const wrappedSeries=()=>data.wrapped.map(x=>({name:String(x.year),value:x.minutes,label:fmt(x.minutes)+" min"}));
const rankedBars=rows=>bars(rows.slice(0,5).map(x=>({name:unknown(x.name,"Unknown artist"),value:x.ms,label:hours(x.ms)})));
function table(headers,rows){
    if(!rows.length)return empty();
    return '<div class="tablewrap"><table><thead><tr>'+headers.map(x=>'<th scope="col">'+tr(x)+'</th>').join("")+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(x=>'<td>'+x+'</td>').join("")+'</tr>').join("")+'</tbody></table></div>';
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
        panel("Wrapped archive","Official minutes entered manually, separate from actual history.",data.wrapped.length?bars(wrappedSeries()):empty("No Wrapped totals entered."),link("#imports","Add Wrapped totals"))+'</div>';
    bindToggle("timeline",v=>{timelineMode=v;overview();});
}
function rank(page){
    const nav='<div class="tabs">'+Object.entries(rankNames).map(([k,label])=>'<a href="#'+k+'" class="'+(k===page?"selected":"")+'" '+(k===page?'aria-current="page"':"")+'>'+tr(label)+'</a>').join("")+'</div>';
    function draw(q){
        const matching=data[page].map((r,i)=>({...r,rank:i+1})).filter(r=>(r.name+" "+(r.artist||"")).toLocaleLowerCase(locale()).includes(q.toLocaleLowerCase(locale())));
        return table(["Rank",page==="artists"?"Artist":page==="tracks"?"Track":"Album","Plays with listening time","Time listened","Share of listening time"],matching.map(r=>{
            const share=data.total_ms?r.ms/data.total_ms:0;
            return [fmt(r.rank),'<span class="track-name">'+esc(unknown(unknown(r.name,"Unknown artist"),"Unknown album"))+'</span>'+(r.artist?'<small>'+esc(unknown(r.artist,"Unknown artist"))+'</small>':""),fmt(r.plays),hours(r.ms),percent(share)+'<div class="rank-share"><span style="width:'+Math.min(100,share*100)+'%"></span></div>'];
        }));
    }
    root.innerHTML=nav+missing()+panel(rankNames[page],"Top 100 results. Search filters this ranking.",
        '<div class="toolbar"><input id="search" value="'+esc(rankQuery)+'" placeholder="'+tr("Search ranking")+'" aria-label="'+tr("Search ranking")+'"><label>'+tr("Sort by")+' <select id="metric" aria-label="'+tr("Sort by")+'"><option value="ms">'+tr("Time listened")+'</option><option value="plays">'+tr("Plays with listening time")+'</option></select></label></div><div id="ranking">'+draw(rankQuery)+'</div>');
    $("#metric").value=metric;$("#metric").onchange=e=>{metric=e.target.value;refresh();};
    $("#search").oninput=e=>{rankQuery=e.target.value;$("#ranking").innerHTML=draw(rankQuery);};
}
function records(){
    const nav=toggle("activitytabs",[["activity","Activity"],["records","Personal records"],["countries","Countries & skips"]],activityTab);
    let body="";
    if(activityTab==="activity"){
        const labels=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"],max=Math.max(1,...data.heat.flat());
        let heat='<div class="heat-scroll"><div class="heat"><span></span>'+Array.from({length:24},(_,i)=>'<span>'+(i%3===0?i:"")+'</span>').join("");
        data.heat.forEach((row,i)=>{heat+='<span>'+tr(labels[i])+'</span>'+row.map((v,h)=>'<i style="--intensity:'+(v?.18+.82*v/max:.07)+'" title="'+tr(labels[i])+" "+h+":00 · "+esc(hours(v))+'"></i>').join("");});
        heat+='</div></div><div class="heat-legend">'+tr("Less")+[.07,.25,.5,.75,1].map(v=>'<i style="--intensity:'+v+'"></i>').join("")+tr("More")+'</div>';
        body=panel("Monthly listening","Actual listening time, in hours.",line(timeSeries(data.months),"h"))+
            panel("Weekly listening rhythm","Time is assigned to the end of each playback event in the selected time zone.",heat+'<p style="margin-top:12px">'+esc(data.tz)+'</p>');
    }else if(activityTab==="records"){
        const names={day:"Most active day",week:"Most active week",month:"Most active month",year:"Most active year"};
        body=panel("Personal records","Time is assigned to the end of each playback event in the selected time zone.",'<div class="record-list">'+Object.keys(names).map(k=>'<article><h3>'+tr(names[k])+'</h3><strong>'+esc(data.records[k]?hours(data.records[k].ms):"—")+'</strong><p>'+esc(data.records[k]?.label||t("No record yet"))+'</p></article>').join("")+'</div>');
    }else{
        let region;try{region=new Intl.DisplayNames([locale()],{type:"region"});}catch{}
        const countries=timeSeries(data.countries).map(r=>{let name=r.name;try{name=r.name==="??"?t("Unknown country"):region?.of(r.name)||r.name;}catch{}return {...r,name};}).sort((a,b)=>b.value-a.value);
        body='<div class="split">'+panel("Listening time by country","Connection country in the Spotify export; not necessarily your physical location.",bars(countries))+
            panel("Skip rate","Share of events marked as skipped, among events with a known skip flag.",'<div class="hero-main" style="border:0;padding:0"><strong>'+esc(data.skip_rate===null?"—":percent(data.skip_rate))+'</strong>'+(data.skip_rate===null?'<p>'+tr("No skip information available.")+'</p>':"")+'</div>')+'</div>';
    }
    root.innerHTML=nav+missing()+body;
    bindToggle("activitytabs",v=>{activityTab=v;records();});
}
async function playlists(ticket){
    const rows=await api("playlists");if(ticket!==run)return;
    root.innerHTML=panel("Imported library","Playlist snapshots, independent of listening filters.",
        '<div class="toolbar"><input id="playlistsearch" value="'+esc(playlistQuery)+'" placeholder="'+tr("Search playlists")+'" aria-label="'+tr("Search playlists")+'"><select id="collectionfilter" aria-label="'+tr("Collection")+'"><option value="all">'+tr("All collections")+'</option><option value="matching">'+tr("Matching playlists")+'</option><option value="liked">'+tr("Liked tracks")+'</option></select><small id="collectioncount"></small></div><div class="playlistgrid" id="playlistgrid"></div>');
    function draw(){
        const filtered=rows.filter(x=>x.name.toLocaleLowerCase(locale()).includes(playlistQuery.toLocaleLowerCase(locale()))&&(collectionFilter==="all"||(collectionFilter==="matching"&&x.same_content.length)||(collectionFilter==="liked"&&x.kind==="liked")));
        $("#collectioncount").textContent=t("{n} collections",{n:fmt(filtered.length)});
        $("#playlistgrid").innerHTML=filtered.map(x=>'<button data-pid="'+Number(x.id)+'"><strong>'+esc(x.name)+'</strong><small>'+tr("{n} entries",{n:fmt(x.tracks)})+' · '+esc(hours(x.duration))+'</small>'+(x.kind==="liked"?'<small>'+tr("Liked tracks")+'</small>':"")+(x.same_content.length?'<small class="duplicate">'+tr("Identical track set")+': '+esc(x.same_content.join(", "))+'</small>':"")+'</button>').join("")||empty();
        document.querySelectorAll("[data-pid]").forEach(b=>b.onclick=()=>{activePlaylist=Number(b.dataset.pid);offset=0;query="";refresh();});
    }
    $("#collectionfilter").value=collectionFilter;
    $("#collectionfilter").onchange=e=>{collectionFilter=e.target.value;draw();};
    $("#playlistsearch").oninput=e=>{playlistQuery=e.target.value;draw();};draw();
}
async function detail(ticket){
    const d=await api("playlists/"+activePlaylist+"?q="+encodeURIComponent(query)+"&offset="+offset+"&limit=100");if(ticket!==run)return;
    let cumulative=0;
    root.innerHTML='<button class="text-button" id="back">← '+tr("All playlists")+'</button>'+
        panel(d.playlist.name,"",'<div class="stat-row"><span>'+tr("Track list")+'</span><strong>'+tr("{n} results",{n:fmt(d.total)})+'</strong></div>',"",true)+
        panel("Playlist growth","Reconstructed from surviving tracks with known addition dates; removed tracks are not represented.",line(d.growth.map(x=>({name:x.month,value:cumulative+=x.count})),"tracks"))+
        panel("Track list","",'<form id="searchtracks" class="toolbar"><input name="q" value="'+esc(query)+'" placeholder="'+tr("Track or artist")+'" aria-label="'+tr("Track or artist")+'"><button>'+tr("Search")+'</button></form>'+
        table(["#","Track","Added (UTC)","Track duration"],d.tracks.map(x=>[fmt(x.position+1),'<span class="track-name">'+esc(x.title)+'</span><small>'+esc(x.artist)+'</small>',esc(x.added?.slice(0,10)||"—"),Math.floor(x.duration/60000)+":"+String(Math.floor(x.duration/1000)%60).padStart(2,"0")]))+
        '<div class="toolbar" style="margin-top:16px;margin-bottom:0"><button id="prev" '+(offset===0?"disabled":"")+'>'+tr("Previous")+'</button><small>'+fmt(Math.min(offset+1,d.total))+'–'+fmt(Math.min(offset+100,d.total))+' / '+fmt(d.total)+'</small><button id="next" '+(offset+100>=d.total?"disabled":"")+'>'+tr("Next")+'</button></div>');
    $("#back").onclick=()=>{activePlaylist=null;refresh();};$("#prev").onclick=()=>{offset=Math.max(0,offset-100);refresh();};$("#next").onclick=()=>{offset+=100;refresh();};
    $("#searchtracks").onsubmit=e=>{e.preventDefault();query=new FormData(e.target).get("q");offset=0;refresh();};
}
function imports(){
    root.innerHTML=panel("Choose your source","",'<div class="source-grid"><div class="source"><h3>'+tr("Spotify Extended Streaming History")+'</h3><p>'+tr("Full listening history (JSON or ZIP). Request it from Spotify privacy settings.")+'</p><a class="text-button" href="https://www.spotify.com/account/privacy/" target="_blank" rel="noopener noreferrer">'+tr("Request Spotify data")+' ↗</a></div><div class="source"><h3>'+tr("Exportify playlists")+'</h3><p>'+tr("Export individual playlists as CSV or all playlists as a ZIP archive.")+'</p><a class="text-button" href="https://exportify.app/" target="_blank" rel="noopener noreferrer">'+tr("Open Exportify")+' ↗</a></div></div>')+
        panel("Import archives","Select CSV, JSON or ZIP files. You can import several files at once.",'<form id="upload" class="upload"><div class="file-picker"><input type="file" id="files" accept=".csv,.json,.zip" multiple required><label class="button" for="files">'+tr("Choose files")+'</label><span id="filecount">'+tr("No file selected")+'</span></div><p>'+tr("Identical listening events are deduplicated. Playlists with the same filename replace their previous snapshot.")+'</p><button class="primary">'+tr("Import selected files")+'</button></form>')+
        panel("Wrapped archive","Optional official minutes",'<form id="wrapped" class="toolbar"><input name="year" type="number" min="1000" max="9999" placeholder="'+tr("Year")+'" aria-label="'+tr("Year")+'" required><input name="minutes" type="number" min="0" max="600000" placeholder="'+tr("Minutes")+'" aria-label="'+tr("Minutes")+'" required><button>'+tr("Save")+'</button></form>'+bars(wrappedSeries()))+
        panel("Privacy",localMode?"Browser-local workspace":"Single-user preview",'<p>'+tr(localMode?"Imports stay in IndexedDB on this device and browser profile. Clearing site data removes your archive. Keep your original exports. Use a dedicated website origin.":"Files are uploaded to the server running this application. Never expose this version directly to the public internet; it has no authentication or per-user isolation.")+'</p>'+(localMode?'<button style="margin-top:14px" id="clear-local">'+tr("Delete local data")+'</button>':""));
    $("#files").onchange=e=>{$("#filecount").textContent=e.target.files.length?t("{n} files selected",{n:fmt(e.target.files.length)}):t("No file selected");};
    if(localMode)$("#clear-local").onclick=async()=>{if(importing||!confirm(t("Delete every imported playlist, listening event and Wrapped total from this browser?")))return;try{await clearLocalData();await refresh();$("#status").textContent=t("Local data deleted.");}catch(err){$("#status").textContent=translateError(err);}};
    $("#upload").onsubmit=async e=>{
        e.preventDefault();if(importing)return;importing=true;
        const btn=e.target.querySelector("button"),files=Array.from($("#files").files),messages=[];btn.disabled=true;
        try{
            for(const file of files){
                $("#status").textContent=t("Importing {file}…",{file:file.name});
                try{const r=await api("import?filename="+encodeURIComponent(file.name),{method:"POST",body:file});messages.push(t("{file}: {entries} entries, {plays} new events, {excluded} excluded, {albums} saved albums",{file:file.name,entries:fmt(r.entries),plays:fmt(r.plays),excluded:fmt(r.excluded),albums:fmt(r.saved_albums)}),...r.warnings);}
                catch(err){messages.push(file.name+": "+t("Import failed")+" — "+translateError(err));}
            }
            await refresh();$("#status").textContent=messages.join("\n");
        }finally{importing=false;btn.disabled=false;}
    };
    $("#wrapped").onsubmit=async e=>{e.preventDefault();if(importing)return;const f=new FormData(e.target);try{await api("wrapped",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({[f.get("year")]:Number(f.get("minutes"))})});await refresh();$("#status").textContent=t("Wrapped saved.");}catch(err){$("#status").textContent=translateError(err);}};
}
async function refresh(){
    const ticket=++run,hash=location.hash.slice(1),page=Object.hasOwn(routes,hash)?hash:"overview";
    const [heading,description]=routes[page];
    $("#heading").textContent=t(heading);$("#description").textContent=t(description);
    $("#filterbar").hidden=["playlists","imports"].includes(page);
    const active=Object.hasOwn(rankNames,page)?"artists":page;
    document.querySelectorAll("nav a").forEach(a=>{const isActive=a.hash==="#"+active;a.classList.toggle("active",isActive);if(isActive)a.setAttribute("aria-current","page");else a.removeAttribute("aria-current");});
    const year=$("#year").value;
    try{
        const params=new URLSearchParams({year,tz:$("#tz").value,metric:page==="overview"?"ms":metric,until:$("#until").value});
        const d=await api("stats?"+params);if(ticket!==run)return;data=d;
        $("#year").innerHTML='<option value="all">'+tr("All years")+'</option>'+data.available_years.map(y=>'<option value="'+esc(y)+'">'+esc(y)+'</option>').join("");
        $("#year").value=data.available_years.includes(year)?year:"all";
        if(page==="overview")overview();else if(Object.hasOwn(rankNames,page))rank(page);else if(page==="records")records();else if(page==="playlists")await(activePlaylist?detail(ticket):playlists(ticket));else imports();
    }catch(err){if(ticket===run)$("#status").textContent=t("Error")+" — "+translateError(err);}
}
$("#language").onchange=e=>{applyLanguage(e.target.value);$("#status").textContent="";refresh();};
window.addEventListener("hashchange",()=>{if(location.hash==="#content"){root.focus();return;}activePlaylist=null;rankQuery="";$("#status").textContent="";refresh();});
["year","tz","until"].forEach(id=>$("#"+id).onchange=()=>{timelineMode=null;$("#status").textContent="";refresh();});
$("#clearfilters").onclick=()=>{$("#year").value="all";$("#tz").value="UTC";$("#until").value="";timelineMode=null;$("#status").textContent="";refresh();};
refresh();
