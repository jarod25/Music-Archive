import test from "node:test";
import assert from "node:assert/strict";
import {deflateRawSync} from "node:zlib";
import {parsePlaylist,parseHistory,fingerprint,stats,playlistSummary,playlistDetail} from "../app/static/local-core.js";
import {crc32,zipEntries,extractEntry} from "../app/static/local-zip.js";

test("CSV quotes, date sentinels, duplicate playlist sets",()=>{
    const csv='Track URI,Track Name,Artist Name(s),Duration (ms),Added At\r\nspotify:track:1,"Song, ""live""",Artist,120000,1970-01-01T00:00:00Z\r\nspotify:local:a:b:c:30,Local,Artist,30000,2036-01-01T00:00:00Z\r\n';
    const a={id:1,...parsePlaylist("one",csv)},b={id:2,...parsePlaylist("two",csv)};
    assert.equal(a.tracks[0].title,'Song, "live"');
    assert.equal(a.tracks[0].added,null);
    assert.deepEqual(playlistSummary([a,b])[0].same_content,["two"]);
    assert.deepEqual(playlistDetail(a).growth,[{month:"2036-01",count:1}]);
    assert.equal(stats([], [a,b]).library_tracks,1);
    assert.equal(stats([], [a,b]).local_tracks,1);
    assert.throws(()=>parsePlaylist("bad","wrong,header\n1,2"));
});

test("history identity, privacy, timezone and cutoff",async()=>{
    const e=(ts,ms,title,skipped)=>({ts,ms_played:ms,master_metadata_track_name:title,master_metadata_album_artist_name:"Artist",skipped,ip_addr:"private"});
    const p=parseHistory(JSON.stringify([e("2013-12-31T23:00:00Z",120000,"One",true),e("2014-01-01T00:00:00Z",60000,"Two",false),{ts:"2014-01-01T00:00:00Z",episode_name:"Podcast",ms_played:60000}]));
    assert.equal(p.excluded,1);
    const events=await fingerprint(p.events);
    assert.equal(JSON.stringify(events).includes("private"),false);
    assert.equal(events[0].id,(await fingerprint(p.events))[0].id);
    assert.equal(stats(events,[],[],[],{year:"2014",tz:"Asia/Tokyo"}).total_ms,180000);
    assert.equal(stats(events,[],[],[],{year:"2014",tz:"UTC"}).total_ms,60000);
    assert.equal(stats(events,[],[{year:2036,minutes:12345}],[],{until:"2013-12-31"}).total_ms,120000);
    assert.equal(stats(events).skip_rate,.5);
    assert.deepEqual(stats(events,[],[],[],{tz:"Asia/Tokyo"}).records.week,{label:"2014-W01",ms:180000});
});
function makeZip(content,method,filename="example.csv"){
    const name=Buffer.from(filename),raw=Buffer.from(content),payload=method===8?deflateRawSync(raw):raw,crc=crc32(raw);
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(method,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(payload.length,18);local.writeUInt32LE(raw.length,22);local.writeUInt16LE(name.length,26);
    const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(method,10);central.writeUInt32LE(crc,16);central.writeUInt32LE(payload.length,20);central.writeUInt32LE(raw.length,24);central.writeUInt16LE(name.length,28);
    const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+name.length,12);end.writeUInt32LE(local.length+name.length+payload.length,16);
    return Buffer.concat([local,name,payload,central,name,end]);
}
test("ZIP stored and deflated entries, CRC rejection",async()=>{
    const source="Track URI,Track Name\nspotify:track:1,Example\n";
    for(const method of [0,8]){
        const [entry]=zipEntries(makeZip(source,method));
        assert.equal(entry.name,"example.csv");
        assert.equal(await extractEntry(entry),source);
        await assert.rejects(()=>extractEntry({...entry,crc:0}));
    }
    assert.throws(()=>zipEntries(new Uint8Array([1,2,3])));
});

import {libraryAnalysis,comparePlaylists,similarPlaylists,historyAnalysis,historyReducer,entityAnalysis} from "../app/static/analytics.js";
import {makeBackup,validateBackup} from "../app/static/backup.js";

test("advanced playlist identities, shared tracks, recording versions and dates",()=>{
    const header="Track URI,Track Name,Artist Name(s),Album Name,Album URI,Album Release Date,ISRC,Duration (ms),Added At\n";
    const a={id:1,...parsePlaylist("A",header+"spotify:track:one,One,Artist,Album,spotify:album:a,1999,USABC1234567,120000,2020-01-01T00:00:00Z\nspotify:track:two,Two,Artist,Album,spotify:album:a,1999,USABC1234567,180000,2021-01-01T00:00:00Z\n")};
    const b={id:2,...parsePlaylist("B",header+"spotify:track:one,One,Artist,Album,spotify:album:a,1999,USABC1234567,120000,2019-01-01T00:00:00Z\nspotify:episode:demo,Podcast,Other,,,,,300000,2022-01-01T00:00:00Z\n")};
    const lib=libraryAnalysis([a,b]);
    assert.equal(lib.unique,2);assert.equal(lib.entries,3);assert.equal(lib.duration,300000);
    assert.equal(lib.version_count,1);assert.equal(lib.versions[0].tracks.length,2);
    assert.equal(lib.additions[0].name,"2019-01");
    const c=comparePlaylists([a,b],{a:1,b:2});assert.equal(c.shared,1);assert.equal(c.similarity,.5);
    assert.equal(comparePlaylists([a,b],{a:1,b:2,mode:"only_a"}).tracks[0].title,"Two");
    assert.equal(similarPlaylists([a,b],{id:1})[0].id,2);
});
test("session, discovery, streak, year comparisons and entity details",()=>{
    const e=(ts,title,uri,artist="Artist")=>({ts,title,uri,artist,album:"Album",ms:120000});
    const events=[e("2020-12-31T22:00:00.000Z","One","spotify:track:one"),e("2021-01-01T00:01:00.000Z","One","spotify:track:one"),e("2021-01-01T00:05:00.000Z","Two","spotify:track:two","Other"),e("2021-01-02T00:01:00.000Z","One","spotify:track:one")];
    const p={id:1,name:"A",tracks:[{uri:"spotify:track:one"}]};
    const a=historyAnalysis(events,[p],{year:"2021",tz:"UTC",id:1});
    assert.equal(a.total_ms,360000);assert.equal(a.new_tracks,1);assert.equal(a.new_artists,1);
    assert.equal(a.longest_streak.days,2);assert.equal(a.sessions,2);assert.equal(a.longest_session.ms,240000);
    assert.equal(a.repeat_share,1/3);assert.equal(a.playlist.matched_ms,240000);assert.equal(a.annual.length,2);
    const d=entityAnalysis(events,{type:"artists",entity:"Artist",year:"2021"});
    assert.equal(d.first,events[0].ts);assert.equal(d.total_ms,240000);
    assert.equal(d.monthly[0].label,"2021-01");
});
test("portable backup roundtrip and invalid backup rejection",async()=>{
    const raw=JSON.stringify([{ts:"2036-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"Example",spotify_track_uri:"spotify:track:one"}]);
    const events=await fingerprint(parseHistory(raw).events),s={events,playlists:[],wrapped:[{year:2036,minutes:12}],albums:[]};
    assert.deepEqual(await validateBackup(makeBackup(s)),{...s,snapshots:[]});
    await assert.rejects(()=>validateBackup(new Blob(["{}"])));
    await assert.rejects(()=>validateBackup(makeBackup({...s,events:[...events,...events]})));
});
test("large deterministic history smoke (100,000 events)",()=>{
    const start=Date.UTC(2013,0,1),events=Array.from({length:100000},(_,i)=>({ts:new Date(start+i*120000).toISOString(),uri:"spotify:track:"+i%500,title:"Track "+i%500,artist:"Artist "+i%50,album:"Album",ms:120000}));
    const begin=performance.now(),s=stats(events),a=historyAnalysis(events,[],{tz:"Asia/Tokyo"});
    assert.equal(s.total_ms,12000000000);assert.equal(a.plays,100000);assert.equal(s.unique_tracks,500);assert.equal(a.new_tracks,500);
    console.log("100k-event core stats + history analysis:",Math.round(performance.now()-begin),"ms");
});

import {displayName} from "../app/static/playlist-name.js";
import {memoryApi,clearMemory} from "../app/static/memory-api.js";
test("playlist display normalization preserves emoji clusters and source identities",()=>{
    assert.equal(displayName("my_audhd_playlist🧠✨🤯🚀💡"),"My AuDHD playlist 🧠✨🤯🚀💡");
    assert.equal(displayName("dance_mix_2026🔥dance_remixes"),"Dance mix 2026 🔥 dance remixes");
    assert.equal(displayName("brazilian_phonk_🇧🇷 (1)"),"Brazilian phonk 🇧🇷 (1)");
    assert.equal(displayName("mix\u00a0années__2010_"),"Mix années 2010");
    assert.equal(displayName("music👩‍🎤"),"Music 👩‍🎤");
});
test("temporary demo data stays in memory and resets",async()=>{
    clearMemory();
    const csv=new Blob(["Track URI,Track Name\nspotify:track:one,Demo\n"]);
    await memoryApi("import?filename=test_one.csv",{method:"POST",body:csv});
    await memoryApi("import?filename=test__one.csv",{method:"POST",body:csv});
    assert.equal((await memoryApi("playlists")).length,2);
    assert.equal((await memoryApi("stats")).library_tracks,1);
    clearMemory();
    assert.equal((await memoryApi("stats")).library_tracks,0);
    assert.equal((await memoryApi("playlists")).length,0);
});

import {rankingComparison} from "../app/static/analytics.js";
test("ranking movement uses complete ranks and distinguishes top entries from unheard artists",()=>{
    const event=(name,year,ms)=>({ts:year+"-06-01T00:00:00.000Z",ms,artist:name,title:"Song",uri:"spotify:track:"+name,album:"Album"});
    const rows=[...Array.from({length:100},(_,i)=>event("Artist "+i,2024,1000-i)),event("Artist 99",2025,2000),event("Artist 0",2025,1000),event("New artist",2025,500)];
    const p={start_a:"2024-01-01",end_a:"2024-12-31",start_b:"2025-01-01",end_b:"2025-12-31",limit:10};
    const r=rankingComparison(rows,p);
    const entered=r.rows.find(x=>x.name==="Artist 99");
    assert.equal(entered.a.rank,100);assert.equal(entered.b.rank,1);assert.equal(entered.delta,99);assert.equal(entered.status,"entered");
    assert.equal(r.rows.find(x=>x.name==="New artist").a,null);
    assert.equal(r.rows.find(x=>x.name==="Artist 1").status,"exited");
    assert.equal(r.rows.find(x=>x.name==="Artist 0").delta,-1);
    assert.equal(r.counts.entered,2);assert.equal(r.counts.exited,9);
    const missing=rankingComparison(rows,{...p,start_b:"2030-01-01",end_b:"2030-12-31"});
    assert.equal(missing.comparable,false);assert.equal(missing.rows[0].status,"unavailable");
    assert.throws(()=>rankingComparison(rows,{...p,start_a:"2024-02-30"}));
    const tz=rankingComparison([event("A",2024,1000),{...event("A",2025,1000),ts:"2024-12-31T23:00:00.000Z"}],{...p,tz:"Asia/Tokyo"});
    assert.equal(tz.b.plays,1);
});

import {annualRankingHistory,annualRankingReducer} from "../app/static/analytics.js";
test("annual rank history, streaks, returns, full ranks and missing years",()=>{
    const e=(artist,y,ms)=>({ts:y+"-06-01T00:00:00.000Z",ms,artist,title:"Song",uri:"spotify:track:"+artist,album:"Album"});
    const events=[e("A",2020,1000),e("A",2021,2000),e("B",2021,2000),...Array.from({length:15},(_,i)=>e("Other "+i,2022,1000+i)),e("A",2022,100),e("A",2024,2000),e("B",2024,1000),e("A",2026,1000)];
    const p={limit:10,from_year:2020,to_year:2026,entity:"A"};
    const r=annualRankingHistory(events,p),a=r.detail;
    assert.equal(a.best_rank,1);
    assert.equal(a.top_years,4);
    assert.equal(a.longest_streak,2);
    assert.equal(a.current_streak,1);
    assert.equal(a.returns,1);
    assert.equal(a.first_top,2020);
    assert.equal(a.last_top,2026);
    assert.equal(a.timeline[1].share,.5);
    assert.equal(a.timeline[2].rank,16);
    assert.equal(a.timeline[2].delta,-15);
    assert.equal(a.timeline[2].status,"exited");
    assert.equal(a.timeline[3].status,"unobserved");
    assert.equal(a.timeline[3].share,null);
    assert.equal(a.timeline[4].status,"returned");
    assert.equal(a.timeline[4].delta,null);
    assert.equal(a.timeline[6].status,"after_gap");
    assert.equal(a.timeline[6].delta,null);
    assert.equal(r.years[3].observed,false);
    assert.equal(annualRankingHistory(events,{...p,from_year:2024}).detail.returns,0);
    assert.equal(annualRankingHistory(events,{...p,q:"Other 0",entity:"Other 0"}).detail.best_rank,15);
    assert.equal(annualRankingHistory(events,{...p,to_year:2025}).detail.current_streak,0);
    assert.throws(()=>annualRankingHistory(events,{...p,from_year:2027}));
    assert.throws(()=>annualRankingHistory(events,{...p,limit:5}));
    assert.equal(annualRankingHistory([],p).total,0);
});
test("annual ranking history handles absent entities, zero events, ties and time zones",()=>{
    const e=(artist,ts,ms=100)=>({ts,ms,artist,title:artist,uri:"spotify:track:"+artist,album:"Album"});
    const events=[e("A","2024-12-31T23:59:00.000Z"),e("B","2025-01-02T00:00:00.000Z"),e("C","2025-01-02T00:00:00.000Z",0),e("B","2026-01-01T00:00:00.000Z"),e("A","2027-01-01T00:00:00.000Z")];
    const a=annualRankingHistory(events,{entity:"A",tz:"Asia/Tokyo",limit:10}).detail;
    assert.equal(a.timeline[0].year,2025);assert.equal(a.timeline[0].rank,1);
    assert.equal(a.timeline[1].rank,null);assert.equal(a.timeline[1].share,0);assert.equal(a.timeline[1].status,"exited");
    assert.equal(a.timeline[2].status,"returned");
    assert.equal(annualRankingHistory(events,{q:"C"}).total,0);
});
test("annual rank history synthetic scale and bounded pages",()=>{
    const start=Date.UTC(2013,0,1),events=Array.from({length:100000},(_,i)=>({ts:new Date(start+i*3600000).toISOString(),uri:"spotify:track:"+i%1000,title:"Track "+i%1000,artist:"Artist "+i%200,album:"Album",ms:120000}));
    const begin=performance.now(),a=annualRankingHistory(events,{limit:100,scope:"all",entity:"Artist 1"});
    assert.equal(a.total,200);assert.equal(a.rows.length,25);assert.equal(a.detail.timeline.length,a.years.length);
    assert.equal(a.years.reduce((s,y)=>s+y.plays,0),100000);
    console.log("100k-event annual ranking history:",Math.round(performance.now()-begin),"ms");
});

import {archiveSearch,recap,listeningDecades,csvText,safeArtwork} from "../app/static/extras.js";
test("global search includes unranked and library-only entries, supports accents and bounds results",()=>{
    const track={title:"Été",artist:"Artist",album:"Album",uri:"spotify:track:one",release_date:"1999",artwork:"https://i.scdn.co/image/abc"};
    const p={id:1,name:"my_playlist",tracks:[track,{...track,title:"Other",uri:"spotify:track:two"}]};
    const e={...track,ts:"2024-01-01T00:00:00.000Z",ms:60000};
    const search=archiveSearch([p],[e],{q:"ete"});
    assert.equal(search.total,1);
    assert.equal(search.rows[0].history,true);assert.equal(search.rows[0].library,true);
    const detail=archiveSearch([p],[e],{q:"ete",entity:search.rows[0].key}).detail;
    assert.equal(detail.collections[0].name,"My playlist");
    assert.equal(detail.artwork,track.artwork);
    assert.equal(archiveSearch([p],[e],{q:"Other",type:"tracks"}).rows[0].history,false);
    assert.equal(archiveSearch([p],[e],{q:"my playlist",type:"playlists"}).total,1);
    assert.equal(safeArtwork("https://i.scdn.co.evil.example/image/abc"),null);
    assert.equal(safeArtwork("https://i.scdn.co/image/abc?secret=1"),null);
});
test("recap totals, exact decade matching, partial coverage and safe CSV",()=>{
    const p={id:1,name:"one",tracks:[{uri:"spotify:track:1",release_date:"1999"},{uri:"spotify:track:2",release_date:"2010"},{uri:"spotify:track:2",release_date:"2020"}]};
    const events=[1,2,3].map(i=>({uri:"spotify:track:"+i,title:"Song "+i,artist:"Artist",album:"Album",ms:i*60000,ts:"2024-12-31T23:59:00.000Z"}));
    const s={start_a:"2025-01-01",end_a:"2025-12-31",tz:"Asia/Tokyo"};
    const a=recap(events,s),d=listeningDecades([p],events,s);
    assert.equal(a.ms,360000);assert.equal(a.plays,3);assert.equal(a.active_days,1);assert.equal(a.partial,true);assert.equal(a.tracks[0].name,"Song 3");
    assert.equal(d.matched_ms,60000);assert.equal(d.ambiguous_ms,120000);assert.equal(d.unknown_ms,180000);
    assert.equal(d.decades[0].decade,1990);
    assert.equal(csvText([["=SUM(1,2)",'a"b',-1]]),"\uFEFF\"'=SUM(1,2)\",\"a\"\"b\",\"-1\"\r\n");
    assert.throws(()=>recap(events,{...s,end_a:"2025-02-30"}));
});
test("1M-event recap and search scale regression",()=>{
    const start=Date.UTC(2010,0,1),events=Array.from({length:1000000},(_,i)=>({ts:new Date(start+i*600000).toISOString(),uri:"spotify:track:"+i%3000,title:"Song "+i%3000,artist:"Artist "+i%500,album:"Album",ms:1000}));
    const begin=performance.now(),a=recap(events,{start_a:"2010-01-01",end_a:"2030-12-31"}),s=archiveSearch([],events,{q:"Song",type:"tracks"});
    assert.equal(a.ms,1000000000);assert.equal(a.distinct_tracks,3000);assert.equal(s.total,3000);assert.equal(s.rows.length,25);
    console.log("1M-event recap and search:",Math.round(performance.now()-begin),"ms");
});

import {readFileSync} from "node:fs";
test("literal UI translation keys are present and preferences preserve source language",async()=>{
    const app=readFileSync(new URL("../app/static/app.js",import.meta.url),"utf8"),html=readFileSync(new URL("../app/static/index.html",import.meta.url),"utf8"),dictionary=readFileSync(new URL("../app/static/i18n.js",import.meta.url),"utf8");
    const keys=new Set([...dictionary.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/g)].map(m=>JSON.parse('"'+m[1]+'"')));
    const used=[...app.matchAll(/\b(?:tr|t|panel|stat|empty)\("((?:[^"\\]|\\.)*)"/g),...html.matchAll(/data-i18n="([^"]+)"/g)].map(m=>m[1]);
    assert.deepEqual([...new Set(used.filter(k=>!keys.has(k)))],[]);
    const {setLanguage,t}=await import("../app/static/i18n.js");
    setLanguage("fr");assert.equal(t("Download PNG"),"Télécharger le PNG");setLanguage("en");assert.equal(t("Download PNG"),"Download PNG");
});

import {playlistLabel,validatePlaylistLabel} from "../app/static/playlist-name.js";
test("custom playlist labels preserve source identity, survive import and optional backup",async()=>{
    clearMemory();
    const csv=new Blob(["Track URI,Track Name\nspotify:track:one,Demo\n"]);
    const load=()=>memoryApi("import?filename=my__playlist.csv",{method:"POST",body:csv});
    await load();
    const id=(await memoryApi("playlists"))[0].id;
    const label="my _ literal 🎵";
    await memoryApi("playlists/"+id+"/label",{method:"POST",body:JSON.stringify({label})});
    await load();
    const p=(await memoryApi("playlists"))[0];
    assert.equal(p.id,id);assert.equal(p.name,"my__playlist");assert.equal(playlistLabel(p),label);
    const search=await memoryApi("analysis?kind=search&type=playlists&q=literal");
    assert.equal(search.rows[0].name,label);
    const backup=await memoryApi("backup");
    clearMemory();
    assert.equal((await memoryApi("playlists")).length,0);
    await memoryApi("restore",{method:"POST",body:backup});
    assert.equal(playlistLabel((await memoryApi("playlists"))[0]),label);
    await memoryApi("playlists/"+id+"/label",{method:"POST",body:JSON.stringify({label:null})});
    assert.equal(playlistLabel((await memoryApi("playlists"))[0]),"My playlist");
    assert.throws(()=>validatePlaylistLabel("bad\nname"));
    clearMemory();
});

import {collectHistory} from "../app/static/local-core.js";
import {createHash} from "node:crypto";
test("bounded history import preserves previous fingerprints and reports exact progress",async()=>{
    const source={ts:"2026-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"Demo",spotify_track_uri:"spotify:track:demo",ip_addr:"private"};
    const raw=JSON.stringify([...Array.from({length:1030},(_,i)=>({...source,ts:new Date(Date.UTC(2026,0,1)+i*1000).toISOString()})),source,{episode_name:"Podcast",ts:source.ts,ms_played:10}]);
    const parsed=parseHistory(raw).events;
    const old=await fingerprint(parsed);
    assert.deepEqual(old.map(x=>x.id),parsed.map(x=>createHash("sha256").update(x.identity).digest("hex")));
    const existing=new Map([[old[0].id,old[0]]]),progress=[];
    const result=await collectHistory(raw,existing,p=>progress.push(p));
    assert.equal(existing.size,1);
    assert.equal(result.staged.size,1029);assert.equal(result.excluded,1);assert.equal(result.duplicates,2);
    assert.deepEqual([...result.staged.keys()],[...new Set(old.map(x=>x.id))].slice(1));
    assert.deepEqual(progress[0],{stage:"history",done:0,total:1032});
    assert.deepEqual(progress.at(-1),{stage:"history",done:1032,total:1032});
    assert.equal(JSON.stringify([...result.staged.values()]).includes("private"),false);
    clearMemory();
    const messages=[];
    const a=await memoryApi("import?filename=history.json",{method:"POST",body:new Blob([raw])},p=>messages.push(p));
    assert.equal(a.plays,1030);assert.equal(a.duplicates,1);assert.equal(a.excluded,1);
    assert.equal(messages[0].stage,"entry");
    assert.deepEqual(messages.filter(p=>p.stage==="history").at(-1),{stage:"history",done:1032,total:1032,entry:1,totalEntries:1,name:"history.json"});
    assert.deepEqual(messages.at(-1),{stage:"commit",done:1030,total:1030,entry:1,totalEntries:1,name:"history.json"});
    const b=await memoryApi("import?filename=history.json",{method:"POST",body:new Blob([raw])});
    assert.equal(b.plays,0);assert.equal(b.duplicates,1031);
    await assert.rejects(()=>memoryApi("import?filename=broken.json",{method:"POST",body:new Blob(["not JSON"])}));
    assert.equal((await memoryApi("stats")).events,1030);
    clearMemory();
});
test("ZIP extraction rejects a declaration smaller than actual output",async()=>{
    const [entry]=zipEntries(makeZip("Track URI,Track Name\nspotify:track:1,Demo\n",8));
    await assert.rejects(()=>extractEntry({...entry,length:entry.length-1}));
});

test("invalid calendar dates, equal rank tie-breaking and literal playlist search",()=>{
    assert.equal(parseHistory(JSON.stringify([{ts:"2024-02-30T00:00:00Z",ms_played:1000,master_metadata_track_name:"Invalid"}])).excluded,1);
    assert.throws(()=>stats([],[],[],[],{year:"0"}));
    assert.throws(()=>stats([],[],[],[],{until:"2024-02-30"}));
    const a={ts:"2024-01-01T00:00:00.000Z",uri:"spotify:track:1",title:"Z",artist:"Z",album:"Album",ms:1000},b={...a,uri:"spotify:track:2",title:"a",artist:"a"};
    assert.deepEqual(stats([b,a]).artists.map(x=>x.name),["Z","a"]);
    const changed={...a,title:"A"};
    assert.deepEqual(stats([a,changed]).tracks,stats([changed,a]).tracks);
    const p=parsePlaylist("x","Track Name,Artist Name(s)\n100%,Artist\nUnder_score,Artist\n");
    assert.equal(playlistDetail(p,"%").total,1);
    assert.equal(playlistDetail(p,"_").total,1);
    assert.equal(playlistDetail(p,"100% artist").total,1);
});

import {listeningInsights,listeningJournal,insightsReducer} from "../app/static/analytics.js";
test("inclusive date range and insights preserve pre-period discoveries and repeat context",()=>{
    const e=(ts,artist,uri,ms,shuffle)=>({ts,artist,uri,title:uri,album:"Album",ms,shuffle,skipped:null});
    const rows=[e("2024-01-01T00:00:00.000Z","A","a",3600000,true),e("2024-02-01T00:00:00.000Z","A","a",3600000,false),e("2024-02-01T01:00:00.000Z","A","a",3600000,true),e("2024-02-02T00:00:00.000Z","B","b",7200000,null),e("2024-02-03T00:00:00.000Z","B","b",0,false)];
    const p={since:"2024-02-01",until:"2024-02-03"};
    const a=listeningInsights(rows,p);
    assert.equal(a.ms,14400000);assert.equal(a.plays,3);assert.equal(a.top1,.5);assert.equal(a.effective_artists,2);assert.equal(a.repeat_events,2);assert.equal(a.consecutive_repeats,1);
    assert.deepEqual(a.shuffle,{on:1,off:1,unknown:1});
    assert.equal(a.thresholds[0].tracks,2);assert.equal(a.thresholds[1].tracks,0);
    assert.equal(a.months[0].discoveries,1);assert.equal(a.months[0].active_days,2);
    assert.equal(listeningJournal(rows,p).total,4);assert.equal(listeningJournal(rows,{...p,q:"a"}).total,4); // album is "Album"
    assert.equal(listeningJournal(rows,{...p,q:"not found"}).total,0);
    assert.equal(stats(rows,[],[],[],p).total_ms,a.ms);
    assert.equal(historyAnalysis(rows,[],p).new_tracks,1);
    assert.throws(()=>listeningInsights(rows,{since:"2024-02-30"}));
    assert.throws(()=>stats(rows,[],[],[],{since:"2024-03-01",until:"2024-02-01"}));
});
test("fictional demo is explicit, isolated and disposable",async()=>{
    clearMemory();
    await memoryApi("demo",{method:"POST"});
    const d=await memoryApi("stats");assert.equal(d.events,2160);assert.equal(d.playlists,1);
    await assert.rejects(()=>memoryApi("import?filename=one.csv",{method:"POST",body:new Blob(["Track Name\nReal"])}));
    await assert.rejects(()=>memoryApi("backup"));
    await assert.rejects(()=>memoryApi("demo",{method:"POST"}));
    clearMemory();assert.equal((await memoryApi("stats")).events,0);
    await memoryApi("import?filename=one.csv",{method:"POST",body:new Blob(["Track Name\nReal"])});
    await assert.rejects(()=>memoryApi("demo",{method:"POST"}));clearMemory();
});

import {captureSnapshot,compareSnapshots,snapshotView} from "../app/static/snapshots.js";
test("snapshot occurrence changes distinguish insertion, removal, reorder and rollback",()=>{
    const t=(id,title=id)=>({uri:"spotify:track:"+id,title,artist:"Artist"});
    const A=t("a"),B=t("b"),C=t("c"),D=t("d"),history=[];
    assert.equal(captureSnapshot(history,[A,A,B,C],"2024-01-01T00:00:00.000Z"),true);
    assert.equal(captureSnapshot(history,[t("a","New title"),A,B,C]),false);
    captureSnapshot(history,[D,A,B,C],"2024-02-01T00:00:00.000Z");
    const d=compareSnapshots(history[0],history[1]);
    assert.deepEqual([d.added,d.removed,d.shared,d.reordered],[1,1,3,0]);
    assert.equal(compareSnapshots(history[0],history[1],{mode:"removed"}).rows[0].position_a,2);
    captureSnapshot(history,[D,C,B,A],"2024-03-01T00:00:00.000Z");
    assert.equal(compareSnapshots(history[1],history[2]).reordered,2);
    captureSnapshot(history,[A,A,B,C],"2024-04-01T00:00:00.000Z");
    assert.equal(history.length,4);assert.equal(snapshotView(history,{a:1,b:4}).comparison.added,0);
    assert.equal(snapshotView(history,{a:1,b:4}).comparison.reordered,0);
    assert.throws(()=>snapshotView(history,{a:99,b:1}));
    const noUri=[{uri:null,title:"Song",artist:"A"},{uri:null,title:"Song",artist:"B"}];
    assert.equal(compareSnapshots({version:1,tracks:noUri},{version:2,tracks:[noUri[1]]}).removed,1);
});
test("snapshot import, labels, legacy backup and restore",async()=>{
    clearMemory();
    const load=async ids=>memoryApi("import?filename=one.csv",{method:"POST",body:new Blob(["Track URI,Track Name,Artist Name(s)\n"+ids.map(id=>"spotify:track:"+id+","+id+",Artist").join("\n")+"\n"])});
    await load(["a","a","b"]);await load(["a","a","b"]);
    assert.equal((await memoryApi("playlists/1/snapshots")).versions.length,1);
    await memoryApi("playlists/1/label",{method:"POST",body:JSON.stringify({label:"My playlist"})});
    await load(["c","a","b"]);
    let h=await memoryApi("playlists/1/snapshots");
    assert.deepEqual([h.comparison.added,h.comparison.removed,h.comparison.reordered],[1,1,0]);
    assert.equal((await memoryApi("playlists"))[0].display_name,"My playlist");
    const blob=await memoryApi("backup");
    clearMemory();await memoryApi("restore",{method:"POST",body:blob});
    assert.deepEqual(await memoryApi("playlists/1/snapshots"),h);
    const old=JSON.parse(await blob.text());delete old.snapshots;old.version=1;
    await memoryApi("restore",{method:"POST",body:new Blob([JSON.stringify(old)])});
    assert.equal((await memoryApi("playlists/1/snapshots")).versions.length,0);
    await load(["b","a"]);
    h=await memoryApi("playlists/1/snapshots");
    assert.equal(h.versions[0].observed_at,null);assert.equal(h.versions.length,2);
    const invalid=JSON.parse(await (await memoryApi("backup")).text());invalid.snapshots[0].playlist_id=99;
    await assert.rejects(()=>memoryApi("restore",{method:"POST",body:new Blob([JSON.stringify(invalid)])}));
    assert.equal((await memoryApi("playlists/1/snapshots")).versions.length,2);
    clearMemory();
});

import {classifyPlatform} from "../app/static/platform.js";
test("multi-artist comparisons use full ranks, missing years and shared denominators",()=>{
    const e=(artist,y,ms)=>({ts:y+"-06-01T00:00:00.000Z",ms,artist,title:"Song",uri:"spotify:track:"+artist,album:"Album"});
    const events=[e("A",2022,100),e("B",2022,200),e("C",2022,300),e("B",2024,200),e("C",2024,100)];
    const p={kind:"multi-artists",from_year:2022,to_year:2024,selected:JSON.stringify(["A","B"]),q:"C"};
    const a=annualRankingHistory(events,{...p,type:"artists"});
    assert.deepEqual(a.options,["C"]);
    assert.equal(a.series[0].timeline[0].rank,3);
    assert.equal(a.series[0].timeline[0].share,1/6);
    assert.equal(a.series[0].timeline[1].share,null);
    assert.equal(a.series[0].timeline[2].rank,null);
    assert.equal(a.series[0].timeline[2].share,0);
    assert.equal(a.series[1].timeline[2].rank,1);
    assert.throws(()=>annualRankingHistory(events,{...p,selected:"{}"}));
    assert.throws(()=>annualRankingHistory(events,{...p,selected:JSON.stringify(Array(7).fill("A"))}));
});
test("platform categories preserve privacy and old fingerprint on reimport",async()=>{
    assert.equal(classifyPlatform("Android TV"),"tv");
    assert.equal(classifyPlatform("Android OS 15 device-secret"),"android");
    assert.equal(classifyPlatform("web_player"),"web");
    assert.equal(classifyPlatform("unknown unique-device-id"),"other");
    assert.equal(classifyPlatform(null),null);
    clearMemory();
    const raw=JSON.stringify([{ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"Demo",platform:"Windows 11 secret-device"}]);
    const file=new Blob([raw]);
    await memoryApi("import?filename=history.json",{method:"POST",body:file});
    const old=JSON.parse(await (await memoryApi("backup")).text());
    assert.equal(old.events[0].platform,"windows");assert.equal(JSON.stringify(old).includes("secret-device"),false);
    delete old.events[0].platform;
    await memoryApi("restore",{method:"POST",body:new Blob([JSON.stringify(old)])});
    assert.equal((await memoryApi("analysis?kind=insights")).platforms[0].platform,"unknown");
    const result=await memoryApi("import?filename=history.json",{method:"POST",body:file});
    assert.equal(result.plays,0);assert.equal(result.duplicates,1);
    assert.equal((await memoryApi("analysis?kind=insights")).platforms[0].platform,"windows");
    assert.equal((await memoryApi("stats")).events,1);
    clearMemory();
});

import {validateWrappedDetails} from "../app/static/wrapped.js";
import {buildReport} from "../app/static/report.js";
test("official rankings persist separately and survive backups",async()=>{
    clearMemory();
    const v={year:2024,artists:[{name:"Artist A"}],tracks:[{name:"Song",artist:"Artist B"}]};
    await memoryApi("wrapped",{method:"POST",body:JSON.stringify({"2024":1234})});
    await memoryApi("wrapped-details",{method:"POST",body:JSON.stringify(v)});
    assert.deepEqual(await memoryApi("wrapped-details"),[validateWrappedDetails(v)]);
    const before=await memoryApi("stats");assert.equal(before.total_ms,0);assert.equal(before.wrapped[0].minutes,1234);
    const blob=await memoryApi("backup");clearMemory();
    await memoryApi("restore",{method:"POST",body:blob});
    assert.deepEqual(await memoryApi("wrapped-details"),[validateWrappedDetails(v)]);
    await memoryApi("wrapped",{method:"POST",body:JSON.stringify({"2024":1235})});
    assert.deepEqual(await memoryApi("wrapped-details"),[validateWrappedDetails(v)]);
    assert.throws(()=>validateWrappedDetails({...v,artists:Array(11).fill({name:"A"})}));
    assert.throws(()=>validateWrappedDetails({...v,tracks:[{name:""}]}));
    await assert.rejects(()=>memoryApi("wrapped-details",{method:"POST",body:JSON.stringify({...v,year:0})}));
    clearMemory();await memoryApi("demo",{method:"POST"});
    await assert.rejects(()=>memoryApi("wrapped-details",{method:"POST",body:JSON.stringify(v)}));clearMemory();
});
test("standalone report escapes user values and separates official year figures",()=>{
    const events=[{ts:"2024-01-01T00:00:00.000Z",ms:60000,title:"<script>alert(1)</script>",artist:"Artist",album:"Album",uri:"spotify:track:1",platform:"windows"}];
    const p={since:"2024-01-01",until:"2024-12-31"};
    const d={stats:stats(events,[],[],[],p),insights:listeningInsights(events,p),history:historyAnalysis(events,[],p),decades:listeningDecades([],events,{start_a:p.since,end_a:p.until}),wrapped:[{year:2024,minutes:999},{year:2023,minutes:777}],details:[{year:2024,artists:[{name:"<img src=x onerror=alert(1)>"}]}],start:p.since,end:p.until,tz:"UTC",metric:"ms",fictional:true};
    const h=buildReport(d);
    assert.ok(h.startsWith("<!doctype html>"));
    assert.ok(h.includes("Official Wrapped archive")&&h.includes("999")&&!h.includes(">777<"));
    assert.ok(h.includes("&lt;script&gt;")&&h.includes("&lt;img src=x"));
    assert.ok(!h.includes("<script")&&!h.includes("<img"));
    assert.ok(h.includes("Fictional demo data")&&h.includes("Listening platforms"));
    assert.ok(buildReport(d,x=>x,"fr").includes('<html lang="fr">'));
});

import {calendarBounds,monthDays,monthIndex,monthLabel,timelineLayout} from "../app/static/calendar.js";
test("monthly calendar observes local boundaries, date filters, leap years and missing days",()=>{
    const s={history_start:"2024-02-01T22:30:00.000Z",history_end:"2024-03-01T10:00:00.000Z",tz:"Asia/Tokyo",since:"2024-02-03",until:"2024-02-29"};
    const b=calendarBounds(s,"2024");
    assert.deepEqual(b,{low:"2024-02-03",high:"2024-02-29"});
    const m=monthDays("2024-02",b,[{label:"2024-02-02",ms:9000},{label:"2024-02-03",ms:3600000}]);
    assert.equal(m.offset,3);assert.equal(m.days.length,29);
    assert.deepEqual(m.days[1],{date:"2024-02-02",day:2,available:false,ms:null});
    assert.equal(m.days[2].ms,3600000);assert.equal(m.days[3].ms,0);
    assert.equal(monthDays("2023-02",b,[]).days.length,28);
    assert.equal(calendarBounds(s,"2023"),null);
    assert.equal(calendarBounds({...s,history_end:null}),null);
    assert.equal(monthLabel(monthIndex("2024-12")+1),"2025-01");
    assert.equal(monthIndex("2024-13"),null);
    assert.throws(()=>monthDays("2024-00",b,[]));
});
test("timeline preserves chronological distance and breaks unobserved periods",()=>{
    const x=timelineLayout([{name:"2024-05",value:5},{name:"2024-01",value:1},{name:"2024-02",value:2}]);
    assert.deepEqual(x.points.map(p=>p.fraction),[0,.25,1]);
    assert.deepEqual(x.segments.map(s=>s.map(p=>p.name)),[["2024-01","2024-02"],["2024-05"]]);
    const y=timelineLayout([{name:"2020",value:1},{name:"2021",value:0},{name:"2024",value:3}]);
    assert.deepEqual(y.points.map(p=>p.fraction),[0,.25,1]);assert.equal(y.segments.length,2);
    assert.equal(timelineLayout([{name:"2024",value:1}]).points[0].fraction,.5);
    assert.deepEqual(timelineLayout([]),{points:[],segments:[]});
});

test("ZIP parser rejects mismatched local name, flags and central-directory length",()=>{
    const a=makeZip("Track Name\nSong\n",0);
    const badName=Buffer.from(a);badName[30]=65;
    assert.throws(()=>zipEntries(badName),/filename mismatch/);
    const badFlags=Buffer.from(a);badFlags.writeUInt16LE(1,6);
    assert.throws(()=>zipEntries(badFlags),/compression mismatch/);
    const badSize=Buffer.from(a);const end=badSize.length-22;
    badSize.writeUInt32LE(badSize.readUInt32LE(end+12)-1,end+12);
    assert.throws(()=>zipEntries(badSize));
});
test("backup accepts full Unicode source names and rejects invalid encoding and exhausted IDs",async()=>{
    clearMemory();
    const name="🎵".repeat(150),file=new Blob(["Track Name\nSong\n"]);
    await memoryApi("import?filename="+encodeURIComponent(name+".csv"),{method:"POST",body:file});
    const blob=await memoryApi("backup");
    const s=JSON.parse(await blob.text());
    assert.equal((await validateBackup(blob)).playlists[0].name,name);
    s.playlists[0].id=Number.MAX_SAFE_INTEGER;
    await assert.rejects(()=>validateBackup(new Blob([JSON.stringify(s)])));
    await assert.rejects(()=>validateBackup(new Blob([new Uint8Array([0xff])])));
    await assert.rejects(()=>memoryApi("wrapped",{method:"POST",body:"[]"}));
    assert.equal((await memoryApi("playlists"))[0].name,name);
    clearMemory();
});


test("ZIP member size is bounded before allocation",async()=>{
    const zip=makeZip("Track Name\nSong\n",8);
    const end=zip.length-22,central=zip.readUInt32LE(end+16);
    const [entry]=zipEntries(zip);
    zip.writeUInt32LE(150*1024*1024+1,central+24);
    assert.throws(()=>zipEntries(zip),/ZIP member exceeds/);
    await assert.rejects(()=>extractEntry({...entry,length:150*1024*1024+1}),/extraction limits/);
    const stored=makeZip("Track Name\nSong\n",0);
    const c=stored.readUInt32LE(stored.length-22+16);
    stored.writeUInt32LE(stored.readUInt32LE(c+24)+1,c+24);
    assert.throws(()=>zipEntries(stored),/stored length mismatch/);
});

test("memory cache retains recently accessed stats and invalidates on import",async()=>{
    clearMemory();
    try{
        const first=await memoryApi("stats?year=2020");
        for(let y=2021;y<=2025;y++)await memoryApi("stats?year="+y);
        assert.strictEqual(await memoryApi("stats?year=2020"),first);
        await memoryApi("stats?year=2026");
        assert.strictEqual(await memoryApi("stats?year=2020"),first);
        await memoryApi("import?filename=one.csv",{method:"POST",body:new Blob(["Track Name\nSong\n"])});
        assert.notStrictEqual(await memoryApi("stats?year=2020"),first);
    }finally{clearMemory();}
});


test("batched history handles nested JSON, escaped delimiters and atomic late errors",async()=>{
    clearMemory();
    try{
        const records=Array.from({length:1025},(_,i)=>({ts:new Date(Date.UTC(2025,0,1)+i*1000).toISOString(),ms_played:1000,master_metadata_track_name:'Song , ] } " \\ '+i,extra:{nested:[1,{x:"[},]"},null]}}));
        const raw=JSON.stringify(records),expected=await fingerprint(parseHistory(raw).events);
        const got=await collectHistory(raw,new Map());
        const bounded=await collectHistory(raw,new Map(),undefined,undefined,0);
        assert.deepEqual([...got.staged.values()],expected);
        assert.deepEqual([...bounded.staged.values()],expected);
        const options=body=>({method:"POST",body:new Blob([body])});
        assert.equal((await memoryApi("import?filename=one.json",options(raw))).plays,1025);
        for(const bad of [raw.slice(0,-1)+",]",raw+" null","[1,2,]",'{"ts":"x"}',"[{},null]",raw.slice(0,-1)+',{"broken":}]']){
            await assert.rejects(()=>memoryApi("import?filename=bad.json",options(bad)));
            await assert.rejects(()=>collectHistory(bad,new Map(),undefined,undefined,0));
            assert.equal((await memoryApi("stats")).events,1025);
        }
        assert.equal((await memoryApi("import?filename=empty.json",options("[ \r\n\t ]"))).plays,0);
    }finally{clearMemory();}
});

test("journal pagination uses exact totals, stable ties and invalidates sorted index after import",async()=>{
    clearMemory();
    try{
        const records=Array.from({length:125},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+Math.floor(i/2)*1000).toISOString(),ms_played:i%7?1000:0,master_metadata_track_name:"Song "+i}));
        records.reverse();
        const raw=JSON.stringify(records),expected=await fingerprint(parseHistory(raw).events);
        const put=body=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([body])});
        await put(raw);
        for(const offset of [0,50,100,150]){
            const params={q:"song",offset};
            assert.deepEqual(await memoryApi("analysis?kind=journal&q=song&offset="+offset),listeningJournal(expected,params));
        }
        const before=await memoryApi("analysis?kind=journal");
        await put(JSON.stringify([{...records[0],ts:"2025-01-01T00:00:00Z",master_metadata_track_name:"Newest"}]));
        const after=await memoryApi("analysis?kind=journal");
        assert.equal(after.total,before.total+1);
        assert.equal(after.rows[0].title,"Newest");
        const unordered=expected.slice().reverse();
        assert.deepEqual(historyAnalysis(unordered),historyAnalysis(unordered.values()));
        assert.deepEqual(listeningInsights(unordered),listeningInsights(unordered.values()));
    }finally{clearMemory();}
});


