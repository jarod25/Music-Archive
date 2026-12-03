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
function makeZip(content,method){
    const name=Buffer.from("example.csv"),raw=Buffer.from(content),payload=method===8?deflateRawSync(raw):raw,crc=crc32(raw);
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
