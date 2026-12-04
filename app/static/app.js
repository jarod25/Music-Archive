import {localApi, clearLocalData} from "./local-api.js";
const localMode = document.documentElement.dataset.mode === "local";
const $ = s => document.querySelector(s);
const root = $("#content");
const themeControl = $("#theme");
function applyTheme(value) {
    const theme = value === "copper" ? "copper" : "mint";
    document.documentElement.dataset.theme = theme;
    themeControl.value = theme;
    try { localStorage.setItem("music-archive-theme", theme); } catch {}
}
let initialTheme = "mint";
try { initialTheme = localStorage.getItem("music-archive-theme") || "mint"; } catch {}
applyTheme(initialTheme);
themeControl.addEventListener("change", e => applyTheme(e.target.value));
const fmt = n => Number(n || 0).toLocaleString();
const hours = ms => (ms / 3600000).toLocaleString(undefined, {maximumFractionDigits: 1}) + " h";
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const api = async (path, options) => {
    if (localMode) return localApi(path, options);
    const response = await fetch("api/" + path, options);
    const data = await response.json();
    if (!response.ok) throw Error(typeof data.detail === "string" ? data.detail : "Request failed");
    return data;
};
const titles = {overview:"Overview",artists:"Artists",tracks:"Tracks",albums:"Albums",records:"Records & habits",playlists:"Playlists",imports:"Import data"};
let data, metric = "ms", run = 0, activePlaylist = null, offset = 0, query = "";
const empty = (msg = "No data for this selection.") => '<div class="empty">' + esc(msg) + '</div>';
const panel = (title, description, body) => '<article class="panel"><h2>' + esc(title) + '</h2><p>' + esc(description) + '</p>' + body + '</article>';
const card = (label, value, detail) => '<article class="panel metric"><small>' + esc(label) + '</small><strong>' + esc(value) + '</strong><small>' + esc(detail) + '</small></article>';
const cards = items => '<div class="cards">' + items.map(x => card(...x)).join("") + '</div>';
const missing = () => data.events ? "" : '<div class="notice">Import Extended Streaming History to unlock listening time, rankings and records. <a class="accent" href="#imports">Import files →</a></div>';
function bars(items) {
    if (!items.length) return empty();
    const max = Math.max(1, ...items.map(x => x.value));
    return '<div class="bars">' + items.map(x => '<div class="barrow"><span class="barlabel" title="' + esc(x.name) + '">' + esc(x.name) + '</span><div class="bartrack"><div class="barfill" style="width:' + (100*x.value/max) + '%"></div></div><span class="barvalue">' + esc(x.label ?? fmt(x.value)) + '</span></div>').join("") + '</div>';
}
function line(items, unit) {
    if (!items.length) return empty();
    const max = Math.max(1,...items.map(x=>x.value))*1.1;
    const x = i => 48 + i*580/Math.max(1,items.length-1), y = v => 190-v/max*170;
    const points = items.map((v,i)=>x(i)+","+y(v.value)).join(" ");
    let svg = '<svg class="chart" viewBox="0 0 660 225" role="img" aria-label="Timeline">';
    for (const t of [0,.25,.5,.75,1]) svg += '<line x1="48" x2="628" y1="'+y(max*t)+'" y2="'+y(max*t)+'" class="gridline"/><text x="40" y="'+(y(max*t)+4)+'" text-anchor="end">'+fmt(Math.round(max*t))+'</text>';
    svg += '<polygon class="area" points="'+x(0)+',190 '+points+' '+x(items.length-1)+',190"/><polyline points="'+points+'" fill="none" class="series" stroke-width="2.5"/>';
    items.forEach((v,i)=>{
        svg += '<circle cx="'+x(i)+'" cy="'+y(v.value)+'" r="3" class="point"><title>'+esc(v.name)+': '+fmt(v.value)+' '+esc(unit)+'</title></circle>';
        if (i%Math.max(1,Math.ceil(items.length/6))===0 || i===items.length-1) svg += '<text x="'+x(i)+'" y="213" text-anchor="middle">'+esc(v.name)+'</text>';
    });
    return svg+'</svg>';
}
const timeSeries = rows => rows.map(x=>({name:x.label,value:x.ms/3600000,label:hours(x.ms)}));
const wrappedSeries = () => data.wrapped.map(x=>({name:x.year,value:x.minutes,label:fmt(x.minutes)+" min"}));
function table(headers, rows) {
    if (!rows.length) return empty();
    return '<div class="tablewrap"><table><thead><tr>'+headers.map(x=>'<th>'+esc(x)+'</th>').join("")+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join("")+'</tr>').join("")+'</tbody></table></div>';
}
function overview() {
    const has = data.events>0;
    root.innerHTML = missing()+cards([
        ["Listening time",has?hours(data.total_ms):"—","Actual recorded duration"],
        ["Unique tracks",has?fmt(data.unique_tracks):"—","Spotify URI or fallback identity"],
        ["Unique artists",has?fmt(data.unique_artists):"—","Primary artist in export"],
        ["Playlists",fmt(data.playlists),fmt(data.library_tracks)+" unique Spotify track URIs"]
    ])+'<div class="split">'+panel("Listening evolution",has?"Actual time by year (hours)":"Wrapped minutes, separate from actual history",line(has?timeSeries(data.years):wrappedSeries().map(x=>({...x,value:x.value/60})),"h"))+
    panel("Top artists","Current selection",bars(data.artists.slice(0,5).map(x=>({name:x.name,value:x.ms,label:hours(x.ms)}))))+'</div><div class="split">'+
    panel("Wrapped archive","Official minutes entered manually; never added to actual time",bars(wrappedSeries()))+
    panel("Library","Current imported snapshots",cards([["Entries",fmt(data.library_entries),"Across collections"],["Local files",fmt(data.local_tracks),"Distinct local URIs"],["Saved albums",fmt(data.saved_albums),"Imported collection"]]).replace('class="cards"','class="cards" style="grid-template-columns:repeat(auto-fit,minmax(100px,1fr))"')+'<p>'+esc(data.history_start ? "Archive (UTC): "+data.history_start.slice(0,10)+" – "+data.history_end.slice(0,10) : "No listening history imported")+'</p>')+'</div>';
}
function rank(page) {
    const draw = q => table(["Rank","Name","Positive events","Time"],data[page].map((r,i)=>({...r,rank:i+1})).filter(r=>(r.name+" "+(r.artist||"")).toLowerCase().includes(q.toLowerCase())).map(r=>[fmt(r.rank),esc(r.name)+(r.artist?'<small>'+esc(r.artist)+'</small>':""),fmt(r.plays),hours(r.ms)]));
    root.innerHTML = missing()+panel(titles[page],"Top 100; search filters the current ranking",'<div class="toolbar"><input id="search" placeholder="Search ranking" aria-label="Search ranking"><select id="metric" aria-label="Ranking metric"><option value="ms">Time listened</option><option value="plays">Positive events</option></select></div><div id="ranking">'+draw("")+'</div>');
    $("#metric").value=metric;
    $("#metric").onchange=e=>{metric=e.target.value;refresh();};
    $("#search").oninput=e=>{$("#ranking").innerHTML=draw(e.target.value);};
}
function records() {
    const labels=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"], max=Math.max(1,...data.heat.flat());
    let heat='<div class="heat"><span></span>'+Array.from({length:24},(_,i)=>'<span>'+(i%3===0?i:"")+'</span>').join("");
    data.heat.forEach((row,i)=>{heat+='<span>'+labels[i]+'</span>'+row.map((v,h)=>'<i style="--intensity:'+(v?.18+.82*v/max:.07)+'" title="'+labels[i]+" "+h+":00 · "+hours(v)+'"></i>').join("");});
    root.innerHTML=missing()+cards(["day","week","month","year"].map(k=>["Record "+k,data.records[k]?hours(data.records[k].ms):"—",data.records[k]?.label||"No data"]))+
    panel("Monthly listening","Duration attributed to event end in the selected time zone",line(timeSeries(data.months),"h"))+
    panel("Weekly rhythm",data.tz,heat+'</div>')+'<div class="split">'+panel("Countries","Connection country in the export",bars(timeSeries(data.countries)))+
    panel("Skip rate","Only events with a known skipped flag",'<div class="metric"><strong>'+(data.skip_rate===null?"—":(data.skip_rate*100).toFixed(1)+"%")+'</strong></div>')+'</div>';
}
async function playlists(ticket) {
    const rows=await api("playlists");
    if(ticket!==run)return;
    root.innerHTML=panel("Playlists","Current snapshots; matching sets are not merged",'<div class="toolbar"><input id="playlistsearch" placeholder="Search playlists" aria-label="Search playlists"></div><div class="playlistgrid" id="playlistgrid"></div>');
    function draw(q){
        $("#playlistgrid").innerHTML=rows.filter(x=>x.name.toLowerCase().includes(q.toLowerCase())).map(x=>'<button data-pid="'+x.id+'"><strong>'+esc(x.name)+'</strong><small>'+fmt(x.tracks)+' entries · '+hours(x.duration)+'</small>'+(x.kind==="liked"?'<small>Liked collection</small>':"")+(x.same_content.length?'<small>Same track set: '+esc(x.same_content.join(", "))+'</small>':"")+'</button>').join("")||empty();
        document.querySelectorAll("[data-pid]").forEach(b=>b.onclick=()=>{activePlaylist=Number(b.dataset.pid);offset=0;query="";refresh();});
    }
    draw("");$("#playlistsearch").oninput=e=>draw(e.target.value);
}
async function detail(ticket) {
    const d=await api("playlists/"+activePlaylist+"?q="+encodeURIComponent(query)+"&offset="+offset+"&limit=100");
    if(ticket!==run)return;
    let cumulative=0;
    root.innerHTML='<button class="secondary" id="back">← All playlists</button><br><br>'+panel(d.playlist.name,"Growth of surviving tracks, known addition dates only",line(d.growth.map(x=>({name:x.month,value:cumulative+=x.count})),"tracks"))+
    panel("Tracks",fmt(d.total)+" results",'<form id="searchtracks" class="toolbar"><input name="q" value="'+esc(query)+'" placeholder="Track or artist" aria-label="Track or artist"><button>Search</button></form>'+
    table(["#","Track","Added (UTC)","Duration"],d.tracks.map(x=>[fmt(x.position+1),esc(x.title)+'<small>'+esc(x.artist)+'</small>',esc(x.added?.slice(0,10)||"—"),Math.floor(x.duration/60000)+":"+String(Math.floor(x.duration/1000)%60).padStart(2,"0")]))+
    '<div class="toolbar"><button class="secondary" id="prev" '+(offset===0?"disabled":"")+'>Previous</button><small>'+fmt(Math.min(offset+1,d.total))+'–'+fmt(Math.min(offset+100,d.total))+' / '+fmt(d.total)+'</small><button class="secondary" id="next" '+(offset+100>=d.total?"disabled":"")+'>Next</button></div>');
    $("#back").onclick=()=>{activePlaylist=null;refresh();};$("#prev").onclick=()=>{offset=Math.max(0,offset-100);refresh();};$("#next").onclick=()=>{offset+=100;refresh();};
    $("#searchtracks").onsubmit=e=>{e.preventDefault();query=new FormData(e.target).get("q");offset=0;refresh();};
}
function imports() {
    root.innerHTML=panel("Import archives","Exportify CSV / ZIP or Spotify Extended Streaming History JSON / ZIP",'<form id="upload" class="upload"><input type="file" id="files" accept=".csv,.json,.zip" multiple required><p>Identical listening events are deduplicated. Playlists with the same filename replace their previous snapshot. IP addresses and account identifiers are not stored.</p><button>Import selected files</button></form><p><a class="accent" href="https://exportify.app/" target="_blank" rel="noopener noreferrer">Exportify</a> · <a class="accent" href="https://www.spotify.com/account/privacy/" target="_blank" rel="noopener noreferrer">Spotify privacy settings</a></p>')+
    panel("Wrapped archive","Optional official minutes",'<form id="wrapped" class="toolbar"><input name="year" type="number" min="1000" max="9999" placeholder="Year" required><input name="minutes" type="number" min="0" max="600000" placeholder="Minutes" required><button>Save</button></form>'+bars(wrappedSeries()))+
    panel("Privacy",localMode?"Browser-local workspace":"Development preview, single user only",localMode?'<p>Imports stay in IndexedDB on this device and browser profile. Clearing site data removes your archive. Keep your original exports. Use a dedicated website origin.</p><button class="secondary" id="clear-local">Delete local data</button>':"<p>Files are uploaded to the server running this application. Never expose this version directly to the public internet; it has no authentication or per-user isolation.</p>");
    if(localMode)$("#clear-local").onclick=async()=>{if(!confirm("Delete every imported playlist, listening event and Wrapped total from this browser?"))return;try{await clearLocalData();await refresh();$("#status").textContent="Local data deleted.";}catch(err){$("#status").textContent=err.message;}};
    $("#upload").onsubmit=async e=>{
        e.preventDefault();const btn=e.target.querySelector("button"),files=Array.from($("#files").files),messages=[];btn.disabled=true;
        try{
            for(const file of files){
                $("#status").textContent="Importing "+file.name+"…";
                try{const r=await api("import?filename="+encodeURIComponent(file.name),{method:"POST",body:file});messages.push(file.name+": "+fmt(r.entries)+" entries, "+fmt(r.plays)+" new events, "+fmt(r.excluded)+" excluded, "+fmt(r.saved_albums)+" saved albums",...r.warnings);}
                catch(err){messages.push(file.name+": "+err.message);}
            }
            await refresh();$("#status").textContent=messages.join("\n");
        }finally{btn.disabled=false;}
    };
    $("#wrapped").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{await api("wrapped",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({[f.get("year")]:Number(f.get("minutes"))})});await refresh();$("#status").textContent="Wrapped saved.";}catch(err){$("#status").textContent=err.message;}};
}
async function refresh(){
    const ticket=++run, hash=location.hash.slice(1),page=Object.hasOwn(titles,hash)?hash:"overview";
    $("#heading").textContent=titles[page];document.querySelectorAll("nav a").forEach(a=>a.classList.toggle("active",a.hash==="#"+page));
    const year=$("#year").value;
    try{
        const params=new URLSearchParams({year,tz:$("#tz").value,metric,until:$("#until").value});
        const d=await api("stats?"+params);if(ticket!==run)return;data=d;
        $("#year").innerHTML='<option value="all">All years</option>'+data.available_years.map(y=>'<option value="'+esc(y)+'">'+esc(y)+'</option>').join("");
        $("#year").value=data.available_years.includes(year)?year:"all";
        if(page==="overview")overview();else if(["artists","tracks","albums"].includes(page))rank(page);else if(page==="records")records();else if(page==="playlists")await(activePlaylist?detail(ticket):playlists(ticket));else imports();
    }catch(err){if(ticket===run)$("#status").textContent=err.message;}
}
window.addEventListener("hashchange",()=>{activePlaylist=null;$("#status").textContent="";refresh();});
["year","tz","until"].forEach(id=>$("#"+id).onchange=refresh);
refresh();