import {localClock} from "../app/static/clock.js";
test("fast local clock preserves exact DST, half-hour and quarter-hour boundaries",()=>{
    const times=["2024-03-10T06:59:59.999Z","2024-03-10T07:00:00.000Z","2024-11-03T05:59:59.999Z","2024-11-03T06:00:00.000Z","2024-01-01T18:14:59.999Z","2024-01-01T18:15:00.000Z","0001-01-02T00:00:00.000Z"];
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","America/New_York","Asia/Kathmandu","Pacific/Chatham","Australia/Lord_Howe"]){
        const date=localClock(tz),hour=localClock(tz,true),reference=new Intl.DateTimeFormat("en-GB",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hourCycle:"h23"});
        for(const ts of times){
            const p=Object.fromEntries(reference.formatToParts(new Date(ts)).filter(x=>x.type!=="literal").map(x=>[x.type,x.value]));
            const expected=p.year.padStart(4,"0")+"-"+p.month+"-"+p.day;
            assert.equal(date(ts),expected);assert.equal(hour(ts).slice(0,10),expected);assert.equal(hour(ts).slice(11,13),p.hour);
        }
    }
});

test("streamed backup roundtrip handles Unicode chunk boundaries, reordered fields and late errors",async()=>{
    clearMemory();
    try{
        const records=Array.from({length:1100},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:1000,master_metadata_track_name:'音楽🎵 , ] } " \\ '+i}));
        await memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(records)])});
        const blob=await memoryApi("backup"),source=await blob.text();
        assert.ok(blob.size>65536);
        const parsed=JSON.parse(source);
        const reversed=Object.fromEntries(Object.entries(parsed).reverse());
        await memoryApi("restore",{method:"POST",body:new Blob([JSON.stringify(reversed)])});
        assert.equal((await memoryApi("stats")).events,1100);
        const old=await memoryApi("stats");
        const invalid=[source.slice(0,-1)+',"events":[]}',source+" {}",source.slice(0,-1)+',}',source.replace('"version":2','"version":99'),JSON.stringify({...parsed,events:[...parsed.events,parsed.events[0]]})];
        for(const value of invalid){
            await assert.rejects(()=>memoryApi("restore",{method:"POST",body:new Blob([value])}));
            assert.strictEqual(await memoryApi("stats"),old);
        }
        await assert.rejects(()=>memoryApi("restore",{method:"POST",body:new Blob([source,new Uint8Array([0xff])])}));
        assert.strictEqual(await memoryApi("stats"),old);
    }finally{clearMemory();}
});


import {quality,collectionListening,genealogy,candidates,archaeology,timeMachine} from "../app/static/research.js";
test("research collection identity, directional overlap and missing-history semantics",()=>{
    const track=(uri,title,artist="A",extra={})=>({uri,title,artist,...extra});
    const a=track("spotify:track:a","Song","A",{added:"2024-01-03T00:00:00.000Z",isrc:"USABC1234567"}),local=track("spotify:local:a","Song"),remix=track("spotify:track:r","Song (Live)"),other=track("spotify:track:b","Other");
    const playlists=[{id:1,name:"Collection",tracks:[a,a,local,remix]},{id:2,name:"Subset",tracks:[a,other,other]}];
    const events=[{...a,ts:"2024-01-01T00:00:00.000Z",ms:1000},{...other,ts:"2024-04-01T00:00:00.000Z",ms:2000},{...local,ts:"2024-01-01T00:00:00.000Z",ms:0}];
    const q=quality(playlists,events);assert.equal(q.collection.entries,7);assert.equal(q.collection.local_uri,1);assert.equal(q.history.events,3);assert.equal(q.unobserved_months,2);assert.equal(q.genres_available,false);
    const c=collectionListening(playlists,events,{id:"1",mode:"matched"});assert.equal(c.collection_tracks,3);assert.equal(c.matched,1);assert.equal(c.unobserved,2);assert.equal(c.outside,1);assert.equal(c.rows[0].delay_days,2);
    const g=genealogy(playlists,{id:"1"});assert.equal(g.relations[0].shared,1);assert.equal(g.relations[0].selected_coverage,1/3);assert.equal(g.relations[0].other_coverage,1/2);assert.equal(g.exclusive,2);
    const i=candidates(playlists,{id:"1"});assert.equal(i.identities,3);assert.equal(i.repeated_identities,1);assert.equal(i.metadata_groups,1);assert.equal(i.family_groups,1);assert.equal(i.local_groups,2);
    assert.equal(collectionListening(playlists,[],{id:"1"}).unobserved,3);
});
test("archaeology handles unsorted records, exact thresholds, zero plays and observed last date",()=>{
    const e=(ts,title,ms=1000)=>({ts,uri:"spotify:track:"+title,title,artist:"A",ms});
    const rows=[e("2025-01-01T00:00:00.000Z","Song"),e("2024-01-01T00:00:00.000Z","Song"),e("2024-02-01T00:00:00.000Z","Old"),e("2026-01-01T00:00:00.000Z","Zero",0)];
    const a=archaeology(rows,{limit:365});assert.equal(a.rediscovered,1);assert.equal(a.rows[0].gap_days,366);assert.equal(a.last,"2025-01-01");
    assert.equal(archaeology(rows,{limit:180,mode:"inactive"}).rows[0].title,"Old");
    const m=timeMachine(rows,{start_a:"2026-01-01",tz:"UTC"});assert.equal(m.observed_years,3);assert.equal(m.rows[0].positive,0);assert.equal(m.rows[1].tracks[0].title,"Song");
    assert.throws(()=>timeMachine(rows,{start_a:"2025-02-29"}));
});
test("large research collections use distinct membership and bounded candidate output",()=>{
    const playlists=Array.from({length:24},(_,p)=>({id:p+1,name:"Playlist "+p,tracks:Array.from({length:10000},(_,i)=>({uri:"spotify:track:"+((i+p*100)%12000),title:"Song "+i,artist:"Artist "+i%500}))}));
    const r=genealogy(playlists,{id:"1"});assert.equal(r.unique,10000);assert.equal(r.relations.length,23);assert.equal(r.rows.length,50);assert.equal(r.rows[0].collections,24);
    const c=candidates(playlists,{id:"1"});assert.equal(c.identities,10000);assert.ok(c.rows.length<=50);
});


import {musicalProfile,musicalChaos,profileReducer} from "../app/static/musical-profile.js";
test("musical eras use exact artist share shifts, do not bridge sparse or missing months",()=>{
    const month=(m,artist,year=2024,n=24)=>Array.from({length:n},(_,i)=>({ts:new Date(Date.UTC(year,m-1,1+i%3,0,i)).toISOString(),title:artist,artist,uri:"spotify:track:"+artist,ms:1000}));
    const events=[...month(1,"A"),...month(2,"A"),...month(3,"B"),...month(4,"A",2024,2),...month(6,"B"),...month(7,"B")].reverse();
    const a=musicalProfile(events,{mode:"eras"});assert.equal(a.qualified_months,5);assert.equal(a.sparse_months,1);assert.equal(a.unobserved_months,1);
    assert.deepEqual(a.rows.map(x=>[x.start,x.end,x.reason]),[["2024-01","2024-02","first"],["2024-03","2024-03","abrupt"],["2024-06","2024-07","gap"]]);
    const t=musicalProfile(events,{mode:"eras",type:"transitions"});assert.deepEqual(t.rows.map(x=>x.distance),[0,1,null,null,0]);assert.equal(t.rows[3].missing_months,1);
    const unknown=month(8,"A").map((x,i)=>({...x,artist:i<5?"A":null}));assert.equal(musicalProfile(unknown).qualified_months,0);
});
test("musical DNA reports presence only in qualified years and does not compare across gaps",()=>{
    const year=(y,a,n=24)=>Array.from({length:n},(_,i)=>({ts:new Date(Date.UTC(y,0,1+i%3,0,i)).toISOString(),artist:a,title:a,ms:1000}));
    const events=[...year(2020,"A"),...year(2021,"A"),...year(2021,"B"),...year(2023,"B")];
    const a=musicalProfile(events,{mode:"dna"});assert.equal(a.qualified_years,3);assert.equal(a.persistent_count,0);assert.equal(a.rows[1].previous_distance,.5);assert.equal(a.rows[2].previous_distance,null);
    assert.equal(musicalProfile(events,{mode:"dna",type:"movement"}).rows.length,0);
    const m=musicalProfile(events.slice(0,72),{mode:"dna",type:"movement"});assert.equal(m.movement_from,"2020");assert.equal(m.movement_to,"2021");assert.deepEqual(m.rows.map(r=>r.change),[-.5,.5]);
    const p=musicalProfile(events,{mode:"dna",type:"persistent"});assert.equal(p.rows[0].years,2);assert.equal(p.rows[1].years,2);
});
test("musical chaos separates playlist adjacency, observed sessions and unknown metadata",()=>{
    const a={uri:"spotify:track:a",title:"A",artist:"A",release_date:"1985"},b={uri:"spotify:track:b",title:"B",artist:"B",release_date:"2024"},c={uri:"spotify:track:c",title:"C",artist:null,release_date:"2024-99"};
    const p=[{id:1,name:"One",tracks:[a,b,b,c]}];
    const x=musicalChaos(p,[],{id:"1"});assert.equal(x.transitions,3);assert.equal(x.artist_pairs,2);assert.equal(x.artist_change_rate,.5);assert.equal(x.decade_pairs,2);assert.equal(x.decade_jumps[4].count,1);assert.equal(x.known_decade_entries,3);assert.ok(Math.abs(x.effective_artists-1.8)<1e-12);
    const e=(t,m,ms=1000)=>({...t,ts:new Date(Date.UTC(2024,0,1,0,m)).toISOString(),ms});
    const rows=[e(a,0),e(b,1),e(a,2),e(b,2),e(c,3),e(a,4,120000),e(b,40),e(a,41)];
    const y=musicalChaos(p,rows.reverse(),{mode:"listening"});
    assert.equal(y.entries,8);assert.equal(y.transitions,2);assert.equal(y.ambiguous,3);assert.equal(y.overlap,1);assert.equal(y.session_breaks,1);assert.equal(y.artist_change_rate,1);assert.equal(y.decade_change_rate,1);
    const conflicting=[...p,{id:2,name:"Conflict",tracks:[{...a,release_date:"2001"}]}];
    assert.equal(musicalChaos(conflicting,[e(a,0),e(b,1)],{mode:"listening"}).decade_pairs,0);
    assert.equal(quality([{id:1,name:"Invalid",tracks:[c]}],[]).collection.release,0);
});


import {snapshotRetention} from "../app/static/snapshots.js";
test("snapshot retention uses distinct identities, detects observed returns without claiming continuity",()=>{
    const t=n=>({uri:"spotify:track:"+n,title:n,artist:"A"});
    const versions=[{version:1,tracks:[t("A"),t("A"),t("B")]},{version:2,tracks:[t("A"),t("C")]},{version:3,tracks:[t("A"),t("B")]}];
    const r=snapshotRetention(versions);assert.equal(r.distinct,3);assert.equal(r.retained,1);assert.equal(r.removed,1);assert.equal(r.returned,1);assert.equal(r.rows[0].observations,3);
    assert.equal(snapshotRetention(versions,{mode:"returned"}).rows[0].title,"B");
    assert.equal(snapshotRetention(versions,{mode:"absent"}).rows[0].title,"C");
    assert.equal(snapshotRetention([]).retained,0);
});
test("era representative tracks and gradual drift use observed duration and consecutive qualified months",()=>{
    const rows=[];
    for(let m=0;m<3;m++)for(let i=0;i<100;i++){const artist=i<100-40*m?"A":"B";rows.push({ts:new Date(Date.UTC(2024,m,1+i%3,0,i)).toISOString(),title:artist,artist,uri:"spotify:track:"+artist,ms:1000});}
    const a=musicalProfile(rows,{mode:"eras"});assert.equal(a.era_count,1);assert.equal(a.rows[0].tracks[0].title,"A");assert.equal(a.rows[0].tracks[0].ms,180000);
    const d=musicalProfile(rows,{mode:"eras",type:"drift"});assert.equal(d.total,1);assert.ok(Math.abs(d.rows[0].net-.8)<1e-12);
    assert.equal(musicalProfile(rows.filter(r=>!r.ts.startsWith("2024-02")),{mode:"eras",type:"drift"}).total,0);
});
test("stale worker errors cannot destroy a new session",async()=>{
    const previous=globalThis.Worker,instances=[];
    class FakeWorker{constructor(){instances.push(this);}postMessage(m){this.message=m;}terminate(){this.terminated=true;}}
    globalThis.Worker=FakeWorker;
    const client=await import("../app/static/worker-client.js");
    try{
        const first=client.localApi("stats");client.discardSession();await assert.rejects(first,/Session ended/);
        const next=client.localApi("stats");instances[0].onerror();assert.ok(!instances[1].terminated);
        instances[1].onmessage({data:{id:instances[1].message.id,result:{events:1}}});assert.deepEqual(await next,{events:1});
    }finally{client.discardSession();globalThis.Worker=previous;}
});


import {emptyNotes,validateNotes,replaceEra,replaceReview} from "../app/static/research-notes.js";
test("owner annotations are separate, bounded, canonical and survive explicit backup",async()=>{
    clearMemory();
    try{
        const n=replaceEra(emptyNotes(),{tz:"UTC",start:"2024-01",end:"2024-03",label:"My era"});
        const reviewed=replaceReview(n,{a:"spotify:track:b",b:"spotify:local:a",status:"related-version"});
        assert.equal(reviewed.reviews[0].a,"spotify:local:a");
        assert.throws(()=>validateNotes({...reviewed,reviews:[...reviewed.reviews,{a:"spotify:track:b",b:"spotify:local:a",status:"uncertain"}]}));
        assert.throws(()=>replaceEra(n,{tz:"UTC",start:"2024-13",end:"2025-01",label:"Bad"}));
        assert.throws(()=>replaceReview(n,{a:"x",b:"x",status:"uncertain"}));
        await memoryApi("research-notes",{method:"POST",body:JSON.stringify(reviewed)});
        assert.deepEqual(await memoryApi("research-notes"),reviewed);
        const backup=await memoryApi("backup");clearMemory();assert.deepEqual(await memoryApi("research-notes"),emptyNotes());
        await memoryApi("restore",{method:"POST",body:backup});assert.deepEqual(await memoryApi("research-notes"),reviewed);
        assert.equal((await memoryApi("stats")).events,0);
        await assert.rejects(()=>memoryApi("research-notes",{method:"POST",body:JSON.stringify({...reviewed,version:9})}));
        assert.deepEqual(await memoryApi("research-notes"),reviewed);
    }finally{clearMemory();}
});


import {classify} from "../app/static/classifications.js";
import {replaceClassification} from "../app/static/research-notes.js";
test("sourced classifications use exact identities, honest denominators and chronology",()=>{
    const a={uri:"spotify:track:a",title:"A"},b={uri:"spotify:track:b",title:"B"},c={uri:"spotify:local:a",title:"A"};
    const notes=replaceClassification(replaceClassification(emptyNotes(),{identity:a.uri,dimension:"genre",label:"Rock",source:"Owner example"}),{identity:b.uri,dimension:"genre",label:"Pop",source:"Owner example"});
    const p=[{id:1,tracks:[a,b,c,b]}],r=classify(p,[],{mode:"playlist",id:"1",type:"genre"},notes);
    assert.equal(r.entries,4);assert.equal(r.known_entries,3);assert.equal(r.coverage,.75);assert.equal(r.known_pairs,1);assert.equal(r.change_rate,1);
    assert.equal(r.rows[0].label,"Pop");assert.equal(r.rows[0].share_all,.5);
    const e=(t,m,ms=1000)=>({...t,ts:new Date(Date.UTC(2024,0,1,0,m)).toISOString(),ms});
    const x=classify([], [e(a,0),e(b,1),e(c,2),e(a,2),e(b,3)],{mode:"listening",type:"genre"},notes);
    assert.equal(x.known_pairs,1);assert.equal(x.ambiguous,3);assert.equal(x.coverage,.8);assert.equal(x.years[0].coverage,.8);
    assert.throws(()=>replaceClassification(notes,{identity:c.uri,dimension:"genre",label:"Guess",source:""}));
    assert.equal(classify(p,[],{mode:"playlist",id:"1",type:"language"},notes).coverage,0);
});
test("classification updates invalidate cached views and cannot mix with demo data",async()=>{
    clearMemory();
    try{
        const n=replaceClassification(emptyNotes(),{identity:"spotify:track:a",dimension:"genre",label:"Rock",source:"Fixture"});
        await memoryApi("import?filename=Sample.csv",{method:"POST",body:new Blob(["Track URI,Track Name,Artist Name(s)\nspotify:track:a,A,Artist\n"])});
        const path="analysis?kind=classifications&mode=playlist&id=1&type=genre";
        assert.equal((await memoryApi(path)).coverage,0);
        await memoryApi("research-notes",{method:"POST",body:JSON.stringify(n)});
        assert.equal((await memoryApi(path)).coverage,1);
        const backup=await memoryApi("backup");clearMemory();await memoryApi("restore",{method:"POST",body:backup});
        assert.equal((await memoryApi(path)).coverage,1);
        clearMemory();await memoryApi("research-notes",{method:"POST",body:JSON.stringify(n)});
        await assert.rejects(()=>memoryApi("demo",{method:"POST"}));
    }finally{clearMemory();}
});


import {listeningLifecycle,lifecycleReducer} from "../app/static/lifecycle.js";
test("lifecycle follows observed timestamps and excludes censored horizons",()=>{
    const e=(id,day,ms=1000)=>({uri:"spotify:track:"+id,title:id,artist:id,ts:day+"T00:00:00.000Z",ms});
    const rows=[e("A","2024-01-01"),e("A","2024-01-01"),e("A","2024-01-08"),e("B","2024-01-02"),e("B","2024-02-10"),e("C","2024-12-30"),e("D","2025-01-01"),e("Z","2026-01-01",0)];
    const x=listeningLifecycle(rows.reverse(),{mode:"tracks"});
    assert.equal(x.identities,4);assert.equal(x.events,7);assert.equal(x.observed_return,2);assert.equal(x.no_observed_return,2);
    assert.equal(x.horizons[0].eligible,2);assert.equal(x.horizons[0].returned,1);assert.equal(x.horizons[0].rate,.5);assert.equal(x.horizons[0].censored,2);
    assert.equal(x.horizons[2].returned,2);assert.equal(x.last,"2025-01-01");
    assert.equal(x.rows[0].new_identities,3);assert.equal(x.rows[1].new_identities,1);
    const c=listeningLifecycle(rows,{type:"cohorts"});assert.equal(c.rows[0].identities,3);
    assert.equal(listeningLifecycle([]).horizons[0].rate,null);
});


test("DEV chronological reference order is invalidated after new history and switches safely to journal",async()=>{
    clearMemory();
    try{
        const entry=(id,ts,ms=1000)=>({ts,ms_played:ms,master_metadata_track_name:id,master_metadata_album_artist_name:id,spotify_track_uri:"spotify:track:"+id});
        const put=rows=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(rows)])});
        await put([entry("A","2025-01-01T00:00:00Z"),entry("A","2024-01-01T00:00:00Z"),entry("B","2024-01-02T00:00:00Z",0)]);
        assert.equal((await memoryApi("analysis?kind=lifecycle")).observed_return,1);
        assert.equal((await memoryApi("analysis?kind=journal")).rows[0].title,"A");
        assert.equal((await memoryApi("analysis?kind=insights")).plays,2);
        await put([entry("C","2023-01-01T00:00:00Z")]);
        const l=await memoryApi("analysis?kind=lifecycle");assert.equal(l.events,3);assert.equal(l.first,"2023-01-01");
    }finally{clearMemory();}
});


import {makeCompressedBackup} from "../app/static/backup.js";
import {readBackupObject} from "../app/static/backup-reader.js";
test("gzip backup roundtrip, magic detection, decompression bounds and atomic failure",async()=>{
    clearMemory();
    try{
        await memoryApi("import?filename=sample.csv",{method:"POST",body:new Blob(["Track URI,Track Name,Artist Name(s)\nspotify:track:a,音楽,Artist\n"])});
        const plain=await memoryApi("backup"),gzip=await memoryApi("backup?format=gzip");
        assert.equal(gzip.type,"application/gzip");assert.deepEqual(await validateBackup(gzip),await validateBackup(plain));
        const renamed=new Blob([gzip],{type:"application/octet-stream"});
        await memoryApi("restore",{method:"POST",body:renamed});
        assert.equal((await memoryApi("playlists")).length,1);
        await assert.rejects(()=>memoryApi("restore",{method:"POST",body:gzip.slice(0,gzip.size-5)}));
        assert.equal((await memoryApi("playlists")).length,1);
        const expanded=new Blob(['{"events":['+' '.repeat(10000)+']}']).stream().pipeThrough(new CompressionStream("gzip")).pipeThrough(new DecompressionStream("gzip"));
        await assert.rejects(()=>readBackupObject(expanded,new Set(["events"]),()=>{},()=>{},()=>{},100),/byte limit/);
        const bad=await makeCompressedBackup({playlists:[],events:[],wrapped:[],albums:[],snapshots:[{playlist_id:99,versions:[]}]});
        await assert.rejects(()=>memoryApi("restore",{method:"POST",body:bad}));
        assert.equal((await memoryApi("playlists")).length,1);
    }finally{clearMemory();}
});


test("large classification catalog supports all three dimensions for a 10k-track library",()=>{
    const classifications=Array.from({length:30000},(_,i)=>({identity:"spotify:track:"+Math.floor(i/3),dimension:["genre","subgenre","language"][i%3],label:"Fixture "+i%5,source:"Synthetic source"}));
    const notes=validateNotes({...emptyNotes(),classifications});
    assert.equal(notes.classifications.length,30000);
    const p=[{id:1,tracks:Array.from({length:10000},(_,i)=>({uri:"spotify:track:"+i,title:"Track "+i}))}];
    assert.equal(classify(p,[],{mode:"playlist",id:"1",type:"genre"},notes).coverage,1);
    assert.throws(()=>validateNotes({...notes,classifications:new Array(60001).fill(classifications[0])}));
    assert.throws(()=>validateNotes({...notes,eras:new Array(2001).fill({tz:"UTC",start:"2024-01",end:"2024-01",label:"X"})}));
});


import {researchPage,researchBlock,projectResearchPage} from "../app/static/research-paging.js";
test("bounded research cache blocks preserve exact pages and arbitrary offsets",()=>{
    const rows=Array.from({length:253},(_,i)=>({id:i}));
    for(const offset of [-1,0,50,100,150,175,199,200,250,300]){
        const plan=researchBlock("archaeology",offset),block=researchPage(rows,{offset:plan.start,_page_size:plan.size});
        assert.deepEqual(projectResearchPage(block,plan),researchPage(rows,{offset}));
    }
    for(const kind of ["track-candidates","genealogy"]){
        for(const offset of [-1,0,50,150,175,200,300]){
            const plan=researchBlock(kind,offset);
            assert.ok(plan);
            assert.deepEqual(projectResearchPage(researchPage(rows,{offset:plan.start,_page_size:plan.size}),plan),researchPage(rows,{offset}));
        }
    }
    assert.equal(researchBlock("not-audited",0),null);
});
test("DEV cached research pages preserve results and invalidate after import",async()=>{
    clearMemory();
    try{
        const rows=Array.from({length:240},(_,i)=>({ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"Track "+i,master_metadata_album_artist_name:"Artist",spotify_track_uri:"spotify:track:"+i}));
        const put=records=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(records)])});
        await put(rows);
        const first=await memoryApi("analysis?kind=collection-listening&mode=outside&offset=0");
        const second=await memoryApi("analysis?kind=collection-listening&mode=outside&offset=50");
        const crossing=await memoryApi("analysis?kind=collection-listening&mode=outside&offset=175");
        assert.equal(first.total,240);assert.equal(first.rows.length,50);assert.equal(second.offset,50);assert.equal(crossing.offset,175);
        assert.equal(new Set([...first.rows,...second.rows].map(r=>r.id)).size,100);
        assert.equal((await memoryApi("analysis?kind=collection-listening&mode=outside&offset=0&_page_size=200")).rows.length,50);
        await put([{...rows[0],spotify_track_uri:"spotify:track:new",master_metadata_track_name:"New"}]);
        assert.equal((await memoryApi("analysis?kind=collection-listening&mode=outside&offset=50")).total,241);
    }finally{clearMemory();}
});


import {boundedCache,coalescer} from "../app/static/bounded-cache.js";
test("DEV cache has a conservative byte budget and does not retain oversized results",()=>{
    const cache=boundedCache(6,90);
    const a=cache.getOrCompute("a",()=>({text:"日本"}));
    assert.strictEqual(cache.getOrCompute("a",()=>null),a);
    cache.getOrCompute("b",()=>({text:"abcdefghijk"}));
    assert.notStrictEqual(cache.getOrCompute("a",()=>({text:"日本"})),a);
    const large=cache.getOrCompute("large",()=>({text:"x".repeat(100)}));
    assert.notStrictEqual(cache.getOrCompute("large",()=>({text:"x".repeat(100)})),large);
    cache.clear();
    assert.equal(cache.getOrCompute("a",()=>42),42);
});
test("concurrent identical read requests coalesce without retaining stale results or errors",async()=>{
    const read=coalescer();let calls=0,resolve;
    const compute=()=>{calls++;return new Promise(r=>resolve=r);};
    const first=read("stats",compute),second=read("stats",compute);
    assert.strictEqual(first,second);
    await Promise.resolve();assert.equal(calls,1);resolve(123);assert.equal(await first,123);
    assert.equal(await read("stats",()=>456),456);
    const bad=read("bad",()=>{throw Error("failure");});
    await assert.rejects(bad,/failure/);
    assert.equal(await read("bad",()=>789),789);
});


import {mergeClassificationCsv} from "../app/static/research-notes.js";
test("bulk classifications preserve unrelated notes, reject duplicate keys and handle quoted identities",()=>{
    const n=replaceEra(emptyNotes(),{tz:"UTC",start:"2024-01",end:"2024-02",label:"Era"});
    const initial=mergeClassificationCsv(n,'identity,dimension,label,source\nspotify:track:a,genre,Rock,Fixture\n"[""A"",""B""]",language,Japanese,Owner\n').notes;
    const result=mergeClassificationCsv(initial,"source,label,dimension,identity\nFixture,Metal,genre,spotify:track:a\nFixture,Rock,genre,spotify:track:b");
    assert.equal(result.added,1);assert.equal(result.updated,1);assert.equal(result.total,3);
    assert.deepEqual(result.notes.eras,n.eras);assert.equal(result.notes.classifications[1].identity,'["A","B"]');
    assert.equal(mergeClassificationCsv(result.notes,"identity,dimension,label,source\nspotify:track:a,genre,Metal,Fixture").unchanged,1);
    for(const bad of [
        "identity,dimension,label,source\nx,genre,Rock,Fixture\nx,genre,Metal,Fixture",
        "identity,dimension,label,source\nx,genre,Rock",
        "identity,dimension,label,source\nx,genre,Rock,Fixture,extra",
        "identity,dimension,label,source\nx,genre,Rock,",
        'identity,dimension,label,source\nx,genre,R"ock,Fixture',
        "identity,dimension,label,label\nx,genre,Rock,Fixture",
        "identity,dimension,label,source\nx,mood,Happy,Fixture"
    ])assert.throws(()=>mergeClassificationCsv(initial,bad),/Invalid classification CSV/);
});
test("bulk classification worker import is atomic and invalidates analysis cache",async()=>{
    clearMemory();
    try{
        await memoryApi("import?filename=Sample.csv",{method:"POST",body:new Blob(["Track URI,Track Name\nspotify:track:a,A\n"])});
        const path="analysis?kind=classifications&mode=playlist&id=1&type=genre";
        assert.equal((await memoryApi(path)).coverage,0);
        const apply=raw=>memoryApi("research-notes/classifications-csv",{method:"POST",body:new Blob([raw])});
        assert.equal((await apply("identity,dimension,label,source\nspotify:track:a,genre,Rock,Fixture")).added,1);
        assert.equal((await memoryApi(path)).coverage,1);
        const notes=await memoryApi("research-notes");
        await assert.rejects(()=>apply("identity,dimension,label,source\nspotify:track:a,genre,Pop,Fixture\nbad,invalid,x,y"));
        assert.deepEqual(await memoryApi("research-notes"),notes);
        clearMemory();await memoryApi("demo",{method:"POST"});
        await assert.rejects(()=>apply("identity,dimension,label,source\nx,genre,Rock,Fixture"),/demo session/);
    }finally{clearMemory();}
});


import {listeningConcentration,concentrationReducer} from "../app/static/concentration.js";
test("concentration measures observed identity weights and preserves unknown artist denominator",()=>{
    const e=(id,ms,artist=id,ts="2024-12-31T23:30:00.000Z")=>({uri:"spotify:track:"+id,title:id,artist,ms,ts});
    const rows=[e("A",8000),e("B",1000),e("C",1000),e("D",1000,null),e("Z",0),{...e("P",99999),uri:"spotify:episode:P"}];
    const c=listeningConcentration(rows,{mode:"artists",tz:"Asia/Tokyo"});
    assert.equal(c.events,4);assert.equal(c.identities,3);assert.equal(c.coverage,10/11);assert.equal(c.top[0].share,.8);
    assert.ok(Math.abs(c.gini-7/15)<1e-12);assert.ok(Math.abs(c.effective_identities-1/.66)<1e-12);
    assert.equal(c.half_identities,1);assert.equal(c.eighty_identities,1);assert.equal(c.rows[0].year,"2025");
    const p=listeningConcentration(rows,{mode:"artists",metric:"plays"});
    assert.equal(p.coverage,.75);assert.equal(p.effective_identities,3);assert.ok(p.gini<1e-12);
    assert.equal(p.half_identities,2);assert.equal(p.eighty_identities,3);
    assert.equal(listeningConcentration([]).gini,null);
    assert.equal(listeningConcentration(rows,{mode:"tracks"}).coverage,1);
    assert.deepEqual(listeningConcentration(rows,{mode:"tracks"}),listeningConcentration([...rows].reverse(),{mode:"tracks"}));
});


import {playlistDiversity} from "../app/static/playlist-diversity.js";
test("playlist diversity counts repeated entries, excludes unknown credits and validates release dates",()=>{
    const a={uri:"spotify:track:a",title:"A",artist:"Artist A",release_date:"1999"};
    const b={uri:"spotify:local:b",title:"B",artist:"Artist B",release_date:"2024-02-30"};
    const c={title:"C",release_date:"2020-02-29"};
    const playlists=[{id:1,name:"Mixed",tracks:[a,a,b,c,{uri:"spotify:episode:x",title:"Episode"}]},{id:2,name:"Empty",tracks:[]}];
    const x=playlistDiversity(playlists),r=x.rows[0];
    assert.equal(r.entries,4);assert.equal(r.unique,3);assert.equal(r.duplicates,1);assert.equal(r.local,1);assert.equal(r.metadata_only,1);
    assert.equal(r.artist_coverage,.75);assert.equal(r.artist_credits,2);assert.ok(Math.abs(r.effective_artists-1/(5/9))<1e-12);
    assert.equal(r.top_artist.name,"Artist A");assert.equal(r.release_coverage,.75);assert.equal(r.decades,2);
    assert.equal(x.rows[1].evenness,null);assert.equal(playlistDiversity(playlists,{q:"MIXED"}).collections,1);
    assert.equal(playlistDiversity(playlists,{mode:"evenness"}).rows[0].id,1);
});


test("Tokyo fast clock agrees with Intl across historical, modern and fallback dates",()=>{
    for(const withHour of [false,true]){
        const clock=localClock("Asia/Tokyo",withHour);
        const intl=new Intl.DateTimeFormat("sv-SE-u-ca-gregory-nu-latn",{timeZone:"Asia/Tokyo",year:"numeric",month:"2-digit",day:"2-digit",...(withHour?{hour:"2-digit",hourCycle:"h23"}:{})});
        const times=["1950-06-01T14:00:00.000Z","1969-12-31T23:59:59.999Z","1970-01-01T00:00:00.000Z","2026-12-31T23:59:59.999Z","2027-01-01T00:00:00.000Z","2036-06-01T15:00:00.000Z"];
        for(let y=1970;y<=2026;y++)for(let m=0;m<12;m++)for(const h of [0,14,15,23])times.push(new Date(Date.UTC(y,m,1,h,59,59,999)).toISOString());
        for(const ts of times)assert.equal(clock(ts),intl.format(new Date(ts)));
    }
});
test("bounded top rankings match full reference sort for both metrics and ties",()=>{
    const rows=[];
    for(let i=0;i<357;i++)for(let n=0;n<1+i%7;n++)rows.push({ts:"2024-01-01T00:00:00.000Z",uri:"spotify:track:"+i,title:"Song "+i%19,artist:"Artist "+i,album:"Album "+i,ms:1+i%13,skipped:null});
    const cmp=(a,b)=>a<b?-1:a>b?1:0;
    for(const metric of ["ms","plays"]){
        const expected=[...new Map(rows.map(r=>[r.uri,r])).values()].map(r=>({key:r.uri,name:r.title,artist:r.artist,ms:0,plays:0}));
        const by=new Map(expected.map(r=>[r.key,r]));
        for(const r of rows){const x=by.get(r.uri);x.ms+=r.ms;x.plays++;}
        expected.sort((a,b)=>b[metric]-a[metric]||cmp(a.name,b.name)||cmp(a.key,b.key));
        assert.deepEqual(stats(rows,[],[],[],{metric}).tracks,expected.slice(0,100));
        assert.deepEqual(stats([...rows].reverse(),[],[],[],{metric}).tracks,expected.slice(0,100));
    }
});
test("DEV reuses metric-independent aggregates, normalizes filter order and invalidates on import",async()=>{
    clearMemory();
    try{
        const rows=[{ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"A",spotify_track_uri:"spotify:track:a"},{ts:"2024-01-01T00:01:00Z",ms_played:1000,master_metadata_track_name:"A",spotify_track_uri:"spotify:track:a"},{ts:"2024-01-01T00:02:00Z",ms_played:9000,master_metadata_track_name:"B",spotify_track_uri:"spotify:track:b"}];
        const put=r=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(r)])});
        await put(rows);
        const a=await memoryApi("stats?tz=Asia%2FTokyo&metric=ms"),b=await memoryApi("stats?metric=plays&tz=Asia%2FTokyo");
        assert.equal(a.tracks[0].name,"B");assert.equal(b.tracks[0].name,"A");
        assert.strictEqual(a.days,b.days);
        assert.strictEqual(await memoryApi("stats?metric=ms&tz=Asia%2FTokyo&year=all"),a);
        await assert.rejects(()=>memoryApi("stats?metric=invalid"),/Invalid metric/);
        await put([{...rows[2],ts:"2024-01-01T00:03:00Z"}]);
        const next=await memoryApi("stats?tz=Asia%2FTokyo&metric=plays");
        assert.equal(next.events,4);assert.notStrictEqual(next.days,b.days);
    }finally{clearMemory();}
});


import {prefetchQueue,incrementalTask} from "../app/static/prefetch.js";
import {createWarmTask} from "../app/static/memory-api.js";
test("speculative cache insertions never evict demanded results",()=>{
    const c=boundedCache(2,90),a=c.getOrCompute("a",()=>({x:1}));
    assert.equal(c.storeIfRoom("big",{x:"x".repeat(100)}),false);
    assert.equal(c.storeIfRoom("b",{x:2}),true);
    assert.equal(c.storeIfRoom("c",{x:3}),false);
    assert.strictEqual(c.getOrCompute("a",()=>null),a);
    assert.equal(c.hasRoom(),false);
});
test("cooperative prefetch cancels and closes before foreground, ignores old callbacks",()=>{
    let callbacks=[],closed=0,steps=0,created=[];
    const queue=prefetchQueue(path=>{created.push(path);return {step(){steps++;return false;},close(){closed++;}};},{defer:fn=>{callbacks.push(fn);return callbacks.length;},cancel:()=>{}});
    queue.start(["a","a","b"]);callbacks.shift()();
    assert.equal(steps,1);
    queue.stop();assert.equal(closed,1);
    callbacks.shift()();assert.equal(steps,1);
    queue.start(["c"]);callbacks.shift()();assert.deepEqual(created,["a","c"]);
    queue.stop();assert.equal(closed,2);
});
test("incremental reducer checks chronological order and never publishes partial results",()=>{
    function* reducer(){let n=0;for(let e=yield;e!==null;e=yield)n++;return n;}
    let result=null;
    const task=incrementalTask(reducer(),[{ts:"2024-01-01"},{ts:"2024-01-02"},{ts:"2024-01-03"}],n=>result=n,{batch:2,now:()=>0});
    assert.equal(task.step(),false);assert.equal(result,null);
    assert.equal(task.step(),true);assert.equal(result,3);task.close();
    result=null;
    const invalid=incrementalTask(reducer(),[{ts:"2024-01-02"},{ts:"2024-01-01"}],n=>result=n,{ordered:true});
    assert.equal(invalid.step(),true);invalid.close();assert.equal(result,null);
});
test("DEV warmed analysis shares exact foreground cache and import invalidates it",async()=>{
    clearMemory();
    try{
        const rows=Array.from({length:5000},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:1000,master_metadata_track_name:"A",spotify_track_uri:"spotify:track:a"}));
        const put=r=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(r)])});
        await put(rows);
        const path="analysis?kind=quality&offset=0&tz=UTC";
        const task=createWarmTask(path);assert.ok(task);assert.equal(task.step(),false);
        while(!task.step()){}task.close();
        assert.equal(createWarmTask(path),null);
        const a=await memoryApi("analysis?tz=UTC&offset=0&kind=quality");assert.equal(a.history.events,5000);
        await put([{...rows[0],ts:"2025-01-01T00:00:00Z"}]);
        const next=await memoryApi(path);assert.equal(next.history.events,5001);assert.notStrictEqual(a,next);
        const cancelled=createWarmTask("analysis?kind=concentration&offset=0&mode=tracks&metric=ms&tz=UTC");
        assert.ok(cancelled);cancelled.step();cancelled.close();
        assert.ok(createWarmTask("analysis?kind=concentration&offset=0&mode=tracks&metric=ms&tz=UTC"));
        assert.equal(createWarmTask("backup"),null);
    }finally{clearMemory();}
});


import {timestamp} from "../app/static/local-core.js";
test("fast UTC timestamp normalization matches previous Date-based contract",()=>{
    function reference(v){
        if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}/.test(v))return null;
        const day=v.slice(0,10),check=new Date(day+"T00:00:00Z");
        if(day.startsWith("0000")||!Number.isFinite(check.getTime())||check.toISOString().slice(0,10)!==day)return null;
        const candidate=/(?:Z|[+-]\d{2}:\d{2})$/i.test(v)?v:v+(v.length===10?"T00:00:00Z":"Z"),date=new Date(candidate);
        if(!Number.isFinite(date.getTime()))return null;
        const result=date.toISOString();return /^\d{4}-/.test(result)&&!result.startsWith("0000")?result:null;
    }
    const rows=[null,4,"0000-01-01T00:00:00.000Z","0001-01-01T00:00:00.000Z","9999-12-31T24:00:00.000Z","2024-01-01T24:00:00Z","2024-01-01T24:00:00.001Z","2024-01-01T23:59:60Z","2024-01-01T01:02:03.123456Z","2024-01-01T01:02:03+09:00","2024-01-01","2024-01-01T01:02:03","2024-01-01t01:02:03z"];
    for(const y of [1,4,99,100,400,1900,1970,2000,2023,2024,2100,9999])for(let m=0;m<=13;m++)for(const d of [0,1,28,29,30,31,32]){
        const day=String(y).padStart(4,"0")+"-"+String(m).padStart(2,"0")+"-"+String(d).padStart(2,"0");
        for(const suffix of ["T00:00:00Z","T23:59:59.999Z","T24:00:00.000Z","T12:60:00Z","T99:00:00Z"])rows.push(day+suffix);
    }
    for(const v of rows)assert.equal(timestamp(v),reference(v),String(v));
});
test("foreground cache pressure removes unused speculative results first",()=>{
    const c=boundedCache(3,1024),a=c.getOrCompute("a",()=>({id:"a"}));
    c.getOrCompute("b",()=>({id:"b"}));
    c.storeIfRoom("warm",{id:"warm"});
    c.getOrCompute("c",()=>({id:"c"}));
    assert.equal(c.has("warm"),false);assert.strictEqual(c.getOrCompute("a",()=>null),a);
    const d=boundedCache(2,1024);
    d.getOrCompute("a",()=>1);d.storeIfRoom("warm",2);assert.equal(d.getOrCompute("warm",()=>3),2);
    d.getOrCompute("b",()=>4);assert.equal(d.has("warm"),true);assert.equal(d.has("a"),false);
});


import {CompactEventStore,packDigest,unpackDigest,compareEventIds} from "../app/static/event-store.js";
test("compact digests retain all bits, exact ordering and portable JSON",()=>{
    const ids=Array.from({length:256},(_,i)=>i.toString(16).padStart(2,"0").repeat(32));
    const store=new CompactEventStore();
    const row={ts:"2024-01-01T00:00:00.000Z",uri:"spotify:track:a",title:"A",artist:null,album:null,ms:1000,skipped:false,shuffle:null,country:null,platform:null};
    for(const id of ids){
        assert.equal(packDigest(id).length,32);assert.equal(unpackDigest(packDigest(id)),id);
        store.set(id,{...row,id});assert.ok(store.has(id));
    }
    assert.equal(store.size,256);
    const sorted=[...store.values()].reverse().sort(compareEventIds);
    assert.deepEqual(sorted.map(r=>r.id),ids);
    assert.deepEqual(JSON.parse(JSON.stringify(sorted[0])),{...row,id:ids[0]});
    store.get(ids[0]).platform="windows";
    assert.equal(JSON.parse(JSON.stringify(store.get(ids[0]))).platform,"windows");
    assert.throws(()=>packDigest("invalid"),/Invalid event identity/);
    store.clear();assert.equal(store.size,0);
});
test("compact DEV store preserves deduplication, journal ties and portable restore",async()=>{
    clearMemory();
    try{
        const rows=Array.from({length:80},(_,i)=>({ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"Track "+i,spotify_track_uri:"spotify:track:"+i}));
        const raw=JSON.stringify(rows),expected=await fingerprint(parseHistory(raw).events);
        const put=()=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([raw])});
        assert.equal((await put()).plays,80);assert.equal((await put()).duplicates,80);
        const journal=await memoryApi("analysis?kind=journal");
        assert.deepEqual(journal.rows.map(r=>r.title),expected.slice().sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0).slice(0,50).map(r=>r.title));
        const plain=await memoryApi("backup"),s=await validateBackup(plain);
        assert.deepEqual(s.events.map(r=>r.id),expected.map(r=>r.id));
        assert.ok(!JSON.stringify(s).includes('"digest"'));
        const gzip=await memoryApi("backup?format=gzip");
        clearMemory();await memoryApi("restore",{method:"POST",body:gzip});
        assert.equal((await put()).duplicates,80);
        assert.deepEqual(await memoryApi("analysis?kind=journal"),journal);
        assert.equal((await memoryApi("stats")).events,80);
    }finally{clearMemory();}
});


test("compact import staging preserves the same full digest and enrichment",async()=>{
    const store=new CompactEventStore(),raw=JSON.stringify([{ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"A",spotify_track_uri:"spotify:track:a",platform:"windows"}]);
    const old=(await fingerprint(parseHistory(raw).events))[0];
    const staged=await collectHistory(raw,store);
    assert.equal(staged.staged.size,1);
    const [digest,row]=staged.staged.entries().next().value;
    assert.equal(unpackDigest(digest),old.id);
    store.setPacked(digest,row);
    assert.equal(store.get(old.id).id,old.id);
    store.get(old.id).platform=null;
    const dup=await collectHistory(raw,store);
    assert.equal(dup.duplicates,1);assert.equal(dup.staged.size,0);
    assert.equal(dup.enriched.get(digest),"windows");
    assert.throws(()=>store.setPacked("x".repeat(31),row),/Invalid packed/);
});


import {chronological,chronologicalView} from "../app/static/research.js";
test("ordered event store tracks monotonic insertions and resets safely",()=>{
    const s=new CompactEventStore(),a="01".repeat(32),b="02".repeat(32),c="03".repeat(32);
    s.set(a,{ts:"2024-01-01"});s.set(b,{ts:"2024-01-01"});s.set(c,{ts:"2024-02-01"});
    assert.equal(s.chronological,true);
    const view=chronologicalView(s.values());assert.strictEqual(chronological(view),view);
    assert.deepEqual([...view].map(e=>e.id),[a,b,c]);
    s.set(a,{ts:"2025-01-01"});assert.equal(s.chronological,false);
    s.clear();assert.equal(s.chronological,true);
    s.set(a,{ts:"2025-01-01"});s.set(b,{ts:"2024-01-01"});
    assert.equal(s.chronological,false);
    assert.deepEqual(chronological(s.values()).map(e=>e.id),[b,a]);
});
test("unfiltered journal returns page directly with exact total and filtered fallback",()=>{
    const events=Array.from({length:125},(_,i)=>({id:i.toString(16).padStart(64,"0"),ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),title:i%2?"A":"B",artist:"X",ms:1000}));
    const sorted=events.slice().reverse();
    const page=listeningJournal(sorted,{offset:50},true);
    assert.equal(page.total,125);assert.equal(page.rows.length,50);assert.equal(page.rows[0].ts,sorted[50].ts);
    assert.deepEqual(listeningJournal(events,{offset:50}),page);
    const filtered=listeningJournal(sorted,{q:"A",offset:50},true);
    assert.equal(filtered.total,62);assert.equal(filtered.rows.length,12);
    assert.equal(listeningJournal(sorted,{year:"2025"},true).total,0);
    assert.throws(()=>listeningJournal(sorted,{tz:"invalid"},true));
});
test("DEV chronological fast path and unordered reimport have identical results",async()=>{
    clearMemory();
    try{
        const rows=Array.from({length:90},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*7200000).toISOString(),ms_played:1000+i,master_metadata_track_name:"Track "+i%3,master_metadata_album_artist_name:"Artist "+i%2,spotify_track_uri:"spotify:track:"+i%3}));
        const put=r=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(r)])});
        const paths=["analysis?kind=history","analysis?kind=insights","analysis?kind=archaeology","analysis?kind=lifecycle","analysis?kind=musical-chaos&mode=listening"];
        await put(rows);
        const first=await Promise.all(paths.map(p=>memoryApi(p)));
        clearMemory();await put([...rows].reverse());
        const second=await Promise.all(paths.map(p=>memoryApi(p)));
        assert.deepEqual(second,first);
        const saved=await memoryApi("backup?format=gzip");clearMemory();
        await memoryApi("restore",{method:"POST",body:saved});
        assert.deepEqual(await Promise.all(paths.map(p=>memoryApi(p))),first);
    }finally{clearMemory();}
});


test("worker coalesces only identical concurrent reads within the same mutation epoch",async()=>{
    const previous=globalThis.Worker,instances=[];
    class FakeWorker{
        constructor(){this.messages=[];instances.push(this);}
        postMessage(m){this.messages.push(m);}
        terminate(){}
        result(m,value){this.onmessage({data:{id:m.id,result:value}});}
    }
    globalThis.Worker=FakeWorker;
    const c=await import("../app/static/worker-client.js");
    try{
        const a=c.localApi("stats?year=2024&tz=UTC"),b=c.localApi("stats?tz=UTC&year=2024");
        assert.strictEqual(a,b);const w=instances[0];assert.equal(w.messages.length,1);
        const write=c.localApi("import?filename=x.json",{method:"POST",body:new Blob(["[]"])});
        const next=c.localApi("stats?year=2024&tz=UTC");
        assert.notStrictEqual(a,next);assert.equal(w.messages.length,3);
        w.result(w.messages[0],{events:0});await a;
        assert.strictEqual(c.localApi("stats?year=2024&tz=UTC"),next);
        w.result(w.messages[1],{ok:true});await write;
        w.result(w.messages[2],{events:1});assert.equal((await next).events,1);
        const clear=c.clearLocalData(),fresh=c.localApi("stats?year=2024&tz=UTC");
        assert.notStrictEqual(fresh,next);
        w.result(w.messages[3],{});await clear;w.result(w.messages[4],{events:0});await fresh;
        const x=c.localApi("backup"),y=c.localApi("backup");assert.notStrictEqual(x,y);
        w.result(w.messages[5],null);w.result(w.messages[6],null);await Promise.all([x,y]);
        const error=c.localApi("analysis?kind=quality");
        w.onmessage({data:{id:w.messages[7].id,error:"fixture"}});
        await assert.rejects(error,/fixture/);
        const retry=c.localApi("analysis?kind=quality");assert.notStrictEqual(error,retry);
        w.result(w.messages[8],{});await retry;
        const pending=c.localApi("stats");c.discardSession();await assert.rejects(pending,/Session ended/);
        const after=c.localApi("stats");assert.notStrictEqual(after,pending);
        instances[1].result(instances[1].messages[0],{});await after;
    }finally{c.discardSession();globalThis.Worker=previous;}
});


test("native and bounded history paths preserve packed identity, counts and progress",async()=>{
    const source={ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"A",spotify_track_uri:"spotify:track:a",platform:"windows",private_field:"never retained"};
    const rows=[...Array.from({length:1030},(_,i)=>({...source,ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString()})),source,{ts:source.ts,ms_played:0,episode_name:"Podcast"}];
    const raw=JSON.stringify(rows),store=new CompactEventStore(),nativeProgress=[],boundedProgress=[];
    const existing=await collectHistory(JSON.stringify([source]),store);
    for(const [id,e] of existing.staged)store.setPacked(id,e);
    const a=await collectHistory(raw,store,p=>nativeProgress.push(p));
    const b=await collectHistory(raw,store,p=>boundedProgress.push(p),undefined,0);
    assert.deepEqual(a,b);assert.deepEqual(nativeProgress,boundedProgress);
    assert.equal(a.staged.size,1029);assert.equal(a.duplicates,2);assert.equal(a.excluded,1);
    assert.equal(store.size,1);
    assert.equal(JSON.stringify([...a.staged.values()]).includes("never retained"),false);
    // Default routing must use the scanner beyond the cap, with identical semantics.
    const padded=" ".repeat(8*1024*1024)+raw;
    assert.deepEqual(await collectHistory(padded,store),a);
});


test("exact history reimport preserves counts and session boundaries across ZIP and JSON",async()=>{
    clearMemory();
    try{
        const row={ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"A",platform:"windows",ip_addr:"private"};
        const raw=JSON.stringify([row,row,{ts:row.ts,ms_played:1000,episode_name:"Podcast"}]);
        const empty=await memoryApi("backup");
        const put=(filename,body,report)=>memoryApi("import?filename="+filename,{method:"POST",body:new Blob([body])},report);
        assert.equal((await put("first.json",raw)).plays,1);
        const first=await memoryApi("stats"),messages=[];
        const zip=makeZip(raw,8,"renamed.json");
        const repeated=await put("test.zip",zip,p=>messages.push(p));
        assert.deepEqual(repeated,{playlists:0,entries:0,saved_albums:0,plays:0,excluded:1,duplicates:2,warnings:[]});
        assert.deepEqual(messages.map(x=>[x.stage,x.done,x.total]),[["entry",undefined,undefined],["history",0,3],["history",3,3]]);
        assert.strictEqual(await memoryApi("stats"),first);
        const different=JSON.stringify([{...row,master_metadata_track_name:"B"}]);
        assert.equal((await put("first.json",different)).plays,1);
        assert.equal((await put("first.json",raw+" ")).duplicates,2);
        // Same CRC is never trusted instead of extraction and the full digest.
        const bad=Buffer.from(makeZip(raw,0,"same.json"));
        bad[30+"same.json".length]^=1;
        await assert.rejects(()=>put("bad.zip",bad),/checksum/);
        const malformed=raw.slice(0,-1)+",]";
        for(let i=0;i<2;i++)await assert.rejects(()=>put("first.json",malformed));
        await assert.rejects(()=>put("bad.json",Uint8Array.of(0xff)));
        assert.equal((await memoryApi("stats")).events,2);
        await memoryApi("restore",{method:"POST",body:empty});
        assert.equal((await put("first.json",raw)).plays,1);
        clearMemory();
        assert.equal((await put("test.zip",zip)).plays,1);
        assert.equal((await put("first.json",raw)).duplicates,2);
    }finally{clearMemory();}
});
test("history member summary cache is bounded and eviction retains exact results",async()=>{
    clearMemory();
    try{
        const row={ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"A"};
        const put=i=>memoryApi("import?filename=one.json",{method:"POST",body:new Blob([JSON.stringify([{...row,private_field:i}])])});
        await put(0);
        const first=await memoryApi("stats");
        await put(0);assert.strictEqual(await memoryApi("stats"),first);
        for(let i=1;i<=256;i++)assert.equal((await put(i)).duplicates,1);
        const before=await memoryApi("stats"),progress=[];
        const raw=JSON.stringify([{...row,private_field:0}]);
        assert.equal((await memoryApi("import?filename=one.json",{method:"POST",body:new Blob([raw])},p=>progress.push(p))).duplicates,1);
        // Result caching is independent of the bounded raw-member index.
        assert.strictEqual(await memoryApi("stats"),before);
        assert.equal((await memoryApi("stats")).events,1);
        assert.equal((await memoryApi("stats")).events,1);
    }finally{clearMemory();}
});
test("CRC32 indexed loop matches the standard check vector",()=>{
    assert.equal(crc32(new TextEncoder().encode("123456789")),0xcbf43926);
    assert.equal(crc32(new Uint8Array()),0);
});


test("owned import row hashing preserves exact public fingerprints and caller inputs",async()=>{
    const raw=JSON.stringify(Array.from({length:1100},(_,i)=>i%17===0?{ts:"2024-01-01",ms_played:1000,episode_name:"Excluded"}:{ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:i,master_metadata_track_name:"日本語 🎵 "+(i%41),master_metadata_album_artist_name:"Artist",platform:"windows",reason_start:"clickrow",skipped:i%3===0,conn_country:"JP"}));
    const input=parseHistory(raw).events,before=JSON.stringify(input),expected=await fingerprint(input);
    assert.equal(JSON.stringify(input),before);
    for(const store of [new Map(),new CompactEventStore()]){
        const owned=await collectHistory(raw,store),reference=await collectHistory(raw,store,undefined,undefined,undefined,false);
        assert.deepEqual(owned,reference);
        assert.deepEqual([...owned.staged.values()].map(e=>({...e,id:typeof store.getPacked==="function"?unpackDigest(e.id):e.id})),expected);
        assert.ok([...owned.staged.values()].every(e=>!Object.hasOwn(e,"identity")));
    }
});


test("reused UTF-8 digest buffer preserves SHA-256 for concurrent mixed-length identities",async()=>{
    const names=["A","日本語 🎵","é","\\\"","\ud800","\udfff","x".repeat(4090),"界".repeat(1400),"🎵".repeat(3000),"short"];
    const rows=Array.from({length:1050},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:i,master_metadata_track_name:names[i%names.length],reason_start:"clickrow",platform:"windows"}));
    const raw=JSON.stringify(rows),parsed=parseHistory(raw).events;
    const expected=parsed.map(e=>createHash("sha256").update(e.identity).digest("hex"));
    for(const store of [new Map(),new CompactEventStore()]){
        const reused=await collectHistory(raw,store),fresh=await collectHistory(raw,store,undefined,undefined,undefined,true,false);
        assert.deepEqual(reused,fresh);
        assert.deepEqual([...reused.staged.keys()].map(id=>typeof store.getPacked==="function"?unpackDigest(id):id),expected);
    }
});


import {statsForMetrics} from "../app/static/local-core.js";
test("last-day statistics reuse preserves both metrics for ordered and unordered archives",()=>{
    const rows=Array.from({length:3000},(_,i)=>({ts:new Date(Date.UTC(2024,2,30,20)+i*1800000).toISOString(),uri:i%5?"spotify:track:"+i%73:null,title:"Song "+i%19,artist:i%7?"Artist "+i%13:null,album:i%9?"Album "+i%11:null,ms:i%11?1000+i:0,skipped:i%3===0?null:i%2===0,country:i%2?"JP":null}));
    for(const input of [rows,[...rows].reverse(),rows.filter((_,i)=>i%2===0).concat(rows.filter((_,i)=>i%2!==0))]){
        for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","Asia/Kathmandu"]){
            for(const scope of [{},{year:"2024",since:"2024-03-31",until:"2024-04-04"},{year:"2023"}]){
                const p={tz,...scope};
                assert.deepEqual(statsForMetrics(input,[],[],[],p),statsForMetrics(input,[],[],[],p,false));
            }
        }
    }
});
test("unfiltered playlist pagination preserves source order, growth and page bounds",()=>{
    const p={id:1,name:"Library",tracks:Array.from({length:250},(_,i)=>({title:i%2?"A":"B",artist:"Artist",added:i%3?"2024-01-01T00:00:00Z":null}))};
    const before=JSON.stringify(p);
    for(const offset of [0,49,249,250,1000])assert.deepEqual(playlistDetail(p,"",50,offset).tracks,p.tracks.slice(offset,offset+50));
    assert.equal(playlistDetail(p,"",50,0).total,250);
    assert.deepEqual(playlistDetail(p,"artist",50,0),playlistDetail(p,"",50,0));
    assert.equal(JSON.stringify(p),before);
});


import {extractEntryBytes} from "../app/static/local-zip.js";
test("bounded ZIP stream and incremental checksum preserve multi-chunk members",async()=>{
    // Deterministic high-entropy bytes force several compressed input chunks.
    let x=0x12345678;const raw=new Uint8Array(300000);
    for(let i=0;i<raw.length;i++){x^=x<<13;x^=x>>>17;x^=x<<5;raw[i]=x&255;}
    const bytes=deflateRawSync(raw),entry={method:8,length:raw.length,crc:crc32(raw),bytes};
    assert.ok(bytes.length>65536);
    assert.deepEqual(await extractEntryBytes(entry),raw);
    assert.deepEqual(await extractEntryBytes(entry,false),raw);
    for(const streaming of [true,false]){
        await assert.rejects(()=>extractEntryBytes({...entry,crc:entry.crc^1},streaming),/checksum/);
        await assert.rejects(()=>extractEntryBytes({...entry,length:raw.length-1},streaming),/length/);
        await assert.rejects(()=>extractEntryBytes({...entry,length:raw.length+1},streaming),/length/);
        await assert.rejects(()=>extractEntryBytes({...entry,bytes:bytes.subarray(0,bytes.length-5)},streaming));
    }
    assert.deepEqual(await extractEntryBytes({method:0,length:raw.length,crc:crc32(raw),bytes:raw}),raw);
    await assert.rejects(()=>extractEntryBytes({...entry,method:99}),/compression/);
});


import {parseCsv,parseAlbums} from "../app/static/local-core.js";
test("projected CSV rows preserve duplicate headers, aliases, quoting and missing columns",()=>{
    const cases=[
        '\ufeffTrack URI,Track Name,Track Name,Nom du titre,Artist Name(s),Added At\r\nspotify:track:a,ignored,"Line 1\nLine 2 ""quote""",fallback,A,2024-01-01\r\nspotify:track:b,ignored,,日本語,B,\r\n,,,\r\nspotify:track:c\r\n',
        'Nom du titre,URI du titre,Nom(s) de l\'artiste,Durée du titre (ms)\nSong,spotify:local:a,Artist,42\n',
        'Track Name,__proto__,constructor,Duration (ms)\nA,ignored,ignored,100\n',
        'Track Name\n\n""\nA\n',
        'Track Name,Duration (ms),Track Duration (ms)\nSong,42,99\nSong 2,12,\n'
    ];
    for(const raw of cases)assert.deepEqual(parsePlaylist("Collection",raw),parsePlaylist("Collection",raw,false));
    assert.equal(parsePlaylist("Collection",cases[0]).tracks[0].title,'Line 1\nLine 2 "quote"');
    assert.equal(parsePlaylist("Collection",cases[0]).tracks[1].title,"日本語");
    assert.equal(parsePlaylist("Collection",cases[0]).tracks[2].title,"Unknown track");
    const albums="Album URI,URI de l’album,Album Name,Added At\na,alt,First,2024-01-01\na,,Last,2025-01-01\n,b,Other,\n";
    assert.deepEqual(parseAlbums(albums),parseAlbums(albums,false));
    assert.equal(parseAlbums(albums)[0].name,"Last");
    for(const raw of ['Track Name\n"unterminated','Track Name\n"x"bad','Other\nA']){
        assert.throws(()=>parsePlaylist("x",raw));assert.throws(()=>parsePlaylist("x",raw,false));
    }
    assert.throws(()=>parseCsv("a,a\nx,y",{strict:true}),/Repeated/);
    assert.throws(()=>parseCsv("a,b\nx",{strict:true}),/width/);
    assert.throws(()=>parseCsv("a\nx\ny",{maxRows:1}),/Too many/);
    assert.deepEqual(parseCsv("a,b\nx\ny,z,extra"),{header:["a","b"],rows:[{a:"x",b:""},{a:"y",b:"z"}]});
});


test("bounded import batch sizes and stage profiling preserve exact identities and progress",async()=>{
    const raw=JSON.stringify(Array.from({length:2100},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:i,master_metadata_track_name:i%11===0?null:"Song "+i%19,platform:"windows",extra:{nested:[i,"[},]"]}})));
    const expected=await collectHistory(raw,new CompactEventStore());
    for(const batchSize of [128,256,512,1024,2048]){
        for(const nativeLimit of [0,undefined]){
            const profile={},progress=[];
            const r=await collectHistory(raw,new CompactEventStore(),p=>progress.push(p),undefined,nativeLimit,true,true,{batchSize,profile});
            assert.deepEqual(r,expected);
            assert.deepEqual(progress[0],{stage:"history",done:0,total:2100});
            assert.deepEqual(progress.at(-1),{stage:"history",done:2100,total:2100});
            assert.equal(profile.batches,Math.ceil(2100/batchSize));
            for(const k of ["source_ms","parse_ms","normalize_ms","hash_ms","stage_ms"])assert.ok(Number.isFinite(profile[k])&&profile[k]>=0);
        }
    }
    await assert.rejects(()=>collectHistory(raw,new Map(),undefined,undefined,undefined,true,true,{batchSize:1}),/Invalid history batch size/);
});


test("owned compact staging transfers exact rows atomically and preserves chronology",async()=>{
    const records=Array.from({length:1100},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:i,master_metadata_track_name:"Song "+i%19,platform:"windows",conn_country:"JP"}));
    const actual=new CompactEventStore(),reference=new CompactEventStore();
    for(const rows of [records.slice(0,700),records.slice(500),[...records.slice(0,200)].reverse(),[{...records[0],ts:"2023-01-01T00:00:00Z"}]]){
        const raw=JSON.stringify(rows),owned=await collectHistory(raw,actual,undefined,undefined,undefined,true,true,{compactRows:true}),plain=await collectHistory(raw,reference);
        assert.equal(owned.duplicates,plain.duplicates);assert.equal(owned.excluded,plain.excluded);assert.deepEqual([...owned.staged.keys()],[...plain.staged.keys()]);
        const row=owned.staged.values().next().value;
        if(owned.staged.size)actual.commitStaged(owned.staged);
        for(const [id,e] of plain.staged)reference.setPacked(id,e);
        if(row)assert.strictEqual(actual.getPacked(row.digest),row);
        assert.deepEqual([...actual.values()].map(e=>e.toJSON()),[...reference.values()].map(e=>e.toJSON()));
        assert.equal(actual.chronological,reference.chronological);
    }
    const before=[...actual.values()].map(e=>e.toJSON());
    const next=await collectHistory(JSON.stringify([{...records[0],ts:"2025-01-01T00:00:00Z"}]),actual,undefined,undefined,undefined,true,true,{compactRows:true});
    const invalid=new Map(next.staged);invalid.set("invalid",{});
    assert.throws(()=>actual.commitStaged(invalid),/Invalid staged event/);
    assert.deepEqual([...actual.values()].map(e=>e.toJSON()),before);
    await assert.rejects(()=>collectHistory("[]",new Map(),undefined,undefined,undefined,true,true,{compactRows:true}),/Compact staging/);
});


test("joined digest batches preserve exact order, identities and compact serialization",async()=>{
    const rows=Array.from({length:2200},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:i,master_metadata_track_name:i%11===0?null:i%5?"日本語 🎵 "+i:"界".repeat(1500)+i,platform:"windows",reason_start:"clickrow"}));
    const raw=JSON.stringify(rows.concat(rows.slice(30,80))),expected=await fingerprint(parseHistory(raw).events);
    const unique=[...new Map(expected.map(e=>[e.id,e])).values()];
    for(const compactRows of [false,true]){
        const a=new CompactEventStore(),b=new CompactEventStore();
        const joined=await collectHistory(raw,a,undefined,undefined,0,true,true,{compactRows,joinDigests:true});
        const reference=await collectHistory(raw,b,undefined,undefined,0,true,true,{compactRows,joinDigests:false});
        assert.deepEqual(joined,reference);
        if(compactRows)a.commitStaged(joined.staged);else for(const [id,e] of joined.staged)a.setPacked(id,e);
        assert.deepEqual([...a.values()].map(e=>({...e.toJSON()})),unique.map(e=>({...e})));
        assert.equal(joined.duplicates,rows.slice(30,80).filter(e=>e.master_metadata_track_name).length);
    }
});


import {warmKey} from "../app/static/memory-api.js";
test("matching prefetch is promoted exactly once; unrelated foreground cancels",()=>{
    let callbacks=[],closed=0,steps=0,completed=0;
    const queue=prefetchQueue(()=>{let n=0;return {step(){steps++;if(++n===3){completed++;return true;}return false;},close(){closed++;}};},{key:warmKey,defer:fn=>{callbacks.push(fn);return callbacks.length;},cancel:()=>{}});
    queue.start(["analysis?kind=quality&tz=UTC&offset=0","analysis?kind=insights"]);
    callbacks.shift()();assert.equal(steps,1);
    const task=queue.take("analysis?offset=0&tz=UTC&kind=quality");
    assert.ok(task);assert.equal(closed,0);
    callbacks.shift()();assert.equal(steps,1);
    while(!task.step()){}task.close();
    assert.equal(completed,1);assert.equal(steps,3);assert.equal(closed,1);
    assert.equal(queue.take("analysis?kind=quality&tz=UTC&offset=0"),null);
    queue.start(["analysis?kind=quality"]);callbacks.shift()();
    assert.equal(queue.take("analysis?kind=quality&tz=Asia%2FTokyo"),null);
    assert.equal(closed,2);
});
test("promoted warm analysis returns exact foreground result and mutations invalidate it",async()=>{
    clearMemory();
    try{
        const rows=Array.from({length:5000},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:1000,master_metadata_track_name:"A",spotify_track_uri:"spotify:track:a"}));
        const put=r=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(r)])});
        await put(rows);
        const path="analysis?kind=quality&offset=0&tz=UTC",requested="analysis?tz=UTC&kind=quality&offset=0";
        const expected=await memoryApi(path);
        // Re-import after reset to ensure the comparison begins without a cached result.
        clearMemory();await put(rows);
        let callbacks=[];
        const queue=prefetchQueue(createWarmTask,{key:warmKey,defer:fn=>{callbacks.push(fn);return callbacks.length;},cancel:()=>{}});
        queue.start([path]);callbacks.shift()();
        const active=queue.take(requested);assert.ok(active);
        while(!active.step()){}active.close();
        assert.equal(createWarmTask(path),null);
        const actual=await memoryApi(requested);assert.deepEqual(actual,expected);
        await put([{...rows[0],ts:"2025-01-01T00:00:00Z"}]);
        assert.equal((await memoryApi(path)).history.events,5001);
    }finally{clearMemory();}
});


test("backup local row fast path matches streaming parser across arbitrary chunk boundaries",async()=>{
    const rows=[null,0,true,"日本語 🎵",{"nested":[1,{"quoted":'x ] } , " \\'}]},["array",{}],{long:"界".repeat(10000)}];
    const raw=JSON.stringify({format:"music-archive-backup",events:rows,wrapped:[],version:2});
    const bytes=new TextEncoder().encode(raw);
    function stream(data,size){
        let offset=0;
        return new ReadableStream({pull(controller){
            if(offset===data.length){controller.close();return;}
            const end=Math.min(offset+size,data.length);controller.enqueue(data.subarray(offset,end));offset=end;
        }});
    }
    async function read(data,size,fastRows){
        const result={arrays:[],rows:[],scalars:{}};
        await readBackupObject(stream(data,size),new Set(["events","wrapped"]),k=>result.arrays.push(k),(k,v)=>result.rows.push([k,v]),(k,v)=>result.scalars[k]=v,Infinity,{fastRows});
        return result;
    }
    const expected=await read(bytes,65536,false);
    for(const size of [1,3,7,64,1024,65536]){
        assert.deepEqual(await read(bytes,size,true),expected);
        assert.deepEqual(await read(bytes,size,false),expected);
    }
    for(const bad of ['{"events":[1,]}','{"events":[{"x":1]}','{"events":[1 2]}','{"events":[1],"events":[]}',raw+" null"]){
        const data=new TextEncoder().encode(bad);
        for(const size of [3,65536])for(const fastRows of [true,false])await assert.rejects(()=>read(data,size,fastRows));
    }
});


test("import reports actual validation and commit phases without observer-induced partial writes",async()=>{
    clearMemory();
    try{
        const rows=Array.from({length:1100},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:1000,master_metadata_track_name:"Song "+i}));
        const put=(r,report)=>memoryApi("import?filename=one.json",{method:"POST",body:new Blob([JSON.stringify(r)])},report);
        const first=[];
        assert.equal((await put(rows,p=>first.push(p))).plays,1100);
        assert.deepEqual(first.filter(p=>["validate","commit"].includes(p.stage)).map(p=>[p.stage,p.done,p.total]),[["validate",0,1100],["validate",1100,1100],["commit",0,1100],["commit",1100,1100]]);
        const more=rows.slice(0,10).map((r,i)=>({...r,ts:new Date(Date.UTC(2025,0,1)+i*1000).toISOString()}));
        const second=[];
        const result=await put(more,p=>{second.push(p);if(p.stage==="commit")throw Error("Observer failure");});
        assert.equal(result.plays,10);assert.equal((await memoryApi("stats")).events,1110);
        assert.deepEqual(second.filter(p=>p.stage==="commit").map(p=>[p.done,p.total]),[[0,10],[10,10]]);
        const repeated=[];assert.equal((await put(more,p=>repeated.push(p))).duplicates,10);
        assert.ok(!repeated.some(p=>["validate","commit"].includes(p.stage)));
    }finally{clearMemory();}
});


test("indexed UTC journal range matches full scan across ties, years, filters and offsets",()=>{
    const rows=Array.from({length:800},(_,i)=>({id:String(i).padStart(64,"0"),ts:new Date(Date.UTC(2023,11,25)+Math.floor(i/3)*86400000).toISOString(),title:i%7?"Song":"日本語",artist:"Artist",album:"Album",ms:i,skipped:false,shuffle:null}));
    rows.sort((a,b)=>a.ts>b.ts?-1:a.ts<b.ts?1:a.id<b.id?-1:a.id>b.id?1:0);
    for(const scope of [{},{year:"2024"},{year:"2023"},{year:"2025"},{year:"0001"},{year:"9999"},{since:"2024-01-01",until:"2024-01-01"},{since:"2024-02-29",until:"2024-03-02"},{year:"2023",since:"2024-01-01"},{year:"2024",until:"2023-12-31"},{until:"2023-12-31"}]){
        for(const tz of ["UTC","Asia/Tokyo","Europe/Paris"])for(const q of ["","日本語","Song Artist","missing"])for(const offset of [0,49,10000]){
            const params={...scope,tz,q,offset};
            // Independent reference: use the original full scan semantics.
            const dayOf=localClock(tz);
            const matched=rows.filter(r=>{const day=dayOf(r.ts);return (!scope.since||day>=scope.since)&&(!scope.until||day<=scope.until)&&(!scope.year||Number(scope.year)===Number(day.slice(0,4)))&&(!q||(r.title+" "+r.artist+" "+r.album).toLowerCase().includes(q.toLowerCase()));});
            const expected={total:matched.length,offset,page_size:50,rows:matched.slice(offset,offset+50).map(({id,...r})=>r)};
            assert.deepEqual(listeningJournal(rows,params,true,true),expected);
        }
    }
    assert.throws(()=>listeningJournal(rows,{year:"0"},true,true),/Invalid year/);
    assert.throws(()=>listeningJournal(rows,{tz:"Invalid/Zone"},true,true));
});


test("filtered journal pages share bounded cached rows and invalidate on import",async()=>{
    clearMemory();
    try{
        const source=Array.from({length:320},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*60000).toISOString(),ms_played:i,master_metadata_track_name:"Song "+i,master_metadata_album_artist_name:"Artist"}));
        const put=rows=>memoryApi("import?filename=journal.json",{method:"POST",body:new Blob([JSON.stringify(rows)])});
        await put(source);
        for(const query of ["q=Song","year=2024&tz=Asia%2FTokyo","q=Artist&year=2024"]){
            const get=offset=>memoryApi("analysis?kind=journal&"+query+"&offset="+offset);
            const first=await get(0),overlap=await get(25),second=await get(50),cross=await get(175),late=await get(300);
            assert.equal(first.total,320);assert.equal(second.page_size,50);assert.equal(second.offset,50);
            assert.strictEqual(first.rows[25],overlap.rows[0]);
            assert.strictEqual(overlap.rows[25],second.rows[0]);
            assert.equal(cross.rows[0].title,"Song 144");assert.equal(late.rows.length,20);
            assert.equal((await memoryApi("analysis?kind=journal&"+query+"&_page_size=200")).rows.length,50);
        }
        const old=await memoryApi("analysis?kind=journal&q=Song");
        await put([{...source[0],ts:"2024-01-02T00:00:00Z",master_metadata_track_name:"Song new"}]);
        const updated=await memoryApi("analysis?kind=journal&q=Song");
        assert.equal(updated.total,321);assert.equal(updated.rows[0].title,"Song new");
        assert.notStrictEqual(updated.rows[1],old.rows[0]);
        assert.equal((await memoryApi("analysis?kind=journal&year=2024&tz=UTC")).page_size,50);
    }finally{clearMemory();}
});


test("compact backup restore packs each validated ID once, preserves order and rejects duplicates",async()=>{
    const rows=Array.from({length:256},(_,i)=>({id:i.toString(16).padStart(2,"0").repeat(32),ts:new Date(Date.UTC(2024,0,1)+(255-i)*1000).toISOString(),title:"日本語 🎵",artist:"Artist",ms:i,uri:null,album:null,country:null,skipped:null,shuffle:false,platform:null}));
    const data={format:"music-archive-backup",version:2,playlists:[],events:rows,wrapped:[],albums:[]};
    const blob=new Blob([JSON.stringify(data)]);
    const plain=await validateBackup(blob,{asMap:true}),compact=await validateBackup(blob,{asMap:true,eventStore:new CompactEventStore()});
    assert.equal(compact.events.size,256);
    assert.equal(compact.events.chronological,false);
    assert.deepEqual([...compact.events.values()].map(r=>r.toJSON()),[...plain.events.values()]);
    const duplicate=new Blob([JSON.stringify({...data,events:[...rows,rows[0]]})]);
    await assert.rejects(()=>validateBackup(duplicate,{eventStore:new CompactEventStore()}),/Invalid/);
    await assert.rejects(()=>validateBackup(duplicate),/Invalid/);
    clearMemory();
    try{
        await memoryApi("restore",{method:"POST",body:blob});
        await assert.rejects(()=>memoryApi("restore",{method:"POST",body:duplicate}));
        assert.equal((await memoryApi("stats")).events,256);
    }finally{clearMemory();}
});


import {zipLookahead} from "../app/static/local-zip.js";
test("ZIP lookahead overlaps one small member, preserves order and settles failures",async()=>{
    const entries=[{name:"one.json",length:100,method:8},{name:"bad.json",length:200,method:8},{name:"third.json",length:300,method:8},{name:"large.json",length:9*1024*1024,method:8},{name:"last.csv",length:100,method:0}];
    const starts=[];
    const reader=zipLookahead(entries,{extract:async e=>{starts.push(e.name);if(e.name==="bad.json")throw Error("CRC mismatch");return new Uint8Array([e.length%256]);}});
    assert.deepEqual(await reader.take(0),new Uint8Array([100]));
    assert.deepEqual(starts,["one.json","bad.json"]);
    await assert.rejects(()=>reader.take(1),/CRC/);
    assert.deepEqual(starts,["one.json","bad.json"]);
    assert.deepEqual(await reader.take(2),new Uint8Array([44]));
    assert.deepEqual(starts,["one.json","bad.json","third.json"]);
    await reader.take(3);await reader.take(4);
    assert.deepEqual(starts,entries.map(e=>e.name));
    await assert.rejects(()=>reader.take(0),/order/);
    const serialStarts=[],serial=zipLookahead(entries,{enabled:false,extract:async e=>{serialStarts.push(e.name);return new Uint8Array();}});
    await serial.take(0);assert.deepEqual(serialStarts,["one.json"]);
});
test("ZIP lookahead real deflate preserves bytes and CRC failure recovery",async()=>{
    const entries=["one.json","bad.json","last.json"].map((name,i)=>{
        const raw=new TextEncoder().encode(JSON.stringify([{ts:"2024-01-01T00:00:00Z",ms_played:i,master_metadata_track_name:"日本語 "+i}]));
        return {name,method:8,length:raw.length,crc:crc32(raw)^(i===1?1:0),bytes:deflateRawSync(raw),raw};
    });
    for(const enabled of [true,false]){
        const reader=zipLookahead(entries,{enabled});
        assert.deepEqual(await reader.take(0),entries[0].raw);
        await assert.rejects(()=>reader.take(1),/checksum/);
        assert.deepEqual(await reader.take(2),entries[2].raw);
    }
});


test("member-local platform reuse preserves categories and exact private identities",async()=>{
    const platforms=["Windows 11 SECRET-DEVICE","Windows 11 SECRET-DEVICE","android 14","android 14","  ","",null,{},["android"],"web player","Windows "+"x".repeat(300),"Windows 11 SECRET-DEVICE","ios","ios"];
    const raw=JSON.stringify(Array.from({length:1000},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:i,master_metadata_track_name:"Track",platform:platforms[i%platforms.length]})));
    for(const compactRows of [false,true]){
        const make=cachePlatform=>collectHistory(raw,compactRows?new CompactEventStore():new Map(),undefined,undefined,undefined,true,true,{compactRows,cachePlatform});
        const a=await make(false),b=await make(true);
        assert.deepEqual([...b.staged.keys()],[...a.staged.keys()]);
        assert.deepEqual([...b.staged.values()].map(r=>r.platform),[...a.staged.values()].map(r=>r.platform));
        assert.equal(JSON.stringify([...b.staged.values()]).includes("SECRET-DEVICE"),false);
    }
});


test("normalized Tokyo hourly reuse agrees with the checked clock and Intl",()=>{
    const times=["1969-12-31T23:59:59.999Z","1970-01-01T00:00:00.000Z","2026-12-31T23:59:59.999Z","2027-01-01T00:00:00.000Z","2036-06-01T15:00:00.000Z"];
    for(let y=1970;y<=2026;y++)for(let m=0;m<12;m++)for(const h of [0,14,15,23])for(const minute of [0,30,59])times.push(new Date(Date.UTC(y,m,1,h,minute,59,999)).toISOString());
    for(const input of [times,[...times].reverse(),times.filter((_,i)=>i%2===0).concat(times.filter((_,i)=>i%2))]){
        for(const tz of ["Asia/Tokyo","Europe/Paris","Asia/Kathmandu","America/St_Johns","UTC"])for(const hour of [true,false]){
            const reference=localClock(tz,hour),fast=localClock(tz,hour,true);
            for(const ts of input)assert.equal(fast(ts),reference(ts));
        }
    }
    const rows=times.map((ts,i)=>({ts,uri:"spotify:track:"+i%123,title:"Track "+i%123,artist:"Artist",album:"Album",ms:i,skipped:null,country:"JP"}));
    for(const input of [rows,[...rows].reverse()])for(const scope of [{},{year:"2024"},{since:"2024-01-01",until:"2026-12-31"}]){
        const p={...scope,tz:"Asia/Tokyo"};
        assert.deepEqual(statsForMetrics(input,[],[],[],p,true,true),statsForMetrics(input,[],[],[],p));
    }
});


test("local journal coarse UTC index preserves exact IANA filters around DST and calendar boundaries",()=>{
    const rows=[];
    for(const day of ["2023-12-31","2024-01-01","2024-02-29","2024-03-30","2024-03-31","2024-04-01","2024-10-26","2024-10-27","2024-10-28","2024-12-31","2025-01-01"]){
        for(let i=0;i<96;i++)rows.push({id:String(rows.length).padStart(64,"0"),ts:new Date(Date.parse(day+"T00:00:00Z")+i*900000).toISOString(),title:i%2?"Song":"音楽",artist:"Artist",album:"Album",ms:i,skipped:null,shuffle:false});
    }
    rows.reverse();
    const scopes=[{year:"2024"},{since:"2024-03-31",until:"2024-03-31"},{since:"2024-10-27",until:"2024-10-27"},{since:"2024-01-01"},{until:"2024-02-29"},{year:"2023",since:"2024-01-01"},{year:"0001"},{year:"9999"}];
    for(const tz of ["Asia/Tokyo","Europe/Paris","Asia/Kathmandu","America/St_Johns","Pacific/Kiritimati","Pacific/Pago_Pago"])for(const scope of scopes)for(const q of ["","音楽"])for(const offset of [0,49,10000]){
        const p={...scope,tz,q,offset};
        assert.deepEqual(listeningJournal(rows,p,true,true),listeningJournal(rows,p,true,false));
    }
    const extreme=[{...rows[0],ts:"9999-12-31T23:59:59.999Z"},...rows,{...rows.at(-1),ts:"0001-01-01T00:00:00.000Z"}];
    for(const p of [{tz:"Asia/Tokyo",until:"2024-01-01"},{tz:"America/St_Johns",year:"0001"}])assert.deepEqual(listeningJournal(extreme,p,true,true),listeningJournal(extreme,p,true,false));
});


test("direct hex decoding preserves all digest bits and rejects noncanonical lengths",async()=>{
    for(let i=0;i<256;i++){
        const bytes=Uint8Array.from({length:32},(_,j)=>(i+j*17)&255);
        const id=Buffer.from(bytes).toString("hex");
        assert.equal(packDigest(id),String.fromCharCode(...bytes));
        assert.equal(unpackDigest(packDigest(id)),id);
    }
    const ids=["0".repeat(64)+"\n","0".repeat(64)+"\r","0".repeat(64)+"\u2028","0".repeat(63),"0".repeat(65),"A".repeat(64),"g".repeat(64),null,{}];
    for(const id of ids)assert.throws(()=>packDigest(id),/Invalid event identity/);
    const row={id:"0".repeat(64)+"\n",ts:"2024-01-01T00:00:00.000Z",title:"A",ms:1};
    const blob=new Blob([JSON.stringify({format:"music-archive-backup",version:2,playlists:[],events:[row],wrapped:[],albums:[]})]);
    for(const eventStore of [new Map(),new CompactEventStore()])await assert.rejects(()=>validateBackup(blob,{eventStore}),/Invalid/);
});


test("prefetch key and cleanup failures never escape into foreground work",()=>{
    let callbacks=[],closed=0,keyCalls=0,steps=0;
    const queue=prefetchQueue(()=>({step(){steps++;return false;},close(){closed++;throw Error("cleanup");}}),{
        key(path){keyCalls++;if(path==="invalid")throw Error("invalid key");return path;},
        defer:fn=>{callbacks.push(fn);return callbacks.length;},
        cancel:()=>{throw Error("cancel");}
    });
    assert.equal(queue.take("invalid"),null);assert.equal(keyCalls,0);
    queue.start(["valid"]);callbacks.shift()();
    assert.equal(steps,1);
    assert.equal(queue.take("invalid"),null);assert.equal(closed,1);
    callbacks.shift()();assert.equal(steps,1);
    assert.doesNotThrow(()=>queue.stop());
    queue.start(["next"]);callbacks.shift()();
    const promoted=queue.take("next");assert.ok(promoted);assert.equal(closed,1);
    assert.equal(promoted.step(),false);assert.equal(steps,3);
    assert.throws(()=>promoted.close(),/cleanup/); // foreground owns this task
    assert.equal(queue.take("invalid"),null);
    callbacks.shift()();assert.equal(steps,3);
    queue.start(["invalid"]);assert.doesNotThrow(()=>callbacks.shift()());
    queue.start(["new"]);callbacks.shift()();assert.equal(steps,4);
    assert.doesNotThrow(()=>queue.stop());assert.equal(closed,3);
});


test("byte-different history no-op keeps cached analysis, but enrichment and new rows invalidate it",async()=>{
    clearMemory();
    try{
        const row={ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"Track",platform:"windows"};
        const put=body=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([body])});
        await put(JSON.stringify([row]));
        let first=await memoryApi("stats"),insights=await memoryApi("analysis?kind=insights");
        for(const raw of [JSON.stringify([{...row,ignored_private_field:"changed"}],null,2),"[]",JSON.stringify([{ts:row.ts,ms_played:1,episode_name:"excluded"}])]){
            const result=await put(raw);assert.equal(result.plays,0);
            assert.strictEqual(await memoryApi("stats"),first);
            assert.strictEqual(await memoryApi("analysis?kind=insights"),insights);
        }
        const old=JSON.parse(await (await memoryApi("backup")).text());delete old.events[0].platform;
        await memoryApi("restore",{method:"POST",body:new Blob([JSON.stringify(old)])});
        insights=await memoryApi("analysis?kind=insights");
        assert.equal(insights.platforms[0].platform,"unknown");
        assert.equal((await put(JSON.stringify([row]))).duplicates,1);
        const enriched=await memoryApi("analysis?kind=insights");
        assert.notStrictEqual(enriched,insights);assert.equal(enriched.platforms[0].platform,"windows");
        first=await memoryApi("stats");
        await put(JSON.stringify([{...row,ts:"2024-01-02T00:00:00Z"}]));
        assert.notStrictEqual(await memoryApi("stats"),first);
        assert.equal((await memoryApi("stats")).events,2);
    }finally{clearMemory();}
});

test("evicted raw-member summaries still validate and preserve semantic caches",async()=>{
    clearMemory();
    try{
        const row={ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"A"};
        const many=JSON.stringify(Array.from({length:8193},()=>row));
        const put=(body,report)=>memoryApi("import?filename=one.json",{method:"POST",body:new Blob([body])},report);
        await put(many);
        let messages=[];await put(many,p=>messages.push(p));
        assert.deepEqual(messages.filter(p=>p.stage==="history").map(p=>p.done),[0,8193]);
        for(let i=0;i<256;i++)await put(JSON.stringify([{...row,ignored:i}]));
        const before=await memoryApi("stats");messages=[];
        assert.equal((await put(many,p=>messages.push(p))).duplicates,8193);
        assert.deepEqual(messages.filter(p=>p.stage==="history").map(p=>p.done),[0,8192,8193]);
        assert.strictEqual(await memoryApi("stats"),before);
    }finally{clearMemory();}
});


import {metadataPool} from "../app/static/local-core.js";
test("metadata interning has independent entry, character and per-string budgets",()=>{
    const pool=metadataPool({maxEntries:3,maxChars:8,maxStringChars:5});
    assert.equal(pool.intern(null),null);assert.equal(pool.intern("abcdef"),"abcdef");
    assert.deepEqual(pool.usage(),{entries:0,chars:0});
    for(const v of ["音楽🎵","音楽🎵","abc","xyz","a","b","a"])assert.equal(pool.intern(v),v);
    assert.deepEqual(pool.usage(),{entries:3,chars:8});
    pool.clear();assert.deepEqual(pool.usage(),{entries:0,chars:0});
    pool.intern("");pool.intern("a");pool.intern("b");pool.intern("c");
    assert.deepEqual(pool.usage(),{entries:3,chars:2});
    const chars=metadataPool({maxChars:4});
    chars.intern("abc");chars.intern("xy");chars.intern("z");chars.intern("abc");
    assert.deepEqual(chars.usage(),{entries:2,chars:4});
});
test("a saturated metadata pool never changes stored values or fingerprints",async()=>{
    const rows=Array.from({length:100},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:i,master_metadata_track_name:"日本語🎵 "+i,master_metadata_album_artist_name:"Artist "+i,master_metadata_album_album_name:"Long "+"x".repeat(2100),spotify_track_uri:"spotify:track:"+i,conn_country:"JP"}));
    const raw=JSON.stringify(rows),pool=metadataPool({maxEntries:5,maxChars:32});
    const a=await collectHistory(raw,new Map(),undefined,pool.intern),b=await collectHistory(raw,new Map(),undefined,v=>v);
    assert.deepEqual(a,b);
    assert.ok(pool.usage().entries<=5&&pool.usage().chars<=32);
});


test("adjacent exact identity reuse preserves IDs, duplicate counts and source ordering",async()=>{
    const a={ts:"2024-01-01T00:00:00Z",ms_played:1,master_metadata_track_name:"日本語 🎵",platform:"windows"};
    const b={...a,reason_start:"clickrow"},other={...a,ms_played:2},excluded={ts:a.ts,ms_played:1,episode_name:"Ignored"};
    const input=Array.from({length:133},()=>[a,a,{...a,ignored:"private"},excluded,b,b,a,other,other]).flat();
    const raw=JSON.stringify(input);
    const reference=await fingerprint(parseHistory(raw).events);
    for(const compactRows of [false,true]){
        const store=compactRows?new CompactEventStore():new Map();
        const profile={},legacyProfile={};
        const actual=await collectHistory(raw,store,undefined,undefined,0,true,true,{compactRows,profile,reuseAdjacent:true});
        const legacy=await collectHistory(raw,store,undefined,undefined,0,true,true,{compactRows,profile:legacyProfile,reuseAdjacent:false});
        assert.deepEqual(actual,legacy);
        const expected=[...new Set(reference.map(e=>e.id))];
        assert.deepEqual([...actual.staged.keys()].map(id=>compactRows?unpackDigest(id):id),expected);
        assert.equal(actual.excluded,133);
        assert.equal(actual.duplicates,reference.length-expected.length);
        assert.ok(profile.digest_reuses>0);
        assert.equal(profile.digest_calls+profile.digest_reuses,reference.length);
        assert.equal(legacyProfile.digest_calls,reference.length);
        assert.equal(legacyProfile.digest_reuses,0);
    }
});


import {importBudget} from "../app/static/local-core.js";
test("adaptive import budgets are bounded and use conservative capability hints",()=>{
    const normal={batchSize:512,nativeLimit:8*1024*1024,zipAhead:true};
    const small={batchSize:128,nativeLimit:1024*1024,zipAhead:false};
    const medium={batchSize:256,nativeLimit:4*1024*1024,zipAhead:false};
    assert.deepEqual(importBudget(),normal);
    assert.deepEqual(importBudget({hardwareConcurrency:16,deviceMemory:8}),normal);
    assert.deepEqual(importBudget({hardwareConcurrency:NaN,deviceMemory:Infinity}),normal);
    assert.deepEqual(importBudget({hardwareConcurrency:0,deviceMemory:-1}),normal);
    assert.deepEqual(importBudget({hardwareConcurrency:2,deviceMemory:16}),small);
    assert.deepEqual(importBudget({hardwareConcurrency:16,deviceMemory:0.5}),small);
    assert.deepEqual(importBudget({hardwareConcurrency:4}),medium);
    assert.deepEqual(importBudget({hardwareConcurrency:16,deviceMemory:2}),medium);
    assert.deepEqual(importBudget({hardwareConcurrency:2,deviceMemory:2}),small);
});
test("all adaptive import budgets preserve exact events, duplicate counts and progress",async()=>{
    const rows=Array.from({length:8500},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+Math.floor(i/2)*1000).toISOString(),ms_played:1000,master_metadata_track_name:"日本語 🎵 "+Math.floor(i/2),platform:"windows",extra:"x".repeat(150)}));
    const raw=JSON.stringify(rows),reference=await collectHistory(raw,new CompactEventStore(),undefined,undefined,undefined,true,true,{compactRows:true});
    for(const hints of [{hardwareConcurrency:1},{deviceMemory:2},{hardwareConcurrency:16}]){
        const {batchSize,nativeLimit}=importBudget(hints),messages=[],profile={};
        const actual=await collectHistory(raw,new CompactEventStore(),p=>messages.push(p),undefined,nativeLimit,true,true,{compactRows:true,batchSize,profile});
        assert.deepEqual(actual,reference);
        assert.equal(profile.batches,Math.ceil(rows.length/batchSize));
        assert.deepEqual(messages.map(p=>p.done),[0,8192,8500]);
        await assert.rejects(()=>collectHistory(raw.slice(0,-1)+",]",new CompactEventStore(),undefined,undefined,nativeLimit,true,true,{compactRows:true,batchSize}));
    }
});


import {libraryCounts} from "../app/static/local-core.js";
test("single-pass library counts preserve exact prefixes, duplicates and membership totals",()=>{
    const uris=[null,"","spotify:track:","spotify:track:A","spotify:track:a","spotify:local:x","spotify:local:日本語","Spotify:track:A","spotify:episode:x","spotify:track","other"];
    const playlists=[{name:"One",tracks:uris.map(uri=>({uri}))},{name:"LiKeD",tracks:uris.map(uri=>({uri}))},{name:"Empty",tracks:[]}];
    assert.deepEqual(libraryCounts(playlists),{playlists:2,library_tracks:3,local_tracks:2,library_entries:22});
    assert.deepEqual(libraryCounts([]),{playlists:0,library_tracks:0,local_tracks:0,library_entries:0});
    const result=stats([],playlists);
    for(const [k,v] of Object.entries(libraryCounts(playlists)))assert.equal(result[k],v);
});


test("DEV library scalar reuse survives scope and history changes but invalidates on playlist replacement, restore, demo and clear",async()=>{
    clearMemory();
    try{
        const get=path=>memoryApi(path),put=(name,raw)=>memoryApi("import?filename="+name,{method:"POST",body:new Blob([raw])});
        const fields=["playlists","library_tracks","local_tracks","library_entries"];
        const pick=d=>Object.fromEntries(fields.map(k=>[k,d[k]]));
        assert.deepEqual(pick(await get("stats")),{playlists:0,library_tracks:0,local_tracks:0,library_entries:0});
        await put("one.csv","Track URI,Track Name\nspotify:track:A,Song A\nspotify:local:x,Local");
        await put("liked.csv","Track URI,Track Name\nspotify:track:A,Song A");
        const expected={playlists:1,library_tracks:1,local_tracks:1,library_entries:3};
        assert.deepEqual(pick(await get("stats?year=2024")),expected);
        await put("history.json",JSON.stringify([{ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"Song A"}]));
        assert.deepEqual(pick(await get("stats?tz=Asia%2FTokyo")),expected);
        const snapshot=await get("backup");
        await put("one.csv","Track URI,Track Name\nspotify:track:B,Song B");
        assert.deepEqual(pick(await get("stats?metric=plays")),{playlists:1,library_tracks:2,local_tracks:0,library_entries:2});
        await memoryApi("restore",{method:"POST",body:snapshot});
        assert.deepEqual(pick(await get("stats?tz=Europe%2FParis")),expected);
        clearMemory();assert.deepEqual(pick(await get("stats")),{playlists:0,library_tracks:0,local_tracks:0,library_entries:0});
        await memoryApi("demo",{method:"POST"});
        assert.equal((await get("stats")).library_entries,24);
    }finally{clearMemory();}
});
test("precomputed library counters match ordinary metric aggregation",()=>{
    const playlists=[{name:"All",tracks:[{uri:"spotify:track:A"},{uri:"spotify:local:B"},{uri:null}]}];
    const events=[{ts:"2024-01-01T00:00:00.000Z",title:"A",artist:"Artist",uri:"spotify:track:A",ms:200,skipped:false}];
    const counts=libraryCounts(playlists);
    for(const params of [{},{year:"2024",tz:"Asia/Tokyo"},{year:"2025",tz:"Europe/Paris"}]){
        assert.deepEqual(statsForMetrics(events,[],[],[],params,true,true,counts),statsForMetrics(events,playlists,[],[],params,true,true));
    }
});


test("trusted history summary preserves exact scoped stats, including zero-duration years and unordered rows",()=>{
    const times=["2023-12-31T15:00:00.000Z","2024-01-01T00:00:00.000Z","2024-03-31T00:59:59.000Z","2024-03-31T01:00:00.000Z","2024-10-27T01:00:00.000Z","2024-12-31T23:00:00.000Z","2025-01-01T00:00:00.000Z","2026-01-01T00:00:00.000Z"];
    const rows=times.map((ts,i)=>({ts,title:"Track "+i,artist:"Artist",album:"Album",uri:"spotify:track:"+i,ms:i===7?0:i*1000,skipped:i%2===0,country:"JP"}));
    for(const input of [rows,[...rows].reverse(),[rows[5],...rows.slice(0,5),...rows.slice(6)]])
        for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","Asia/Kathmandu","Pacific/Kiritimati","America/St_Johns"]){
            const summary=statsForMetrics(input,[],[],[],{tz},true,true).ms;
            for(const scope of [{year:"2024"},{year:"2026"},{year:"2022"},{since:"2024-03-31",until:"2024-03-31"},{year:"2023",since:"2024-01-01"},{until:"2024-01-01"},{since:"2025-01-01"},{}]){
                const p={tz,...scope};
                assert.deepEqual(statsForMetrics(input,[],[],[],p,true,true,null,summary),statsForMetrics(input,[],[],[],p,true,true));
            }
        }
    // Exercise conservative full-scan fallback near calendar extremes without
    // crossing the existing four-digit local-calendar representable range.
    const extremes=[{...rows[0],ts:"0001-01-02T12:00:00.000Z"},{...rows[1],ts:"9999-12-30T12:00:00.000Z"}];
    for(const tz of ["UTC","Asia/Tokyo","America/St_Johns"]){
        const summary=statsForMetrics(extremes,[],[],[],{tz},true,true).ms,p={tz,year:"0001"};
        assert.deepEqual(statsForMetrics(extremes,[],[],[],p,true,true,null,summary),statsForMetrics(extremes,[],[],[],p,true,true));
    }
});
test("history summary is invalidated by new rows, clear and restore",async()=>{
    clearMemory();
    try{
        const put=rows=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(rows)])});
        const row={ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"Track"};
        await put([row]);const first=await memoryApi("stats?tz=Asia%2FTokyo");
        const backup=await memoryApi("backup");
        await put([{...row,ts:"2023-01-01T00:00:00Z"},{...row,ts:"2025-01-01T00:00:00Z"}]);
        const filtered=await memoryApi("stats?tz=Asia%2FTokyo&year=2024");
        assert.deepEqual(filtered.available_years,["2023","2024","2025"]);
        assert.equal(filtered.history_start,"2023-01-01T00:00:00.000Z");assert.equal(filtered.events,1);
        await memoryApi("restore",{method:"POST",body:backup});
        assert.deepEqual(await memoryApi("stats?tz=Asia%2FTokyo"),first);
        clearMemory();assert.deepEqual((await memoryApi("stats?tz=Asia%2FTokyo")).available_years,[]);
    }finally{clearMemory();}
});


test("day selection reuse preserves scoped zero-duration, skips, heatmaps and unordered history",()=>{
    const rows=Array.from({length:4000},(_,i)=>({ts:new Date(Date.UTC(2024,2,30,14)+i*900000).toISOString(),title:"Track "+i%47,artist:i%2?"Artist":"Other",album:"Album",uri:i%7?"spotify:track:"+i%47:null,ms:i%3?1000:0,skipped:i%5===0?null:i%2===0,country:i%2?"JP":null}));
    for(const events of [rows,[...rows].reverse(),rows.filter((_,i)=>i%2).concat(rows.filter((_,i)=>i%2===0))])
        for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","Asia/Kathmandu"]){
            const summary=statsForMetrics(events,[],[],[],{tz},false,true).ms;
            for(const scope of [{},{year:"2024"},{year:"2023"},{since:"2024-03-31",until:"2024-03-31"},{since:"2024-04-01"},{year:"2024",until:"2023-12-31"}]){
                const p={tz,...scope};
                for(const known of [null,summary])assert.deepEqual(statsForMetrics(events,[],[],[],p,true,true,null,known),statsForMetrics(events,[],[],[],p,false,true,null,known));
            }
        }
});


import {playlistGrowth} from "../app/static/local-core.js";
test("bounded playlist search pages match full filtering and preserve growth",()=>{
    const p={id:1,name:"All",tracks:Array.from({length:1500},(_,i)=>({title:i%2?"音楽":"Track "+i,artist:i%5?"Artist":null,added:i%7?"2024-0"+(i%9+1)+"-01T00:00:00Z":null}))};
    const growth=playlistGrowth(p);
    for(const q of ["","音楽","artist","missing"])for(const offset of [0,49,1000,2000,-1,1.5,NaN])for(const limit of [0,1,50,500,NaN]){
        const rows=q?p.tracks.filter(t=>(t.title+" "+(t.artist||"")).toLowerCase().includes(q.toLowerCase())):p.tracks;
        const got=playlistDetail(p,q,limit,offset,growth);
        assert.deepEqual(got.tracks,rows.slice(offset,offset+limit));
        assert.equal(got.total,rows.length);
        assert.deepEqual(got.growth,growth);
    }
});
test("playlist growth reuse survives paging and history imports but refreshes on replacement and restore",async()=>{
    clearMemory();
    try{
        const put=(name,raw)=>memoryApi("import?filename="+name,{method:"POST",body:new Blob([raw])});
        const header="Track URI,Track Name,Added At\n";
        await put("all.csv",header+"spotify:track:a,A,2024-01-01T00:00:00Z\nspotify:track:b,B,2024-02-01T00:00:00Z");
        const first=await memoryApi("playlists/1?limit=1"),second=await memoryApi("playlists/1?limit=1&offset=1");
        assert.strictEqual(first.growth,second.growth);
        assert.deepEqual(first.growth,[{month:"2024-01",count:1},{month:"2024-02",count:1}]);
        await put("history.json",JSON.stringify([{ts:"2024-01-01T00:00:00Z",ms_played:1,master_metadata_track_name:"A"}]));
        assert.strictEqual((await memoryApi("playlists/1?q=A")).growth,first.growth);
        const backup=await memoryApi("backup");
        await put("all.csv",header+"spotify:track:c,C,2025-03-01T00:00:00Z");
        const changed=await memoryApi("playlists/1");
        assert.deepEqual(changed.growth,[{month:"2025-03",count:1}]);
        await memoryApi("restore",{method:"POST",body:backup});
        assert.deepEqual((await memoryApi("playlists/1")).growth,first.growth);
        clearMemory();
        await put("all.csv",header+"spotify:track:d,D,2026-04-01T00:00:00Z");
        assert.deepEqual((await memoryApi("playlists/1")).growth,[{month:"2026-04",count:1}]);
    }finally{clearMemory();}
});


test("playlist search blocks share exact adjacent pages and refresh on data mutation",async()=>{
    clearMemory();
    try{
        const header="Track URI,Track Name,Artist Name(s),Added At\n";
        const fixture=header+Array.from({length:1300},(_,i)=>"spotify:track:"+i+",Song "+i+",Artist,2024-01-01T00:00:00Z").join("\n");
        const put=(name,raw)=>memoryApi("import?filename="+name,{method:"POST",body:new Blob([raw])});
        await put("all.csv",fixture);
        const source=parsePlaylist("all",fixture);source.id=1;
        for(const q of ["Song","SONG","Artist","missing","Song 1"])for(const offset of [0,25,450,475,500,1000,1300,2000])for(const limit of [1,50,100,500]){
            const result=await memoryApi("playlists/1?"+new URLSearchParams({q,offset,limit}));
            assert.deepEqual(result,playlistDetail(source,q,limit,offset));
        }
        const first=await memoryApi("playlists/1?q=Song&limit=100");
        const overlap=await memoryApi("playlists/1?q=SONG&limit=50&offset=50");
        assert.strictEqual(first.tracks[50],overlap.tracks[0]);
        await memoryApi("playlists/1/label",{method:"POST",body:JSON.stringify({label:"Renamed"})});
        const renamed=await memoryApi("playlists/1?q=Song&limit=100");
        assert.equal(renamed.playlist.display_name,"Renamed");
        assert.strictEqual(renamed.tracks[0],first.tracks[0]);
        const backup=await memoryApi("backup");
        await put("all.csv",header+"spotify:track:new,Song new,Artist,2025-01-01T00:00:00Z");
        const updated=await memoryApi("playlists/1?q=Song");
        assert.equal(updated.total,1);assert.equal(updated.tracks[0].title,"Song new");
        await memoryApi("restore",{method:"POST",body:backup});
        const restored=await memoryApi("playlists/1?q=Song&limit=100");
        assert.deepEqual(restored,renamed);
        clearMemory();await put("all.csv",header+"spotify:track:other,Song other,Artist,2026-01-01T00:00:00Z");
        assert.equal((await memoryApi("playlists/1?q=Song")).tracks[0].title,"Song other");
    }finally{clearMemory();}
});


test("chronological scope termination preserves exact results and avoids scanning the tail",()=>{
    const rows=Array.from({length:1000},(_,i)=>({ts:new Date(Date.UTC(2023,11,31)+i*3600000).toISOString(),title:"Track "+i%17,artist:"Artist",album:"Album",uri:"spotify:track:"+i%17,ms:i%5?1000:0,skipped:i%3===0,country:"JP"}));
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","Asia/Kathmandu","America/St_Johns"]){
        const summary=statsForMetrics(rows,[],[],[],{tz},true,true).ms;
        for(const scope of [{year:"2024",until:"2024-01-03"},{year:"2023"},{since:"2024-01-01",until:"2024-01-02"},{since:"2024-01-01"},{year:"2025"},{year:"2023",since:"2024-01-01"},{}]){
            const p={tz,...scope};
            assert.deepEqual(statsForMetrics(rows,[],[],[],p,true,true,null,summary,true),statsForMetrics(rows,[],[],[],p,true,true));
            assert.deepEqual(statsForMetrics([...rows].reverse(),[],[],[],p,true,true,null,summary,false),statsForMetrics([...rows].reverse(),[],[],[],p,true,true));
        }
        let visited=0;
        const iterable={*[Symbol.iterator](){for(const r of rows){visited++;yield r;}}};
        const p={tz,until:"2024-01-02"};
        assert.deepEqual(statsForMetrics(iterable,[],[],[],p,true,true,null,summary,true),statsForMetrics(rows,[],[],[],p,true,true));
        assert.ok(visited<120);
    }
});
test("out-of-order appended history disables chronological scope termination",async()=>{
    clearMemory();
    try{
        const put=rows=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(rows)])});
        const event=ts=>({ts,ms_played:1000,master_metadata_track_name:"A"});
        await put([event("2024-01-01T00:00:00Z"),event("2025-01-01T00:00:00Z")]);
        await memoryApi("stats");
        await put([event("2023-01-01T00:00:00Z")]);
        await memoryApi("stats");
        const got=await memoryApi("stats?until=2024-01-01");
        assert.equal(got.events,2);assert.equal(got.history_start,"2023-01-01T00:00:00.000Z");
    }finally{clearMemory();}
});


test("collection summary keeps exact duplicate equivalence, duration and dates",()=>{
    const a={uri:"spotify:track:a",title:"A",artist:"Artist",duration:1000,added:"2024-01-02T00:00:00Z"};
    const b={uri:null,title:"日本語🎵",artist:null,duration:500,added:"2024-01-01T00:00:00Z"};
    const rows=[{id:1,name:"First",tracks:[a,b,a]},{id:2,name:"Second",display_name:"Custom",tracks:[b,a]},{id:3,name:"Liked",tracks:[a]},{id:4,name:"Empty",tracks:[]},{id:5,name:"Empty 2",tracks:[]}];
    const summary=playlistSummary(rows);
    assert.deepEqual(summary.map(x=>x.id),[1,2,3,4,5]);
    assert.equal(summary[0].duration,2500);assert.equal(summary[0].first_added,b.added);
    assert.deepEqual(summary[0].same_content,["Second"]);assert.deepEqual(summary[0].same_content_labels,["Custom"]);
    assert.deepEqual(summary[1].same_content,["First"]);
    assert.equal(summary[2].kind,"liked");
    assert.deepEqual(summary[3].same_content,[]);assert.deepEqual(summary[4].same_content,[]);
});
test("collection summary cache survives history updates but not label or collection mutations",async()=>{
    clearMemory();
    try{
        const put=(name,raw)=>memoryApi("import?filename="+name,{method:"POST",body:new Blob([raw])});
        const raw="Track URI,Track Name\nspotify:track:a,A";
        await put("First.csv",raw);await put("Second.csv",raw);
        const first=await memoryApi("playlists");
        await put("history.json",JSON.stringify([{ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"A"}]));
        assert.strictEqual(await memoryApi("playlists"),first);
        await memoryApi("playlists/2/label",{method:"POST",body:JSON.stringify({label:"Custom"})});
        const renamed=await memoryApi("playlists");
        assert.notStrictEqual(renamed,first);assert.deepEqual(renamed[0].same_content_labels,["Custom"]);
        const backup=await memoryApi("backup");
        await put("Second.csv","Track URI,Track Name\nspotify:track:b,B");
        assert.deepEqual((await memoryApi("playlists"))[0].same_content,[]);
        await memoryApi("restore",{method:"POST",body:backup});
        assert.deepEqual(await memoryApi("playlists"),renamed);
        clearMemory();assert.deepEqual(await memoryApi("playlists"),[]);
    }finally{clearMemory();}
});


import {warmBudget} from "../app/static/memory-api.js";
test("speculative resource profiles protect smaller devices without limiting demanded results",async()=>{
    const low={qualityEvents:0,qualityEntries:0,otherEvents:0,batch:0,budget:0};
    assert.deepEqual(warmBudget({hardwareConcurrency:2}),low);
    assert.deepEqual(warmBudget({deviceMemory:2,hardwareConcurrency:16}),low);
    assert.deepEqual(warmBudget({deviceMemory:1}),low);
    assert.deepEqual(warmBudget({hardwareConcurrency:4}),{qualityEvents:1000000,qualityEntries:20000,otherEvents:100000,batch:512,budget:3});
    assert.deepEqual(warmBudget(),{qualityEvents:5000000,qualityEntries:50000,otherEvents:250000,batch:2048,budget:6});
    clearMemory();
    try{
        const rows=Array.from({length:5200},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),ms_played:1000,master_metadata_track_name:"A",spotify_track_uri:"spotify:track:a"}));
        await memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(rows)])});
        const path="analysis?kind=quality&offset=0&tz=UTC";
        assert.equal(createWarmTask(path,{hardwareConcurrency:2}),null);
        const medium=createWarmTask(path,{hardwareConcurrency:4});
        assert.ok(medium);
        let steps=0;while(!medium.step())steps++;
        medium.close();assert.ok(steps>=10);
        const actual=await memoryApi(path);
        assert.equal(actual.history.events,5200);
        clearMemory();
        await memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(rows)])});
        assert.deepEqual(await memoryApi(path),actual);
    }finally{clearMemory();}
});


import {sortJournalRows} from "../app/static/event-store.js";
test("chronological journal construction preserves full digest tie order with bounded fallback",()=>{
    for(const groupSize of [1,2,16,17,100,4097]){
        const store=new CompactEventStore();
        const count=groupSize>4000?groupSize+3:groupSize*7;
        for(let i=0;i<count;i++){
            const id=((i*7919)%100003).toString(16).padStart(64,"0");
            const row={ts:new Date(Date.UTC(2024,0,1)+Math.floor(i/groupSize)*1000).toISOString(),title:"Track "+i,ms:1};
            store.set(id,row);
        }
        assert.equal(store.chronological,true);
        const rows=[...store.values()];
        const expected=[...rows].sort((a,b)=>a.ts>b.ts?-1:a.ts<b.ts?1:compareEventIds(a,b));
        assert.deepEqual(sortJournalRows([...rows],true),expected);
        assert.deepEqual(sortJournalRows([...rows].reverse(),false),expected);
        assert.deepEqual([...store.values()],rows);
    }
});
test("unordered journal append uses exact ordering rather than reverse-only shortcut",async()=>{
    clearMemory();
    try{
        const put=rows=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(rows)])});
        const event=(ts,title)=>({ts,ms_played:1000,master_metadata_track_name:title});
        await put([event("2024-01-02T00:00:00Z","B"),event("2024-01-03T00:00:00Z","C")]);
        await memoryApi("analysis?kind=journal");
        await put([event("2024-01-01T00:00:00Z","A")]);
        assert.deepEqual((await memoryApi("analysis?kind=journal")).rows.map(r=>r.title),["C","B","A"]);
    }finally{clearMemory();}
});


test("ordered prefetch rejects known unordered stores until a chronological index exists",async()=>{
    clearMemory();
    try{
        const rows=Array.from({length:5200},(_,i)=>({ts:new Date(Date.UTC(2024,0,2)+i*1000).toISOString(),ms_played:1000,master_metadata_track_name:"Track "+i%11,master_metadata_album_artist_name:"Artist "+i%3,spotify_track_uri:"spotify:track:"+i%11}));
        const early={...rows[0],ts:"2024-01-01T00:00:00Z"};
        const put=r=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify(r)])});
        const insights="analysis?kind=insights&tz=UTC",history="analysis?kind=history&tz=UTC";
        await put([early,...rows]);
        const expectedInsights=await memoryApi(insights),expectedHistory=await memoryApi(history);
        clearMemory();await put(rows);
        const initiallyOrdered=createWarmTask(insights);assert.ok(initiallyOrdered);initiallyOrdered.close();
        await put([early]);
        assert.equal(createWarmTask(insights),null);assert.equal(createWarmTask(history),null);
        const quality=createWarmTask("analysis?kind=quality&tz=UTC");assert.ok(quality);quality.close();
        assert.deepEqual(await memoryApi(insights),expectedInsights);
        const indexed=createWarmTask(history);assert.ok(indexed);
        while(!indexed.step()){}indexed.close();
        assert.equal(createWarmTask(history),null);
        assert.deepEqual(await memoryApi(history),expectedHistory);
        await memoryApi("analysis?kind=journal");
        assert.equal(createWarmTask("analysis?kind=insights&tz=Asia%2FTokyo"),null);
        await put([{...early,ts:"2023-12-31T00:00:00Z"}]);
        assert.equal(createWarmTask(history),null);
        const after=await memoryApi(insights);assert.equal(after.plays,expectedInsights.plays+1);
    }finally{clearMemory();}
});


test("local journal interior and text-first shortcuts match the prior indexed scan exactly",()=>{
    const rows=Array.from({length:1600},(_,i)=>({id:String(i).padStart(64,"0"),ts:new Date(Date.UTC(2023,11,29)+i*21600000).toISOString(),title:i%37===0?"日本語":i%5?"Song":null,artist:i%7?"Artist":null,album:i%11?"Album":null,ms:i,skipped:i%2===0,shuffle:null})).reverse();
    const scopes=[{year:"2024"},{year:"2024",since:"2024-02-28",until:"2024-03-01"},{since:"2024-03-31",until:"2024-03-31"},{since:"2024-10-26",until:"2024-10-27"},{since:"2024-02-29"},{until:"2024-11-01"},{year:"2023",since:"2024-01-01"},{year:"0001"},{year:"9999"},{since:"9999-12-31"},{until:"0001-01-01"}];
    for(const tz of ["Asia/Tokyo","Europe/Paris","America/St_Johns","Asia/Kathmandu","Pacific/Kiritimati","Pacific/Pago_Pago"])for(const scope of scopes)for(const q of ["","日本語","missing","artist"]){
        for(const offset of [0,49,2000]){
            const params={...scope,tz,q,offset,_page_size:200};
            assert.deepEqual(listeningJournal(rows,params,true,true),listeningJournal(rows,params,true,true,false));
        }
    }
    assert.throws(()=>listeningJournal(rows,{tz:"Invalid/Zone",year:"2024",q:"missing"},true,true));
    const extremes=[{...rows[0],ts:"9999-12-31T23:59:59.999Z"},...rows,{...rows.at(-1),ts:"0001-01-01T00:00:00.000Z"}];
    for(const p of [{tz:"Asia/Tokyo",year:"9999",q:"missing"},{tz:"America/St_Johns",year:"0001"},{tz:"Europe/Paris",since:"2024-01-01"}])assert.deepEqual(listeningJournal(extremes,p,true,true),listeningJournal(extremes,p,true,false));
});


test("musical era track ownership preserves exact metadata, sums, ties and sparse gaps",()=>{
    const rows=[];
    for(let m=0;m<9;m++){
        if(m===5)continue;
        const n=m===2?12:100;
        for(let i=0;i<n;i++){
            const artist=m<4?"A":"B";
            rows.push({ts:new Date(Date.UTC(2024,m,1+i%7,0,i)).toISOString(),title:"Title "+m+" "+i,artist:i%19===0?null:artist,uri:"spotify:track:"+(i%3===0?i%11:m+"-"+i),ms:i%17===0?0:1000+i%3});
        }
    }
    // Shuffle month arrival order without changing each month's internal order.
    const unordered=[...rows.filter(r=>r.ts.slice(5,7)==="04"),...rows.filter(r=>r.ts.slice(5,7)!=="04")];
    const before=JSON.stringify(unordered);
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris"])for(const mode of ["eras","dna"])for(const type of [undefined,"transitions","drift","persistent","movement"])for(const offset of [0,1,100]){
        const p={tz,mode,type,offset};
        assert.deepEqual(musicalProfile(unordered,p),musicalProfile(unordered,p,false));
    }
    const eras=musicalProfile(unordered,{mode:"eras"});
    assert.ok(eras.era_count>=3);assert.ok(eras.sparse_months>=1);assert.ok(eras.rows.some(r=>r.tracks.length===5));
    assert.equal(JSON.stringify(unordered),before);
    assert.deepEqual(musicalProfile(unordered),musicalProfile(unordered));
});


test("direct calendar counter references preserve complete stats and floating addition order",()=>{
    const start=Date.UTC(2023,11,29),rows=Array.from({length:1900},(_,i)=>({ts:new Date(start+i*21600000).toISOString(),title:"Track "+i%23,artist:i%17?"Artist "+i%7:null,album:i%13?"Album "+i%11:null,uri:i%19?"spotify:track:"+i%23:null,ms:i%29===0?Number.MAX_SAFE_INTEGER:i%13===0?0:i%101+1,skipped:i%3===0?true:i%7===0?null:false,country:i%5?"JP":null}));
    const orders=[rows,[...rows].reverse(),[...rows.filter((_,i)=>i%3===1),...rows.filter((_,i)=>i%3!==1)]];
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","America/St_Johns","Asia/Kathmandu"])for(const source of orders){
        const ascending=source===rows;
        const global=statsForMetrics(source,[],[],[],{tz},true,true,null,null,ascending,false).ms;
        for(const scope of [{},{year:"2024"},{since:"2024-03-30",until:"2024-04-02"},{year:"2025",until:"2024-12-31"},{until:"2024-01-01"}])for(const summary of [null,global]){
            const args=[source,[],[],[],{tz,...scope},true,true,null,summary,ascending];
            assert.deepEqual(statsForMetrics(...args,true),statsForMetrics(...args,false));
        }
    }
    const zero=rows.map(r=>({...r,ms:0}));
    assert.deepEqual(statsForMetrics(zero,[],[],[],{tz:"UTC"},true,true,null,null,true,true),statsForMetrics(zero,[],[],[],{tz:"UTC"},true,true,null,null,true,false));
});


test("segmented packed store splits digest prefixes, preserves insertion order and replaces in place",()=>{
    const actual=new CompactEventStore({segmented:true,leafLimit:64}),reference=new CompactEventStore();
    const count=65540;
    for(let i=0;i<count;i++){
        // Deliberately share 29 leading bytes to exercise repeated prefix splits.
        const id=i.toString(16).padStart(64,"0"),row={ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),title:"Track "+i,ms:i};
        actual.set(id,row);reference.set(id,row);
    }
    assert.equal(actual.size,count);assert.equal(actual.chronological,true);
    for(const i of [0,63,64,65535,65536,65539]){
        const id=i.toString(16).padStart(64,"0");
        assert.deepEqual(actual.get(id),reference.get(id));assert.equal(actual.has(id),true);
    }
    assert.equal(actual.getPacked("invalid"),undefined);
    const id="0".repeat(64),replacement={ts:"2025-01-01T00:00:00.000Z",title:"Changed",ms:2};
    actual.set(id,replacement);reference.set(id,replacement);
    assert.equal(actual.size,count);assert.equal(actual.chronological,false);
    assert.deepEqual([...actual.values()],[...reference.values()]);
    actual.clear();assert.equal(actual.size,0);assert.equal(actual.chronological,true);
    assert.equal(actual.has(id),false);
    actual.set(id,replacement);assert.equal(actual.values().next().value.title,"Changed");
});

test("segmented packed staging, deduplication, analytics and portable restore match the default store",async()=>{
    const actual=new CompactEventStore({segmented:true,leafLimit:4}),reference=new CompactEventStore();
    const source=Array.from({length:800},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+Math.floor(i/3)*1000).toISOString(),ms_played:i%17,master_metadata_track_name:"Song "+i%23,master_metadata_album_artist_name:"Artist "+i%7,spotify_track_uri:"spotify:track:"+i%23,platform:"windows"}));
    for(const rows of [source.slice(0,450),source.slice(300),source.slice(0,20),[{...source[0],ts:"2023-12-31T00:00:00Z"}]]){
        const raw=JSON.stringify(rows),a=await collectHistory(raw,actual,undefined,undefined,undefined,true,true,{compactRows:true}),b=await collectHistory(raw,reference,undefined,undefined,undefined,true,true,{compactRows:true});
        assert.equal(a.duplicates,b.duplicates);assert.equal(a.excluded,b.excluded);
        assert.deepEqual([...a.staged.keys()],[...b.staged.keys()]);
        const row=a.staged.values().next().value;
        if(a.staged.size){actual.commitStaged(a.staged);reference.commitStaged(b.staged);}
        if(row)assert.strictEqual(actual.getPacked(row.digest),row);
        assert.equal(actual.chronological,reference.chronological);
    }
    const before=[...actual.values()];
    const valid=await collectHistory(JSON.stringify([{...source[0],ts:"2025-01-01T00:00:00Z"}]),actual,undefined,undefined,undefined,true,true,{compactRows:true});
    const invalid=new Map(valid.staged);invalid.set("invalid",{});
    assert.throws(()=>actual.commitStaged(invalid),/Invalid staged event/);
    assert.deepEqual([...actual.values()],before);
    assert.deepEqual([...actual.values()],[...reference.values()]);
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris"]){
        const query={tz};
        assert.deepEqual(statsForMetrics(actual.values(),[],[],[],query,true,true),statsForMetrics(reference.values(),[],[],[],query,true,true));
        assert.deepEqual(listeningJournal(sortJournalRows([...actual.values()],actual.chronological),query,true,true),listeningJournal(sortJournalRows([...reference.values()],reference.chronological),query,true,true));
    }
    const backup=makeBackup({events:actual.values(),playlists:[],wrapped:[],albums:[],snapshots:[]});
    const restored=await validateBackup(backup,{asMap:true,eventStore:new CompactEventStore({segmented:true,leafLimit:4})});
    assert.deepEqual([...restored.events.values()].map(e=>e.toJSON()),before.map(e=>e.toJSON()));
    const dup=await collectHistory(JSON.stringify(source),restored.events,undefined,undefined,undefined,true,true,{compactRows:true});
    assert.equal(dup.duplicates,source.length);assert.equal(dup.staged.size,0);
});


test("normalized Paris clock reuses only verified hours and preserves DST, date boundaries and fallback",()=>{
    const stamps=[];
    for(let year=1970;year<=2026;year++){
        for(const month of [0,2,3,8,9,11]){
            const days=month===0?[1]:month===11?[31]:[1,24,25,26,27,28,29,30,31];
            for(const day of days)for(const h of [0,1,2,3,21,22,23])for(const offset of [0,1234,1800000,3599999]){
                const ts=new Date(Date.UTC(year,month,day,h)+offset).toISOString();stamps.push(ts);
            }
        }
    }
    stamps.push("1900-01-01T00:00:00.000Z","1969-12-31T23:59:59.999Z","2027-01-01T00:00:00.000Z","2099-03-29T01:30:00.000Z");
    for(const withHour of [false,true]){
        const reference=localClock("Europe/Paris",withHour,false);
        for(const rows of [stamps,[...stamps].reverse(),stamps.filter((_,i)=>i%7===0)]){
            const optimized=localClock("Europe/Paris",withHour,true);
            for(const ts of rows)assert.equal(optimized(ts),reference(ts),ts);
        }
    }
});


test("insights hot aggregate reuse preserves scoped repeats, calendar boundaries and metadata",()=>{
    const start=Date.UTC(2023,11,29),rows=Array.from({length:2400},(_,i)=>({ts:new Date(start+Math.floor(i/3)*21600000).toISOString(),title:"Track "+i%31,artist:i%17?"Artist "+i%7:null,album:"Album "+i%13,uri:i%19?"spotify:track:"+i%31:null,ms:i%29===0?Number.MAX_SAFE_INTEGER:i%13===0?0:i%101+1,skipped:i%3===0?true:i%7===0?null:false,shuffle:i%5===0?true:i%7===0?false:null,platform:["android","windows","ios",null,"other"][i%5]}));
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","America/St_Johns","Asia/Kathmandu"])for(const source of [rows,[...rows].reverse(),[...rows.filter((_,i)=>i%3===1),...rows.filter((_,i)=>i%3!==1)]]){
        for(const scope of [{},{year:"2024"},{since:"2024-03-30",until:"2024-04-02"},{year:"2025",until:"2024-12-31"},{until:"2024-01-01"}]){
            const params={tz,...scope};assert.deepEqual(listeningInsights(source,params,true),listeningInsights(source,params,false));
        }
    }
    const repeated=[{ts:"2023-12-31T00:00:00.000Z",uri:"spotify:track:1",title:"Old",artist:"A",ms:1000},{ts:"2024-01-01T00:00:00.000Z",uri:"spotify:track:1",title:"New",artist:"B",ms:2000}];
    const v=listeningInsights(repeated,{year:"2024"});
    assert.equal(v.repeat_events,1);assert.equal(v.mean_repeat_gap_ms,86400000);assert.equal(v.months[0].discoveries,0);assert.equal(v.most_replayed[0].name,"New");
    assert.deepEqual(listeningInsights([],{}),listeningInsights([],{},false));
});


test("columnar event blocks preserve all portable fields, exact timestamps, identities and insertion order",()=>{
    const actual=new CompactEventStore({columnar:true,leafLimit:64}),reference=new CompactEventStore({segmented:true,leafLimit:64});
    for(let i=0;i<65540;i++){
        const id=i.toString(16).padStart(64,"0"),row={ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),uri:i%7?"spotify:track:"+i%23:null,title:"日本語 "+i%23,artist:i%11?"Artist "+i%13:null,album:i%5?"Album "+i%17:null,ms:i%29===0?Number.MAX_SAFE_INTEGER:i,skipped:i%3===0?true:i%7===0?null:false,shuffle:i%3===0?1:i%7===0?undefined:0,country:i%5?"JP":null,platform:i%13?"windows":null};
        actual.set(id,row);reference.set(id,row);
    }
    assert.equal(actual.size,reference.size);assert.equal(actual.chronological,true);
    for(const i of [0,63,64,65535,65536,65539]){
        const id=i.toString(16).padStart(64,"0");
        assert.deepEqual(actual.get(id).toJSON(),reference.get(id).toJSON());assert.equal(actual.has(id),true);
    }
    const id="0".repeat(64);
    actual.get(id).platform="android";reference.get(id).platform="android";
    assert.deepEqual(actual.get(id).toJSON(),reference.get(id).toJSON());
    const replacement={ts:"2025-01-01",title:"Changed",ms:undefined,skipped:-0,shuffle:null};
    actual.set(id,replacement);reference.set(id,replacement);
    assert.equal(actual.chronological,false);assert.equal(actual.size,reference.size);
    const it=reference.values();for(const e of actual.values())assert.deepEqual(e.toJSON(),it.next().value.toJSON());
    assert.equal(it.next().done,true);
    actual.clear();assert.equal(actual.size,0);assert.equal(actual.chronological,true);assert.equal(actual.has(id),false);
    actual.set(id,replacement);assert.deepEqual(actual.get(id).toJSON(),reference.get(id).toJSON());
});

test("columnar staged import, platform enrichment, stats, journal and portable backup match default store",async()=>{
    const actual=new CompactEventStore({columnar:true,leafLimit:4}),reference=new CompactEventStore();
    const source=Array.from({length:950},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+Math.floor(i/3)*1000).toISOString(),ms_played:i%17,master_metadata_track_name:"Song "+i%23,master_metadata_album_artist_name:"Artist "+i%7,spotify_track_uri:"spotify:track:"+i%23,platform:i%5?"windows":null,skipped:i%7===0?true:i%13===0?null:false,shuffle:i%3===0?false:null}));
    for(const rows of [source.slice(0,450),source.slice(300),source.slice(0,20).map(r=>({...r,platform:"windows"})),[{...source[0],ts:"2023-12-31T00:00:00Z"}]]){
        const raw=JSON.stringify(rows),a=await collectHistory(raw,actual,undefined,undefined,undefined,true,true,{compactRows:true}),b=await collectHistory(raw,reference,undefined,undefined,undefined,true,true,{compactRows:true});
        assert.equal(a.duplicates,b.duplicates);assert.equal(a.excluded,b.excluded);assert.deepEqual([...a.staged.keys()],[...b.staged.keys()]);assert.deepEqual(a.enriched,b.enriched);
        if(a.staged.size){actual.commitStaged(a.staged);reference.commitStaged(b.staged);}
        for(const [id,p] of a.enriched)actual.getPacked(id).platform=p;
        for(const [id,p] of b.enriched)reference.getPacked(id).platform=p;
        assert.equal(actual.chronological,reference.chronological);
    }
    const expected=[...reference.values()].map(e=>e.toJSON());
    assert.deepEqual([...actual.values()].map(e=>e.toJSON()),expected);
    const valid=await collectHistory(JSON.stringify([{...source[0],ts:"2025-01-01T00:00:00Z"}]),actual,undefined,undefined,undefined,true,true,{compactRows:true});
    const invalid=new Map(valid.staged);invalid.set("invalid",{});
    assert.throws(()=>actual.commitStaged(invalid),/Invalid staged event/);
    assert.deepEqual([...actual.values()].map(e=>e.toJSON()),expected);
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris"]){
        const p={tz};
        assert.deepEqual(statsForMetrics(actual.values(),[],[],[],p,true,true),statsForMetrics(reference.values(),[],[],[],p,true,true));
        assert.deepEqual(listeningInsights(actual.values(),p),listeningInsights(reference.values(),p));
        assert.deepEqual(listeningJournal(sortJournalRows([...actual.values()],actual.chronological),p,true,true),listeningJournal(sortJournalRows([...reference.values()],reference.chronological),p,true,true));
    }
    const backup=await makeCompressedBackup({events:actual.values(),playlists:[],wrapped:[],albums:[],snapshots:[]});
    const restored=await validateBackup(backup,{asMap:true,eventStore:new CompactEventStore({columnar:true,leafLimit:4})});
    assert.deepEqual([...restored.events.values()].map(e=>e.toJSON()),expected);
    const dup=await collectHistory(JSON.stringify(source),restored.events,undefined,undefined,undefined,true,true,{compactRows:true});
    assert.equal(dup.duplicates,source.length);assert.equal(dup.staged.size,0);
});


import {analysis as researchAnalysis} from "../app/static/analytics.js";
test("trusted DEV research clocks match general results and warmed results across DST and fallbacks",async()=>{
    const timestamps=["1969-12-31T23:59:59.999Z",...Array.from({length:3600},(_,i)=>new Date(Date.UTC(2024,2,30,12)+i*30000).toISOString()),...Array.from({length:3600},(_,i)=>new Date(Date.UTC(2024,9,26,12)+i*30000).toISOString()),"2027-01-01T00:00:00.000Z"];
    const source=timestamps.map((ts,i)=>({ts,ms_played:i%13===0?0:1000+i%101,master_metadata_track_name:"Track "+i%37,master_metadata_album_artist_name:i%17?"Artist "+i%11:null,master_metadata_album_album_name:"Album "+i%13,spotify_track_uri:"spotify:track:"+i%37,skipped:i%7===0,shuffle:i%5===0?null:i%3===0,platform:i%3?"windows":"android"}));
    const raw=JSON.stringify(source),put=()=>memoryApi("import?filename=history.json",{method:"POST",body:new Blob([raw])});
    clearMemory();
    try{
        await put();
        const backup=await memoryApi("backup?format=gzip"),normalized=(await validateBackup(backup)).events;
        const queries=[{kind:"history",year:"2024"},{kind:"insights",year:"2024"},{kind:"quality"},{kind:"concentration",mode:"tracks",metric:"ms"},{kind:"musical-profile",mode:"eras"},{kind:"musical-profile",mode:"dna",type:"persistent"}];
        for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","America/St_Johns","Asia/Kathmandu"]){
            for(const q of queries){
                const p={tz,...q},expected=researchAnalysis([],normalized,p,{},false);
                assert.deepEqual(researchAnalysis([],normalized,p,{},true),expected);
                if(tz==="Asia/Tokyo"||tz==="Europe/Paris")assert.deepEqual(await memoryApi("analysis?"+new URLSearchParams(p)),expected);
            }
        }
        for(const tz of ["Asia/Tokyo","Europe/Paris"]){
            clearMemory();await memoryApi("restore",{method:"POST",body:backup});
            for(const q of queries.slice(0,4)){
                const p={tz,...q},path="analysis?"+new URLSearchParams(p),expected=researchAnalysis([],normalized,p,{},false);
                const task=createWarmTask(path,{hardwareConcurrency:8,deviceMemory:8});
                assert.ok(task,path);while(!task.step()){}task.close();
                assert.deepEqual(await memoryApi(path),expected);
            }
        }
    }finally{clearMemory();}
});


test("DEV history scopes collection inputs without changing exact playlist matches",async()=>{
    clearMemory();
    try{
        for(const name of ["A","B","C"]){
            const raw="Track URI,Track Name,Artist Name(s)\nspotify:track:"+name.toLowerCase()+","+name+",X\n";
            await memoryApi("import?filename="+name+".csv",{method:"POST",body:new Blob([raw])});
        }
        await memoryApi("import?filename=history.json",{method:"POST",body:new Blob([JSON.stringify([{ts:"2024-01-01T00:00:00Z",ms_played:1000,master_metadata_track_name:"A",master_metadata_album_artist_name:"X",spotify_track_uri:"spotify:track:a"}])])});
        const snapshot=await validateBackup(await memoryApi("backup?format=gzip")),id=String(snapshot.playlists[0].id);
        for(const selected of ["",id,"0"+id,"999999"]){
            const p={kind:"history",tz:"UTC",id:selected};
            assert.deepEqual(await memoryApi("analysis?"+new URLSearchParams(p)),researchAnalysis(snapshot.playlists,snapshot.events,p,{},false));
        }
    }finally{clearMemory();}
});


test("annual ranking scoped aggregates preserve global metadata, coverage, detail and every selected year",()=>{
    const events=Array.from({length:7200},(_,i)=>({ts:new Date(Date.UTC(2014+Math.floor(i/600),0,1)+i%600*43200000).toISOString(),uri:i%17?"spotify:track:"+i%157:null,title:i<600?"A old "+i%157:"Z new "+i%157,artist:i%13?"Artist "+i%47:null,album:i%11?"Album "+i%31:null,ms:i%19===0?0:i%103+1}));
    for(const source of [events,[...events].reverse()])for(const tz of ["UTC","Asia/Tokyo","Europe/Paris"])for(const type of ["artists","tracks","albums"]){
        for(const scope of [{from_year:"2019",to_year:"2021"},{from_year:"2022"},{to_year:"2016"},{from_year:"2028",to_year:"2029"},{}]){
            const p={type,tz,...scope,scope:"all",limit:10,offset:12,sort:"returns",metric:"plays"};
            assert.deepEqual(annualRankingHistory(source,p,true),annualRankingHistory(source,p,false));
        }
    }
    for(const p of [{type:"tracks",entity:"spotify:track:2",from_year:"2022",to_year:"2023"},{kind:"multi-artists",type:"artists",selected:'["Artist 1","Artist 2","Unknown artist"]',from_year:"2020",to_year:"2021"},{type:"tracks",q:"A old",from_year:"2021",to_year:"2023"}]){
        assert.deepEqual(annualRankingHistory(events,p,true),annualRankingHistory(events,p,false));
    }
    for(const p of [{from_year:"bad"},{from_year:"2025",to_year:"2020"},{from_year:"1900",to_year:"2020"}]){
        assert.throws(()=>annualRankingHistory(events,p,true));assert.throws(()=>annualRankingHistory(events,p,false));
        assert.deepEqual(annualRankingHistory([],p,true),annualRankingHistory([],p,false));
    }
});


import {stableBestRows} from "../app/static/best-rows.js";
test("stable bounded rankings match native stable sort even at cutoff ties",()=>{
    const rows=Array.from({length:12000},(_,i)=>({id:i,ms:(i*37)%7,name:["B","A","日本語","A"][i%4]}));
    for(const source of [rows,[...rows].reverse(),rows.slice(0,17),[]]){
        for(const cmp of [(a,b)=>b.ms-a.ms,(a,b)=>b.ms-a.ms||a.name.localeCompare(b.name),()=>0]){
            for(const limit of [0,1,5,25,100,12001]){
                assert.deepEqual(stableBestRows(source.values(),cmp,limit),[...source].sort(cmp).slice(0,limit));
            }
        }
    }
    assert.throws(()=>stableBestRows(rows,()=>0,-1));
});
test("fixed research lists preserve first-observed order at equal scores",()=>{
    const events=Array.from({length:180},(_,i)=>({ts:new Date(Date.UTC(2024,0,1)+i*1000).toISOString(),title:"Same",artist:"X",album:"Same",uri:"spotify:track:"+i,ms:1000}));
    const history=historyAnalysis(events,[],{tz:"UTC"}),entity=entityAnalysis(events,{type:"artists",entity:"X"}),insights=listeningInsights(events),summary=recap(events,{start_a:"2024-01-01",end_a:"2024-01-01"});
    assert.deepEqual(history.replayed,historyAnalysis(events.slice(0,100),[],{tz:"UTC"}).replayed);
    assert.deepEqual(entity.top_tracks,entityAnalysis(events.slice(0,30),{type:"artists",entity:"X"}).top_tracks);
    assert.deepEqual(insights.most_replayed,listeningInsights(events.slice(0,25)).most_replayed);
    assert.deepEqual(summary.tracks,recap(events.slice(0,5),{start_a:"2024-01-01",end_a:"2024-01-01"}).tracks);
});


test("DNA only constructs demanded lists without changing summary, persistence or movement",()=>{
    const rows=Array.from({length:10800},(_,i)=>({ts:new Date(Date.UTC(2018+Math.floor(i/1800),Math.floor(i%1800/150),1)+i%150*21600000).toISOString(),uri:i%11?"spotify:track:"+i%431:null,title:"Track "+i%431,artist:i%13?"Artist "+(i%121+Math.floor(i/3600)*50):null,ms:i%19===0?0:i%123+1}));
    const gap=rows.filter(e=>!e.ts.startsWith("2021"));
    for(const source of [rows,[...rows].reverse(),gap,rows.slice(0,10),[]])for(const tz of ["UTC","Asia/Tokyo","Europe/Paris"])for(const type of ["","persistent","movement","other"]){
        for(const offset of [0,50,500]){
            const p={mode:"dna",type,tz,offset};
            assert.deepEqual(musicalProfile(source,p,true,true,true),musicalProfile(source,p,true,true,false));
        }
    }
});


import {rankedResearchPage} from "../app/static/research-paging.js";
test("bounded research pages preserve exact totals, stable ties and deep fallback",()=>{
    const rows=Array.from({length:6000},(_,i)=>({i,score:i%7}));
    for(const offset of [0,50,150,3999,4096,5990,99999,-1,Infinity])for(const size of [50,200]){
        const p={offset,_page_size:size},cmp=(a,b)=>b.score-a.score;
        assert.deepEqual(rankedResearchPage(rows.values(),cmp,p,true),rankedResearchPage(rows.values(),cmp,p,false));
    }
});
test("collection and archaeology bounded candidate pages preserve all summaries",()=>{
    const rows=Array.from({length:6500},(_,i)=>({ts:new Date(Date.UTC(2019,0,1)+i*86400000).toISOString(),uri:"spotify:track:"+i%5100,title:"Track "+i%5100,artist:"Artist "+i%17,ms:i%11===0?0:1000+i%7}));
    const p=[{id:1,name:"Collection",tracks:rows.slice(0,4200).map((r,i)=>({...r,added:r.ts,position:i}))}];
    for(const offset of [0,50,150,4100,9999])for(const mode of ["outside","matched","unobserved"]){
        const q={mode,offset,_page_size:200};
        assert.deepEqual(collectionListening(p,rows,q,true),collectionListening(p,rows,q,false));
    }
    for(const offset of [0,50,150,4100,9999])for(const mode of ["inactive","rediscovered"])for(const type of ["artists","tracks"]){
        const q={mode,type,offset,limit:90,_page_size:200};
        assert.deepEqual(archaeology(rows,q,true),archaeology(rows,q,false));
    }
});


test("bulk local journal interior counts and pages match the per-row scan",()=>{
    const rows=Array.from({length:20000},(_,i)=>({id:String(i),ts:new Date(Date.UTC(2023,11,28)+i*1800000).toISOString(),title:"Song "+i,artist:"Artist",album:"Album",ms:1000})).reverse();
    for(const tz of ["Asia/Tokyo","Europe/Paris","Pacific/Kiritimati","Pacific/Pago_Pago","America/St_Johns"]){
        for(const period of [{year:"2024"},{since:"2024-03-31"},{until:"2024-10-27"},{since:"2024-03-31",until:"2024-03-31"},{since:"2024-03-30",until:"2024-04-01"},{year:"2024",since:"2025-01-01"},{year:"1999"}]){
            for(const offset of [0,25,50,199,5000,19999,Infinity]){
                const p={tz,...period,offset,_page_size:200};
                assert.deepEqual(listeningJournal(rows,p,true,true,true,true),listeningJournal(rows,p,true,true,true,false));
            }
        }
    }
});


test("collection summaries retain only necessary outside history metadata",()=>{
    const rows=Array.from({length:12000},(_,i)=>({ts:new Date(Date.UTC(2020,0,1)+i*86400000).toISOString(),uri:i%7?"spotify:track:"+i%9100:null,title:"Track "+i%9100,artist:"Artist "+i%31,ms:i%11===0?0:1000+i%7}));
    const p=[{id:1,name:"Collection",tracks:rows.slice(0,200).map(r=>({...r,added:r.ts}))}];
    for(const source of [rows,[...rows].reverse()])for(const playlists of [p,[]])for(const mode of ["unobserved","matched","outside"])for(const q of ["","track 1"]){
        const params={mode,q,offset:50,_page_size:200};
        assert.deepEqual(collectionListening(playlists,source,params,true,true),collectionListening(playlists,source,params,true,false));
    }
});
test("annual ranking bounded summary pages and artist options match full stable sort",()=>{
    const rows=Array.from({length:9000},(_,i)=>({ts:new Date(Date.UTC(2019+Math.floor(i/3000),0,1)+i%3000*600000).toISOString(),uri:"spotify:track:"+i%5100,title:"Track "+i%5100,artist:"Artist "+i%500,album:"Album "+i%30,ms:i%19===0?0:i%37+1}));
    for(const sort of ["best","years","streak","returns","recent","share","name"])for(const offset of [0,24,100,25.5,4000,4100,9000,Infinity]){
        const p={type:"tracks",scope:"all",sort,offset,entity:"spotify:track:5",from_year:"2019",to_year:"2021"};
        assert.deepEqual(annualRankingHistory(rows,p,true,true),annualRankingHistory(rows,p,true,false));
    }
    for(const q of ["","artist 1","missing"]){
        const p={kind:"multi-artists",type:"artists",q,selected:'["Artist 5","Artist 4"]'};
        assert.deepEqual(annualRankingHistory(rows,p,true,true),annualRankingHistory(rows,p,true,false));
    }
});


test("bounded search scoring and lazy collection maps preserve exact result and detail",()=>{
    const make=i=>({uri:i%31?"spotify:track:"+i:null,title:i%7?"Été song "+i:"Song",artist:i%19?"Artist "+i%200:null,album:i%11?"Album "+i%100:null,ms:i%13+1});
    const rows=Array.from({length:7000},(_,i)=>make(i));
    const playlists=[{id:1,name:"Mix",tracks:rows.slice(0,100)},{id:2,name:"Mix 2",tracks:rows.slice(80,180)}];
    const small=rows.slice(0,600);
    for(const type of ["all","tracks","artists","albums","playlists"])for(const q of ["","song","été","missing"])for(const offset of [0,25,Infinity]){
        for(const entity of ["",JSON.stringify(["tracks","spotify:track:5"]),JSON.stringify(["artists","Artist 5"])]){
            const params={type,q,offset,entity};
            assert.deepEqual(archiveSearch(playlists,small,params,true),archiveSearch(playlists,small,params,false));
        }
    }
    for(const offset of [0,4070,4096,6990,Infinity]){
        const params={q:"song",type:"tracks",offset,entity:JSON.stringify(["tracks","spotify:track:5000"])};
        assert.deepEqual(archiveSearch(playlists,rows,params,true),archiveSearch(playlists,rows,params,false));
    }
});


test("compact snapshot version summaries preserve duplicate occurrence counts, order and selected comparison",()=>{
    let seed=129;
    const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/4294967296*n);};
    const pool=Array.from({length:50},(_,i)=>({uri:i%3?"spotify:track:"+i:null,title:'音楽 "'+i,artist:i%7?"A":null}));
    for(let i=0;i<500;i++){
        const versions=Array.from({length:rand(12)},(_,j)=>({version:j+1,observed_at:null,tracks:Array.from({length:rand(100)},()=>pool[rand(pool.length)])}));
        for(const mode of ["added","removed","reordered","shared"]){
            const p={mode,q:i%2?"音楽":"",offset:i%3?0:100};
            if(versions.length&&i%2){p.a=String(versions.at(-1).version);p.b="1";}
            assert.deepEqual(snapshotView(versions,p,true),snapshotView(versions,p,false));
        }
    }
});


test("snapshot internal page blocks project exactly to public pages",()=>{
    const tracks=Array.from({length:700},(_,i)=>({uri:"spotify:track:"+i,title:"Track "+i,artist:"A"}));
    const versions=[{version:1,tracks},{version:2,tracks:[...tracks.slice(1),tracks[0]]}];
    for(const mode of ["shared","added","removed","reordered","retained","absent","returned"]){
        const retention=["retained","absent","returned"].includes(mode),size=retention?50:100;
        const blockSize=size*4;
        for(const start of [0,blockSize]){
            const p={mode,q:"Track",offset:start};
            const block=snapshotView(versions,p,true,blockSize);
            for(let i=0;i<4;i++){
                const offset=start+i*size;
                const source=retention?block:block.comparison;
                const page={...source,offset,page_size:size,rows:source.rows.slice(i*size,(i+1)*size)};
                assert.deepEqual(retention?page:{...block,comparison:page},snapshotView(versions,{...p,offset}));
            }
        }
    }
});


test("ranking comparison scopes identities to active local days without changing coverage",()=>{
    const start=Date.UTC(2023,11,28),names=["A","é","e\u0301","😀","日本語","\ue000",null];
    const events=Array.from({length:1600},(_,i)=>({
        ts:new Date(start+i*3600000).toISOString(),ms:i%13===0?0:i%43+1,
        title:"Track "+i%31,artist:names[i%names.length],album:i%11===0?null:"Album "+i%17,
        uri:i%7===0?null:"spotify:track:"+i%53
    }));
    const windows=[
        ["2023-12-30","2024-01-01","2024-02-01","2024-02-03"],
        ["2024-01-01","2024-02-15","2024-01-03","2024-02-01"],
        ["2024-01-01","2024-01-01","2024-01-01","2024-01-01"],
        ["2030-01-01","2030-01-02","2031-01-01","2031-01-02"]
    ];
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","America/St_Johns"])
        for(const type of ["artists","tracks","albums"])
            for(const metric of ["ms","plays"])
                for(const [start_a,end_a,start_b,end_b] of windows){
                    const p={tz,type,metric,start_a,end_a,start_b,end_b,limit:10};
                    for(const rows of [events,events.slice().reverse(),events.filter((_,i)=>i%2===0).concat(events.filter((_,i)=>i%2===1)),[]])
                        assert.deepEqual(rankingComparison(rows,p),rankingComparison(rows,p,false));
                }
    const p={start_a:"2024-01-01",end_a:"2024-01-01",start_b:"2024-01-01",end_b:"2024-01-01"};
    const zero=[{ts:"2023-12-01T00:00:00.000Z",ms:0},{ts:"2025-01-01T00:00:00.000Z",ms:0}];
    const result=rankingComparison(zero,p);
    assert.equal(result.coverage_start,"2023-12-01");assert.equal(result.coverage_end,"2025-01-01");
    assert.equal(result.comparable,false);
});


test("ordered Insights releases only immutable months, including legacy offsets and sparse boundaries",()=>{
    const rows=[];
    for(let month=0;month<12;month++)for(let i=0;i<100;i++){
        const ts=new Date(Date.UTC(2024,month,1)+i*2000000).toISOString();
        rows.push({ts,uri:i%7?"spotify:track:"+(i%40):null,title:"Track "+i%40,artist:i%11?"Artist "+i%13:null,
                   ms:i%9?i%10+100:0,shuffle:i%2,platform:"android"});
    }
    for(const ts of ["2024-03-01T00:01:00.000+23:30","2024-03-01T00:05:00.000-23:30",
                     "2024-03-02T00:01:00.000+23:30","2024-03-03T00:00:00.000+23:30",
                     "2024-03-31T00:59:59.999Z","2024-03-31T01:00:00.000Z",
                     "2024-10-27T00:59:59.999Z","2024-10-27T01:00:00.000Z",
                     "2035-01-01T00:30:00.000Z"]){
        rows.push({ts,uri:"spotify:track:extra",title:"Extra",artist:"Rare",ms:7});
    }
    rows.sort((a,b)=>a.ts<b.ts?-1:a.ts>b.ts?1:0);
    function run(params,stream){
        const reducer=insightsReducer(params,true,true,stream);
        reducer.next();for(const e of rows)reducer.next(e);return reducer.next(null).value;
    }
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","Pacific/Kiritimati","Pacific/Pago_Pago","America/St_Johns"]){
        for(const params of [{tz},{tz,since:"2024-03-01",until:"2024-10-31"}]){
            assert.deepEqual(run(params,true),run(params,false));
        }
    }
});


test("ordered annual research releases only immutable years and retains extreme year keys",()=>{
    const rows=[];
    for(let year=2015;year<=2026;year++)for(let i=0;i<80;i++){
        rows.push({ts:new Date(Date.UTC(year,0,1)+i*30000000).toISOString(),
                   uri:i%7?"spotify:track:"+i%40:null,title:"Track "+i%40,artist:i%11?"Artist "+i%13:null,
                   ms:i%9?i%10+100:0});
    }
    for(const ts of ["1000-12-31T23:30:00.000Z","1969-12-31T23:30:00.000Z",
                     "2020-01-01T00:01:00.000+23:30","2020-01-01T00:05:00.000-23:30",
                     "2020-01-02T00:01:00.000+23:30","2020-01-03T00:00:00.000+23:30",
                     "9999-12-31T23:30:00.000Z"]){
        rows.push({ts,uri:"spotify:track:extra",title:"Extra",artist:"Rare",ms:7});
    }
    rows.sort((a,b)=>a.ts<b.ts?-1:a.ts>b.ts?1:0);
    function run(reducer){reducer.next();for(const e of rows)reducer.next(e);return reducer.next(null).value;}
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","Pacific/Kiritimati","Pacific/Pago_Pago","America/St_Johns"]){
        for(const mode of ["tracks","artists"]){
            for(const metric of ["ms","plays"]){
                const p={tz,mode,metric};
                assert.deepEqual(run(concentrationReducer(p,true,true)),run(concentrationReducer(p,true,false)));
            }
            for(const type of ["annual","cohorts"]){
                const p={tz,mode,type};
                assert.deepEqual(run(lifecycleReducer(p,true,true)),run(lifecycleReducer(p,true,false)));
            }
        }
        for(const p of [{tz},{tz,year:"2020",since:"2018-01-01",until:"2025-01-01"}]){
            assert.deepEqual(run(historyReducer([],p,true,true)),run(historyReducer([],p,true,false)));
        }
    }
});


test("packed annual ranking counters preserve exact ranking, metadata, search and timelines",()=>{
    const events=[];
    for(let year=2016;year<=2026;year++){
        if(year===2020)continue;
        for(let i=0;i<240;i++){
            const id=i%53;
            events.push({ts:new Date(Date.UTC(year,0,1)+i*1800000).toISOString(),
                         uri:i%11?"spotify:track:"+id:null,title:i%3?"Track "+id:"🎵 "+id,
                         artist:i%7?"Artist "+i%17:null,album:i%5?"Album "+i%13:null,
                         ms:i%19===0?0:i%3===0?Number.MAX_SAFE_INTEGER:1000+i%7});
        }
    }
    events.reverse(); // ranking reducer does not require chronological input
    function run(params,packed,scoped=true,bounded=true){
        const reducer=annualRankingReducer(params,scoped,bounded,true,packed);
        reducer.next();for(const event of events)reducer.next(event);return reducer.next(null).value;
    }
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris"]){
        for(const type of ["tracks","artists","albums"]){
            for(const metric of ["ms","plays"]){
                const common={kind:"ranking-history",tz,type,metric,limit:10,from_year:2018,to_year:2025};
                const entity=type==="tracks"?"spotify:track:1":type==="artists"?"Artist 1":JSON.stringify(["Artist 1","Album 1"]);
                for(const variant of [{scope:"top"},{scope:"all",entity,q:"Artist",offset:10},{scope:"all",sort:"returns"},{scope:"all",sort:"share"}]){
                    const p={...common,...variant};
                    assert.deepEqual(run(p,true),run(p,false));
                }
                assert.deepEqual(run(common,true,false,false),run(common,false,false,false));
            }
        }
        const multi={kind:"multi-artists",type:"artists",tz,selected:JSON.stringify(["Artist 1","Artist 2","Missing"]),q:"Artist",limit:10};
        assert.deepEqual(run(multi,true),run(multi,false));
    }
});


test("search rejects nonmatches before constructing identities without changing detail or ranking",()=>{
    const events=[];
    for(let i=0;i<600;i++){
        events.push({uri:i%7?"spotify:track:"+i%83:null,title:i%13?"Été_"+i%83:"曲 🎵",
                     artist:i%11?"Artist "+i%17:null,album:i%5?"Album "+i%23:null,
                     ms:i%19?1000+i%5:0,artwork:i%3?"https://i.scdn.co/image/abc123":null});
    }
    events.push({uri:null,title:"a\u0000b",artist:"c",album:"x",ms:7},{uri:null,title:"a",artist:"b\u0000c",album:"x",ms:9});
    const playlists=[{id:1,name:"Été_2024",tracks:events.slice(0,80)},{id:2,name:"曲",display_name:"Custom",tracks:events.slice(30,110)}];
    for(const type of ["all","artists","tracks","albums","playlists"]){
        for(const q of ["ete","Artist 1","曲","album 2","no match","a b",""]){
            for(const offset of [0,25,4100]){
                const p={type,q,offset};
                assert.deepEqual(archiveSearch(playlists,events,p,true,true),archiveSearch(playlists,events,p,true,false));
            }
        }
    }
    const selected=JSON.stringify(["tracks","spotify:track:1"]);
    for(const entity of [selected,'[ "tracks", "spotify:track:1" ]','{"0":"tracks"}',"invalid"]){
        for(const type of ["all","albums","playlists"]){
            const p={type,q:"not found",entity};
            assert.deepEqual(archiveSearch(playlists,events,p,true,true),archiveSearch(playlists,events,p,true,false));
        }
    }
});


test("ordered DNA closes completed years without changing reference results",()=>{
    const rows=[];
    for(let i=0;i<30000;i++){
        const y=1969+Math.floor(i/500),d=i%500;
        rows.push({ts:new Date(Date.UTC(y,d%12,1+Math.floor(d/12)%27,d%24)).toISOString(),uri:i%17===0?null:"spotify:track:"+i%333,title:"T"+i%333,artist:i%13===0?null:"A"+i%87,ms:i%19===0?0:1000+i%500});
    }
    rows.sort((a,b)=>a.ts.localeCompare(b.ts));
    const run=(p,ordered,normalized=true)=>{const g=profileReducer(p,true,normalized,true,ordered);g.next();for(const row of rows)g.next(row);return g.next(null).value;};
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","Pacific/Kiritimati","America/Adak"])for(const type of ["profiles","persistent","movement"])for(const offset of [0,49,199]){
        const p={mode:"dna",type,tz,offset};assert.deepEqual(run(p,true),run(p,false));
    }
});


test("ordered era accumulator preserves segmentation, transitions, drift and representative tracks",()=>{
    const rows=[];
    for(let i=0;i<24000;i++){
        const y=1970+Math.floor(i/600),d=i%600;
        rows.push({ts:new Date(Date.UTC(y,d%12,1+Math.floor(d/12)%27,d%24)).toISOString(),uri:i%17?"spotify:track:"+i%333:null,title:"T"+i%333,artist:i%13?"A"+i%87:null,ms:i%19?1000+i%500:0});
    }
    rows.sort((a,b)=>a.ts<b.ts?-1:a.ts>b.ts?1:0);
    function run(p,stream,reuse,demanded){const g=profileReducer(p,reuse,true,demanded,stream);g.next();for(const e of rows)g.next(e);return g.next(null).value;}
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","Pacific/Kiritimati","America/Adak"])for(const type of ["eras","transitions","drift"])for(const offset of [0,49,199])for(const reuse of [true,false]){
        const p={mode:"eras",tz,type,offset};assert.deepEqual(run(p,true,reuse,true),run(p,false,reuse,false));
    }
});


test("sealed annual ranking years preserve late metadata and exact timelines",()=>{
    const rows=[];
    for(let year=1970;year<=1995;year++)for(let i=0;i<500;i++){
        const id=(i*17+year)%183;
        rows.push({ts:new Date(Date.UTC(year,0,1)+i*3600000).toISOString(),uri:i%13?"spotify:track:"+id:null,title:(year===1995?"A":"Z")+id,artist:i%7?"Artist "+(id+year)%53:null,album:i%5?"Album "+id%27:null,ms:i%19?(i%23===0?Number.MAX_SAFE_INTEGER:1000+i%17):0});
    }
    for(let year=1980;year<1990;year++)for(const suffix of ["01-01T00:01:00+23:30","01-01T00:05:00-23:30","01-02T00:01:00+23:30","01-03T00:00:00+23:30"]){
        rows.push({ts:year+"-"+suffix,uri:"spotify:track:0",title:"Boundary",artist:"Artist 1",album:"Album 1",ms:500});
    }
    rows.sort((a,b)=>a.ts<b.ts?-1:a.ts>b.ts?1:0);
    function run(p,seal){const g=annualRankingReducer(p,true,true,true,true,seal);g.next();for(const e of rows)g.next(e);return g.next(null).value;}
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris","Pacific/Kiritimati","America/Adak"]){
        for(const type of ["artists","tracks","albums"])for(const metric of ["ms","plays"])for(const opts of [{},{scope:"all"},{q:"artist 1"},{entity:type==="tracks"?"spotify:track:0":"Artist 1"},{from_year:"1975",to_year:"1986",offset:25,sort:"returns"}]){
            const p={kind:"ranking-history",tz,type,metric,limit:10,...opts};assert.deepEqual(run(p,true),run(p,false));
        }
        for(const q of ["","Artist 1"]){const p={kind:"multi-artists",tz,type:"artists",selected:JSON.stringify(["Artist 1","Artist 2","Missing"]),q,limit:10};assert.deepEqual(run(p,true),run(p,false));}
    }
});


// A delayed foreground indicator cannot be dismissed by a superseded request.
test("loading controller delays fast views and ignores stale completion", async()=>{
    const {createLoadingController}=await import("../app/static/loading.js");
    const calls=[],pending=new Map();let next=0;
    const controller=createLoadingController({show:()=>calls.push("show"),hide:()=>calls.push("hide"),busy:value=>calls.push(value),schedule:(fn,delay)=>{assert.equal(delay,160);pending.set(++next,fn);return next;},cancel:id=>pending.delete(id)});
    controller.start(1);const stale=pending.get(1);controller.finish(1);stale();
    assert.deepEqual(calls,[true,"hide",false]);assert.equal(pending.size,0);
    calls.length=0;
    controller.start(2);const old=pending.get(2);controller.start(3);old();controller.finish(2);
    assert.deepEqual(calls,[true,true]);assert.equal(pending.size,1);
    const current=pending.get(3);pending.delete(3);current();controller.start(4);controller.finish(3);
    assert.deepEqual(calls,[true,true,"show",true]);assert.equal(pending.size,0);
    controller.finish(4);assert.deepEqual(calls,[true,true,"show",true,"hide",false]);
});


// Profile sums and representative metadata must follow observed timestamps,
// not the arbitrary file/member import order.
test("musical profiles use chronological metadata and exact sums for unordered archives", async()=>{
    const rows=Array.from({length:120},(_,i)=>({ts:new Date(Date.UTC(2024,Math.floor(i/60),1+Math.floor(i%60/20),0,i%20)).toISOString(),uri:"spotify:track:"+i%6,title:(i<30?"Old ":"New ")+i%6,artist:"Artist "+i%5,ms:1001+i*37}));
    const reverse=[...rows].reverse();
    for(const tz of ["UTC","Asia/Tokyo","Europe/Paris"])for(const [mode,type] of [["eras","eras"],["eras","transitions"],["eras","drift"],["dna","years"],["dna","persistent"],["dna","movement"]]){
        const p={mode,type,tz};assert.deepEqual(musicalProfile(reverse,p),musicalProfile(rows,p));
    }
    clearMemory();
    try{
        const raw=JSON.stringify(reverse.map(e=>({ts:e.ts,spotify_track_uri:e.uri,master_metadata_track_name:e.title,master_metadata_album_artist_name:e.artist,ms_played:e.ms})));
        assert.equal((await memoryApi("import?filename=history.json",{method:"POST",body:new Blob([raw])})).plays,rows.length);
        const result=await memoryApi("analysis?kind=musical-profile&mode=eras&type=eras");
        assert.deepEqual(result,musicalProfile(rows,{mode:"eras",type:"eras"}));
    }finally{clearMemory();}
});

test("playlist comparisons retain exact identities, enriched page metadata and counts",()=>{
    const track=(i,extra={})=>({uri:`spotify:track:${i}`,title:`Track ${i}`,artist:"Artist",album:null,duration:0,...extra});
    const a={id:1,name:"A",tracks:[...Array.from({length:250},(_,i)=>track(i)),track(149,{album:"Enriched",duration:42}),{uri:null,title:"Fallback",artist:"Artist"},track(0,{uri:"spotify:episode:0"})]};
    const b={id:2,name:"B",tracks:[...Array.from({length:200},(_,i)=>track(i+100)),{uri:null,title:"Fallback",artist:"Artist"}]};
    const lists=[a,b];
    const shared=comparePlaylists(lists,{a:1,b:2,offset:49});
    assert.deepEqual([shared.a,shared.b,shared.shared,shared.only_a,shared.only_b,shared.results],[251,201,151,100,50,151]);
    assert.equal(shared.tracks.length,100);assert.equal(shared.tracks[0].album,"Enriched");assert.equal(shared.tracks[0].duration,42);
    const last=comparePlaylists(lists,{a:1,b:2,offset:150});assert.equal(last.tracks[0].title,"Fallback");
    const only=comparePlaylists(lists,{a:1,b:2,mode:"only_b",q:"Track 29"});assert.equal(only.results,10);
    assert.deepEqual(similarPlaylists(lists,{id:1}),[{id:2,name:"B",display_name:null,a:251,b:201,shared:151,only_a:100,only_b:50,similarity:151/301}]);
});

test("collection reducers enrich immutable tracks without materializing unused ISRC groups",()=>{
    const track=(i,extra={})=>Object.freeze({uri:`spotify:track:${i}`,title:`Track ${i}`,artist:"Artist",album:null,duration:0,...extra});
    const tracks=[];
    for(let i=0;i<130;i++){
        const isrc="USAAA"+String(i).padStart(7,"0");
        tracks.push(track(i*2,{isrc}),track(i*2+1,{isrc}));
    }
    const original=tracks[0];
    tracks.push(track(0,{isrc:original.isrc,album:"Enriched",duration:42,added:"2024-01-01"}));
    const a={id:1,name:"A",tracks:Object.freeze(tracks)},b={id:2,name:"B",tracks:Object.freeze([original])};
    const library=libraryAnalysis([a,b]);
    assert.equal(library.version_count,130);assert.equal(library.versions.length,100);
    assert.equal(library.versions[0].isrc,"USAAA0000000");
    assert.equal(library.versions[99].isrc,"USAAA0000099");
    assert.equal(library.versions[0].tracks[0].album,"Enriched");
    assert.equal(library.versions[0].tracks[0].duration,42);
    assert.equal(library.duration,42);assert.equal(original.album,null);assert.equal(original.duration,0);
    assert.equal(comparePlaylists([a,b],{a:1,b:2}).tracks[0].album,"Enriched");
    assert.equal(comparePlaylists([a,b],{a:1,b:2,mode:"only_b"}).results,0);
});

test("bounded library and similarity lists preserve stable cutoff ties",()=>{
    const tracks=Array.from({length:160},(_,i)=>({uri:`spotify:track:${i}`,title:`Track ${i}`,artist:`Artist ${159-i}`,album:`Album ${159-i}`,duration:1}));
    const p={id:1,name:"Origin",tracks};
    const candidates=Array.from({length:140},(_,i)=>({id:i+2,name:"Same name",tracks:[tracks[0]]}));
    const library=libraryAnalysis([p]);
    assert.deepEqual(library.credits,tracks.map(t=>({name:t.artist,count:1})).sort((a,b)=>a.name.localeCompare(b.name)).slice(0,30));
    assert.deepEqual(library.top_albums,tracks.map(t=>({name:t.album,artist:t.artist,count:1})).sort((a,b)=>a.name.localeCompare(b.name)).slice(0,30));
    assert.deepEqual(similarPlaylists([p,...candidates],{id:1}).map(r=>r.id),candidates.slice(0,100).map(r=>r.id));
});

test("alternative candidate groups preserve first observed metadata and distinct counts",()=>{
    const track=(uri,title,artist,isrc)=>Object.freeze({uri,title,artist,isrc});
    const code="USABC1234567",a=track("spotify:track:a","Café","Artist",code),b=track("spotify:track:b","Café (Live)","Artist",code),c=track("spotify:local:c","Café","Artist",code);
    const rows=[a,a,track(a.uri,"Different title","Artist",code),b,c,track("spotify:track:z","Singleton","Artist","USABC7654321"),track("spotify:episode:0","Café","Artist",code)];
    const playlists=[{id:1,name:"Synthetic",tracks:Object.freeze(rows)}];
    const result=candidates(playlists);
    assert.equal(result.identities,4);assert.equal(result.repeated_identities,1);
    assert.equal(result.isrc_groups,1);assert.equal(result.metadata_groups,1);assert.equal(result.family_groups,1);assert.equal(result.local_groups,3);
    const recording=result.rows.find(r=>r.reason==="isrc");
    assert.equal(recording.identities,3);assert.equal(recording.members.find(t=>t.id===a.uri).title,a.title);
    assert.equal(candidates(playlists,{mode:"isrc",q:"café",offset:1}).rows.length,0);
    assert.equal(candidates(playlists,{mode:"local"}).total,3);
});

test("collection research bounded pages agree with exact deep pages",()=>{
    const tracks=Array.from({length:520},(_,i)=>({uri:`spotify:track:${i}`,title:`Track ${Math.floor(i/2)}`,artist:"Artist"}));
    const playlists=[{id:1,name:"A",tracks},{id:2,name:"B",tracks}];
    for(const [fn,params] of [[genealogy,{id:"1"}],[candidates,{id:"1"}]]){
        const rows=[];
        for(let offset=0;offset<600;offset+=50)rows.push(...fn(playlists,{...params,offset}).rows);
        for(const offset of [0,50,150,175,200,500,5000])for(const size of [50,200]){
            const actual=fn(playlists,{...params,offset,_page_size:size});
            assert.deepEqual(actual.rows,rows.slice(offset,offset+size));assert.equal(actual.total,rows.length);
        }
    }
});

test("history retains discovery context before a filtered period and counts repeat entries",()=>{
    const event=(ts,uri,title,artist)=>({ts,uri,title,artist,ms:1000});
    const rows=[event("2021-12-31T23:30:00.000Z","spotify:track:a","A","X"),
        event("2022-01-01T00:30:00.000Z","spotify:track:a","A","X"),
        event("2022-01-02T00:30:00.000Z","spotify:track:a","A","X"),
        event("2022-01-03T00:30:00.000Z","spotify:track:b","B","Y")];
    const result=historyAnalysis(rows,[],{tz:"UTC",since:"2022-01-01"},true);
    assert.equal(result.plays,3);assert.equal(result.new_tracks,1);assert.equal(result.new_artists,1);
    assert.equal(result.repeated_events,1);assert.equal(result.replayed[0].first,rows[0].ts);
    assert.deepEqual(result.annual.map(x=>[x.year,x.plays]),[["2022",3]]);
    assert.deepEqual(result.discovery,[{month:"2022-01",tracks:1,artists:1}]);
    const empty=historyAnalysis(rows,[],{tz:"UTC",since:"2023-01-01"},true);
    assert.equal(empty.plays,0);assert.deepEqual(empty.annual,[]);assert.deepEqual(empty.discovery,[]);
});

test("alphabetical annual ranking pages preserve complete summaries and explicit detail",()=>{
    const events=[];
    for(const year of [2017,2018,2020,2021,2023]){
        for(let i=0;i<123;i++)if((i+year)%3!==0){
            events.push({ts:`${year}-01-01T00:00:00.000Z`,uri:`spotify:track:${i}`,title:`${i%2?"曲":"Song"} ${i%20}`,artist:`Artist ${i%5}`,album:`Album ${i%7}`,ms:i+year});
        }
    }
    events.push({ts:"2019-01-01T00:00:00.000Z",uri:"spotify:track:zero",title:"Zero",artist:"Unknown",ms:0});
    const cmp=(a,b)=>a<b?-1:a>b?1:0;
    for(const type of ["tracks","artists","albums"])for(const metric of ["ms","plays"])for(const q of ["","song","missing"]){
        const entity=type==="tracks"?"spotify:track:8":type==="artists"?"Artist 3":JSON.stringify(["Artist 3","Album 1"]);
        const p={type,metric,scope:"all",q,entity,from_year:"2017",to_year:"2023",limit:10,tz:"Asia/Tokyo"};
        const baseline=annualRankingHistory(events,{...p,sort:"best"}),all=[...baseline.rows];
        for(let offset=25;offset<baseline.total;offset+=25)all.push(...annualRankingHistory(events,{...p,sort:"best",offset}).rows);
        all.sort((a,b)=>cmp(a.name,b.name)||cmp(a.id,b.id));
        for(const offset of [0,24,50,125,5000]){
            const expected={...baseline,rows:all.slice(offset,offset+25),offset};
            for(const bounded of [true,false])assert.deepEqual(annualRankingHistory(events,{...p,sort:"name",offset},true,bounded,true),expected);
        }
    }
});


test("MVP 0 manual fixtures reconcile in the real DEV memory engine",async()=>{
    clearMemory();
    try{
        const load=async relative=>{
            const input=readFileSync(new URL("./fixtures/mvp0/"+relative,import.meta.url));
            const result=await memoryApi("import?filename="+encodeURIComponent(relative.split("/").pop()),{method:"POST",body:new Blob([input])});
            assert.deepEqual(result.warnings,[]);
            return result;
        };
        assert.equal((await load("history.json")).plays,5);
        const duplicate=await load("history.json");
        assert.equal(duplicate.plays,0);
        assert.equal(duplicate.duplicates,5);
        assert.equal((await load("initial/Acceptance.csv")).entries,2);
        const baseline=await memoryApi("stats");
        assert.deepEqual([baseline.events,baseline.positive_events,baseline.total_ms],[5,4,600000]);
        assert.deepEqual([baseline.playlists,baseline.library_tracks],[1,2]);
        assert.equal(baseline.artists[0].name,"Fixture Artist A");
        assert.equal(baseline.artists[0].ms,360000);
        assert.equal(baseline.tracks[0].name,"Long night");
        assert.equal(baseline.tracks[0].ms,240000);
        assert.equal((await memoryApi("stats?metric=plays")).artists[0].plays,3);
        for(const [tz,year,expected] of [["UTC","2024",360000],["Europe/Paris","2024",360000],["Asia/Tokyo","2024",240000],["Asia/Tokyo","2025",360000]]){
            const params=new URLSearchParams({tz,year});
            assert.equal((await memoryApi("stats?"+params)).total_ms,expected);
        }
        assert.equal((await memoryApi("playlists/1/snapshots")).versions.length,1);
        const update=await load("history-update.json");
        assert.equal(update.plays,1);
        assert.equal(update.duplicates,1);
        assert.equal((await load("history-update.json")).plays,0);
        assert.equal((await load("updated/Acceptance.csv")).entries,3);
        const snapshots=await memoryApi("playlists/1/snapshots");
        assert.equal(snapshots.versions.length,2);
        await load("updated/Acceptance.csv");
        assert.deepEqual(await memoryApi("playlists/1/snapshots"),snapshots);
        const final=await memoryApi("stats");
        assert.deepEqual([final.events,final.positive_events,final.total_ms,final.playlists,final.library_tracks],[6,5,660000,1,3]);
    }finally{clearMemory();}
    assert.equal((await memoryApi("stats")).events,0);
});

import {identityIndex,auditIdentities} from "../app/static/spotify-identities.js";
test("Spotify identity evidence is conservative, order-independent and bounded",()=>{
    const uri=k=>"spotify:track:"+String(k).repeat(22);
    const artist=k=>"spotify:artist:"+String(k).repeat(22);
    const album=k=>"spotify:album:"+String(k).repeat(22);
    const t={uri:uri(1),artist:"Linkin Park",artist_uris:artist(1),album:"Meteora",album_uri:album(1)};
    const homonym={...t,uri:uri(2),artist_uris:artist(2)};
    const conflict={...t,uri:uri(3)},other={...conflict,artist_uris:artist(3),album_uri:album(3)};
    const multiple={...t,uri:uri(4),artist_uris:artist(1)+","+artist(2)};
    const playlists=[{tracks:[t,homonym,conflict,other,multiple]}];
    const events=[{...t,ms:100},{...t,artist:"リンキン・パーク",album:"メテオラ",ms:200},
        {...homonym,ms:300},{...conflict,ms:400},{...multiple,ms:500},
        {uri:uri(5),artist:"Linkin Park",ms:600},{...t,ms:0}];
    const before=JSON.stringify({playlists,events});
    const a=auditIdentities(playlists,events);
    assert.equal(a.ms,2100);assert.equal(a.events,6);assert.equal(a.indexed_tracks,4);
    assert.equal(a.artist_ids,2);
    assert.deepEqual(a.artist_preview.map(r=>[r.id,r.ms,r.candidate_ms]),[[artist(1),300,200],[artist(2),300,0]]);
    assert.equal(a.album_ids,1);assert.equal(a.album_preview[0].ms,1100);
    assert.deepEqual(a.artist,{matching_credit:{events:2,ms:400},candidate:{events:1,ms:200},ambiguous:{events:2,ms:900},missing:{events:1,ms:600}});
    assert.deepEqual(a.album,{matching_credit:{events:3,ms:900},candidate:{events:1,ms:200},ambiguous:{events:1,ms:400},missing:{events:1,ms:600}});
    assert.deepEqual(a,auditIdentities([{tracks:[...playlists[0].tracks].reverse()}],events));
    assert.equal(JSON.stringify({playlists,events}),before);
    const index=identityIndex({maxTracks:1});index.add(t);
    assert.equal(index.resolve(t).artist,artist(1));
    assert.throws(()=>index.add(homonym),/track limit/);
    assert.throws(()=>identityIndex({maxChars:1}).add(t),/metadata limit/);
    const aliasIndex=identityIndex();aliasIndex.add(t);aliasIndex.add({...t,artist:"リンキン・パーク"});
    assert.equal(aliasIndex.resolve(t).artist,artist(1));
    assert.equal(aliasIndex.resolve(t).artistNamesDiffer,true);
});

import {buildIdentityWire,identityResolver,artistKey,albumKey} from "../app/static/identity-resolution.js";
test("verified Spotify identity resolution preserves homonyms, raw data and conservative fallbacks",()=>{
    const id=(kind,k)=>"spotify:"+kind+":"+String(k).repeat(22);
    const a=id("artist",1),b=id("artist",2),release=id("album",1),japanese="リンキン・パーク";
    const t={uri:id("track",1),artist:"Linkin Park",artist_uris:a,album:"Meteora",album_uri:release};
    const localized={...t,artist:japanese,album:"メテオラ"};
    const homonym={...t,uri:id("track",2),artist_uris:b};
    const conflict={...t,uri:id("track",3)},other={...conflict,artist_uris:b,album_uri:id("album",2)};
    const multi={...t,uri:id("track",4),artist_uris:a+";"+b};
    const unlisted={...t,uri:id("track",5)};
    const rows=[t,localized,homonym,conflict,other,multi],source=JSON.stringify(rows);
    for(const tracks of [rows,[...rows].reverse()]){
        const r=identityResolver(buildIdentityWire([{tracks}]));
        for(const e of [t,localized]){
            const resolved=r.project(e,true);
            assert.equal(artistKey(resolved),a);assert.equal(resolved.artist,"Linkin Park");assert.equal(albumKey(resolved),release);
        }
        assert.equal(artistKey(r.project(homonym,true)),b);
        for(const e of [conflict,multi,unlisted,{...t,artist:"Various Artists"}])assert.equal(r.project(e,true).artist_id,undefined);
        assert.equal(r.project(conflict,true).album_id,undefined);
        assert.equal(r.project({...t,uri:null},true).artist_id,undefined);
        assert.ok(r.aliases(a).includes(japanese));
    }
    assert.equal(JSON.stringify(rows),source);
    const r=identityResolver(buildIdentityWire([{tracks:[t]}],[{id:a,name:japanese}]));
    assert.equal(r.project(localized,true).artist_id,a);
});
test("DEV alias updates invalidate derived results and survive a raw backup roundtrip",async()=>{
    clearMemory();
    const t="spotify:track:"+"A".repeat(22),a="spotify:artist:"+"B".repeat(22),b="spotify:album:"+"C".repeat(22),jp="リンキン・パーク";
    const csv="Track URI,Track Name,Artist Name(s),Artist URI(s),Album Name,Album URI\n"+t+",Song,Linkin Park,"+a+",Album,"+b+"\n";
    const history=JSON.stringify(["Linkin Park",jp].map((artist,i)=>({ts:"2026-12-17T00:0"+i+":00Z",ms_played:100,spotify_track_uri:t,master_metadata_track_name:"Song",master_metadata_album_artist_name:artist,master_metadata_album_album_name:"Album"})));
    try{
        for(const [name,data] of [["collection.csv",csv],["history.json",history]])await memoryApi("import?filename="+name,{method:"POST",body:new Blob([data])});
        assert.equal((await memoryApi("stats")).unique_artists,2);
        const aliases=[{id:a,name:jp}];
        await memoryApi("artist-aliases",{method:"POST",body:JSON.stringify({artist_aliases:aliases})});
        const after=await memoryApi("stats");
        assert.equal(after.unique_artists,1);assert.equal(after.artists[0].key,a);assert.equal(after.artists[0].ms,200);
        const backup=await memoryApi("backup?format=gzip"),raw=await validateBackup(backup);
        assert.deepEqual(raw.research_notes.artist_aliases,aliases);assert.ok(raw.events.some(e=>e.artist===jp));
        clearMemory();await memoryApi("restore",{method:"POST",body:backup});
        assert.deepEqual(await memoryApi("stats"),after);
        await memoryApi("artist-aliases",{method:"POST",body:JSON.stringify({artist_aliases:[]})});
        assert.equal((await memoryApi("stats")).unique_artists,2);
        const repeat=await memoryApi("import?filename=history.json",{method:"POST",body:new Blob([history])});
        assert.equal((await memoryApi("stats")).total_ms,200);
    }finally{clearMemory();}
});

test("Spotify Account Data: minute provenance, order-independent reconciliation and backup",async()=>{
    const {memoryApi,clearMemory}=await import("../app/static/memory-api.js");
    const file=(name,data)=>memoryApi("import?filename="+name,{method:"POST",body:new Blob([JSON.stringify(data)])});
    const a=(endTime,msPlayed)=>({endTime,msPlayed,artistName:"Artist",trackName:"Name"});
    const e=(ts,ms_played)=>({ts,ms_played,master_metadata_album_artist_name:"Artist",master_metadata_track_name:"Real name",spotify_track_uri:"spotify:track:"+"A".repeat(22),skipped:false});
    const account=[a("2026-01-01 00:00",200),a("2026-01-01 00:01",100),a("2026-01-01 00:01",100),a("2026-01-01 00:02",300)];
    for(const first of [true,false]){
        clearMemory();
        if(first){
            assert.equal((await file("StreamingHistory_music_0.json",account)).plays,4);
            assert.equal((await file("history.json",[e("2026-01-01T00:00:42Z",250)])).account_replaced,1);
        }else{
            await file("history.json",[e("2026-01-01T00:00:42Z",250)]);
            assert.equal((await file("StreamingHistory_music_0.json",account)).account_overlap,1);
        }
        assert.equal((await memoryApi("stats")).total_ms,750);
        assert.equal((await memoryApi("account-data")).supplemental_events,3);
        const backup=await memoryApi("backup?format=gzip");
        clearMemory();
        await memoryApi("restore",{method:"POST",body:backup});
        assert.equal((await file("StreamingHistory_music_0.json",account)).plays,0);
        assert.equal((await file("history.json",[e("2026-01-01T00:02:01Z",600)])).account_replaced,3);
        assert.equal((await memoryApi("stats")).total_ms,850);
        assert.equal((await memoryApi("account-data")).supplemental_events,0);
    }
    clearMemory();
});

test("Spotify Account Data: playlist homonyms, projected history, library and official facts",async()=>{
    const {memoryApi,clearMemory}=await import("../app/static/memory-api.js");
    clearMemory();
    const file=(name,data)=>memoryApi("import?filename="+name,{method:"POST",body:new Blob([JSON.stringify(data)])});
    const track="spotify:track:"+"A".repeat(22),album="spotify:album:"+"B".repeat(22),artist="spotify:artist:"+"C".repeat(22);
    const item={track:{trackUri:track,trackName:"Song",artistName:"Artist",albumName:"Album"},addedDate:"2026-01-01"};
    const item2={...item,track:{...item.track,trackUri:"spotify:track:"+"D".repeat(22),trackName:"Other"}};
    const playlists={playlists:[{name:"Homonym",items:[item],history:[{timestamp:"2026-01-02T00:00Z",author:"PRIVATE_AUTHOR",operations:[{kind:"add",items:[item,item2]},{kind:"remove",items:[item2]},{kind:"update_list_attributes",changedAttributes:["name","PRIVATE_ATTRIBUTE"]}]}]},{name:"Homonym",items:[item2]}]};
    await file("Playlist1.json",playlists);await file("Playlist1.json",playlists);
    assert.equal((await memoryApi("playlists")).length,2);
    const operations=await memoryApi("playlists/1/operations");
    assert.deepEqual(operations.counts,{add:2,remove:1,update_list_attributes:1});assert.equal(operations.total,4);
    await file("YourLibrary.json",{tracks:[{uri:track,track:"Song",artist:"Artist",album:"Album"}],albums:[{uri:album,artist:"Artist",album:"Album"}],artists:[{uri:artist,name:"Artist"}]});
    await file("Wrapped2025.json",{yearlyMetrics:{totalMsListened:90001},topTracks:{topTracks:[{trackUri:track,count:2,msPlayed:1000}]}});
    await file("YourSoundCapsule.json",{stats:[{date:"2026-01-01",streamCount:3,secondsPlayed:100,topTracks:[{name:"Song",streamCount:3,secondsPlayed:100}]}]});
    await file("SearchQueries.json",[{searchTime:"2026-01-01T00:00:00.123Z[UTC]",searchQuery:"PRIVATE_QUERY"}]);
    const backup=await memoryApi("backup"),raw=await backup.text();
    assert.equal(JSON.parse(raw).version,3);
    assert.ok(!raw.includes("PRIVATE_"));
    await memoryApi("restore",{method:"POST",body:backup});
    const summary=await memoryApi("account-data");
    assert.equal(summary.wrapped[0].ms,90001);
    assert.deepEqual(summary.search,[{month:"2026-01",count:1}]);
    assert.equal(summary.capsule[0].top_tracks[0].name,"Song");
    assert.equal(summary.artists[0].uri,artist);
    assert.equal((await memoryApi("playlists/1/operations")).counts.remove,1);
    assert.deepEqual(await memoryApi("wrapped"),[{year:2025,minutes:2}]);
    clearMemory();
});

// Identical bytes under a changed import scope must not be mistaken for an
// already-complete member. Synthetic fixtures also run against SQLite.
test("inclusive import date range, same-file reimport and overlapping scopes",async()=>{
    const {readFile}=await import("node:fs/promises");
    const raw=await readFile(new URL("./fixtures/mvp0/history-import-range.json",import.meta.url));
    clearMemory();
    const upload=(params,body=raw,name="history.json")=>memoryApi("import?"+new URLSearchParams({filename:name,...params}),{method:"POST",body:new Blob([body])});
    const counts=r=>[r.plays,r.outside_range,r.duplicates];
    try{
        const tokyo={since:"2026-12-31",until:"2026-12-31",tz:"Asia/Tokyo"};
        assert.deepEqual(counts(await upload(tokyo)),[2,4,0]);
        assert.equal((await memoryApi("stats")).total_ms,5000);
        const progress=[];
        const repeated=await memoryApi("import?"+new URLSearchParams({filename:"history.json",...tokyo}),{method:"POST",body:new Blob([raw])},p=>progress.push(p));
        assert.deepEqual(counts(repeated),[0,4,2]);
        assert.equal(progress.filter(p=>p.stage==="history").at(-1).total,6);
        // Same ZIP member and same digest but wider bounds unlock new rows.
        assert.deepEqual(counts(await upload({until:"2026-12-31",tz:"UTC"},makeZip(raw,8,"renamed.json"),"history.zip")),[3,1,2]);
        assert.equal((await memoryApi("stats")).total_ms,10000);
        assert.equal((await memoryApi("stats")).events,5);
        assert.deepEqual((await memoryApi("stats")).available_years,["2026"]);
        assert.deepEqual(counts(await upload({since:"2025-01-01",until:"2025-01-01"})),[0,6,0]);
        assert.equal((await memoryApi("stats")).events,5);
        assert.deepEqual(counts(await upload({since:"2026-12-31"})),[1,2,3]);
        assert.equal((await memoryApi("stats")).total_ms,15000);
        assert.equal((await upload({})).duplicates,6);
        for(const params of [{since:"2026-02-30"},{until:"20261231"},{since:"2027-01-01",until:"2026-12-31"},{tz:"Unknown/Zone"},{until:"0000-01-01"},{until:"2026-12-31 "}]){
            await assert.rejects(upload(params),/Invalid import/);
            assert.equal((await memoryApi("stats")).events,6);
        }
    }finally{clearMemory();}
});

test("Account Data provisional history uses the same range and retains overlapping deduplication",async()=>{
    clearMemory();
    const rows=[
        {endTime:"2027-01-02 14:59",trackName:"Account included",artistName:"A",msPlayed:1200},
        {endTime:"2027-01-02 15:00",trackName:"Account excluded",artistName:"A",msPlayed:1500}
    ];
    const run=params=>memoryApi("import?"+new URLSearchParams({filename:"StreamingHistory_music_0.json",tz:"Asia/Tokyo",...params}),{method:"POST",body:new Blob([JSON.stringify(rows)])});
    try{
        const first=await run({until:"2027-01-02"});assert.deepEqual([first.plays,first.outside_range,first.duplicates],[1,1,0]);
        assert.equal((await memoryApi("account-data")).supplemental_ms,1200);
        const repeat=await run({until:"2027-01-02"});assert.deepEqual([repeat.plays,repeat.outside_range,repeat.duplicates],[0,1,1]);
        const wider=await run({since:"2027-01-02"});assert.deepEqual([wider.plays,wider.outside_range,wider.duplicates],[1,0,1]);
        assert.equal((await memoryApi("stats")).total_ms,2700);
    }finally{clearMemory();}
});
