import {artistKey} from "./identity-resolution.js";
// Artist-based musical profiles and explicitly defined transition metrics.
// No inferred genres/languages; no claim that adjacent observations equal actual queue order.
import {localClock} from "./clock.js";
import {playlistLabel} from "./playlist-name.js";
import {releaseDecade,chronological,consumeResearch} from "./research.js";
import {observedOrder} from "./observed-order.js";
import {researchPage} from "./research-paging.js";
import {orderedYearSweep} from "./ordered-year.js";
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const music=t=>!t.uri||t.uri.startsWith("spotify:track:")||t.uri.startsWith("spotify:local:");
const identity=t=>t.uri||JSON.stringify([t.artist||null,t.title]);
const inc=(m,k,n=1)=>m.set(k,(m.get(k)||0)+n);
const monthIndex=m=>Number(m.slice(0,4))*12+Number(m.slice(5,7));
const MIN_EVENTS=20,MIN_DAYS=3,MIN_SHARE=.8,MODERATE=.3,ABRUPT=.6;
function bucket(label){return {label,events:0,known_events:0,ms:0,known_ms:0,days:new Set(),artists:new Map()};}
function absorb(a,b){
    a.events+=b.events;a.known_events+=b.known_events;a.ms+=b.ms;a.known_ms+=b.known_ms;
    for(const d of b.days)a.days.add(d);
    for(const [k,v] of b.artists)inc(a.artists,k,v);
}
function qualified(b){return b.known_events>=MIN_EVENTS&&b.days.size>=MIN_DAYS&&b.ms>0&&b.known_ms/b.ms>=MIN_SHARE;}
function distance(a,b){
    if(!a.known_ms||!b.known_ms)return null;
    let overlap=0;
    const [small,large]=a.artists.size<=b.artists.size?[a,b]:[b,a];
    for(const [k,v] of small.artists)overlap+=Math.min(v/small.known_ms,(large.artists.get(k)||0)/large.known_ms);
    return Math.max(0,Math.min(1,1-overlap));
}
function summary(b,identity){
    const ranked=[],known=b.known_ms,order=(a,b)=>b[1]-a[1]||cmp(a[0],b[0]);
    let square=0;for(const entry of b.artists){const ms=entry[1];square+=(ms/known)**2;if(ranked.length<5||order(entry,ranked[ranked.length-1])<0){ranked.push(entry);ranked.sort(order);if(ranked.length>5)ranked.pop();}}
    return {events:b.events,known_events:b.known_events,ms:b.ms,known_ms:known,known_share:b.ms?known/b.ms:null,active_days:b.days.size,distinct_artists:b.artists.size,effective_artists:square?1/square:null,top:ranked.slice(0,5).map(([id,ms])=>({name:identity?.label(id)||id,ms,share:ms/known,...(identity&&identity.label(id)!==id?{id}:{})})),qualified:qualified(b)};
}
const paginate=researchPage;
// Segmentation and drift need at most two prior months. Transition/drift
// requests only expose the number of eras, not their aggregate contents.
function eraAccumulator(params,tracksByMonth,reuseTracks,demandedOnly){
        const countOnly=demandedOnly&&(params.type==="transitions"||params.type==="drift");
        const transitions=[],eras=[],drift=[];let current=null,previous=null,older=null,sparse=0,qualifiedMonths=0,unknownMonths=0,observed=0,eraCount=0;
        function finish(){if(current){eraCount++;if(countOnly){current=null;return;}const tracks=[];const order=(a,b)=>b.ms-a.ms||cmp(a.id,b.id);for(const r of current.tracks.values()){if(tracks.length<5||order(r,tracks.at(-1))<0){tracks.push(r);tracks.sort(order);if(tracks.length>5)tracks.pop();}}eras.push({start:current.start,end:current.end,months:current.months,reason:current.reason,...summary(current.data,params._identity),tracks});current=null;}}
        function accept(m){
            observed++;
            if(params.type==="drift"&&older&&previous&&qualified(older)&&qualified(previous)&&qualified(m)&&monthIndex(m.label)-monthIndex(previous.label)===1&&monthIndex(previous.label)-monthIndex(older.label)===1){
                const first=distance(older,previous),second=distance(previous,m),net=distance(older,m);
                if(first>=MODERATE&&first<ABRUPT&&second>=MODERATE&&second<ABRUPT&&net>=ABRUPT)drift.push({from:older.label,through:previous.label,to:m.label,first,second,net});
            }
            const ok=qualified(m),gap=previous?monthIndex(m.label)-monthIndex(previous.label)-1:0;
            if(gap>0)unknownMonths+=gap;
            const score=previous&&gap===0&&ok&&qualified(previous)?distance(previous,m):null;
            const change=score===null?"unavailable":score>=ABRUPT?"abrupt":score>=MODERATE?"moderate":"stable";
            if(previous)transitions.push({from:previous.label,to:m.label,missing_months:Math.max(0,gap),distance:score,change});
            if(!ok){sparse++;finish();tracksByMonth.delete(m.label);older=params.type==="drift"?previous:null;previous=m;return;}
            qualifiedMonths++;
            if(!current||gap>0||score===null||change==="abrupt"){
                finish();
                current={start:m.label,end:m.label,months:0,reason:!previous?"first":gap>0?"gap":score===null?"sparse":change,data:countOnly?null:bucket(m.label),tracks:countOnly?null:new Map()};
            }
            current.end=m.label;current.months++;if(!countOnly)absorb(current.data,m);
            if(countOnly){older=params.type==="drift"?previous:null;previous=m;return;}
            const monthTracks=tracksByMonth.get(m.label);
            // Monthly track records are privately owned by this reducer. Move
            // the first map wholesale, then transfer new rows rather than clone.
            // Keep chronological month order and addition order for exact ties.
            if(reuseTracks&&monthTracks&&current.months===1)current.tracks=monthTracks;
            else for(const [id,r] of monthTracks||[]){const old=current.tracks.get(id);if(old)old.ms+=r.ms;else current.tracks.set(id,reuseTracks?r:{...r});}
            tracksByMonth.delete(m.label);older=params.type==="drift"?previous:null;previous=m;
        }
        return {accept,result(rules){
            finish();
            const selected=params.type==="transitions"?transitions:params.type==="drift"?drift:eras;
            return {mode:"eras",observed_months:observed,qualified_months:qualifiedMonths,sparse_months:sparse,unobserved_months:unknownMonths,era_count:eraCount,transition_count:transitions.length,rules,...paginate(selected,params)};
        }};
}

export function musicalProfile(events,params={},reuseTracks=true,normalized=false,demandedOnly=true){return consumeResearch(profileReducer(params,reuseTracks,normalized,demandedOnly),chronological(events));}
export function* profileReducer(params={},reuseTracks=true,normalized=false,demandedOnly=true,chronologicalInput=false){
    const mode=params.mode||"eras",dayOf=localClock(params.tz||"UTC",false,normalized);
    if(!["eras","dna"].includes(mode))throw Error("Invalid research selection.");
    const months=new Map(),tracksByMonth=new Map(),representative=mode==="eras"&&params.type!=="transitions"&&params.type!=="drift";
    // DNA uses only annual results; close safe local years while scanning,
    // preserving the reference monthly addition order and floating-point sums.
    const streamingDNA=mode==="dna"&&chronologicalInput&&normalized;
    const yearGroups=new Map(),years=new Map();
    function finalizeYear(group,year){const y=bucket(year);for(const m of [...group.values()].sort((a,b)=>cmp(a.label,b.label)))absorb(y,m);years.set(year,y);}
    const advance=streamingDNA?orderedYearSweep(yearGroups,finalizeYear):null;
    const eras=mode==="eras"?eraAccumulator(params,tracksByMonth,reuseTracks,demandedOnly):null;
    // The bridge opts in only with ordered validated timestamps in a safe
    // year interval, so local month labels cannot wrap at extended years.
    const streamEras=!!eras&&chronologicalInput&&normalized;
    let nextMonth="";
    function closeMonths(ts){
        if(!streamEras||ts<nextMonth)return;
        const year=Number(ts.slice(0,4)),month=Number(ts.slice(5,7));
        const prefix=ts.slice(0,7),edge=ts.slice(8,10)>="03";
        const prior=month===1?String(year-1)+"-12":String(year)+"-"+String(month-1).padStart(2,"0");
        const following=month===12?String(year+1)+"-01":String(year)+"-"+String(month+1).padStart(2,"0");
        // Source and destination offsets are each <24 hours.
        const before=edge?prefix:prior;
        nextMonth=edge?following+"-01":prefix+"-03";
        for(const key of [...months.keys()].filter(k=>k<before).sort(cmp)){
            eras.accept(months.get(key));months.delete(key);
        }
    }
    for(let e=yield;e!==null;e=yield)if(music(e)){
        closeMonths(e.ts);
        const day=dayOf(e.ts),month=day.slice(0,7);
        let target=months;
        if(advance){advance(e.ts);const year=month.slice(0,4);target=yearGroups.get(year);if(!target){target=new Map();yearGroups.set(year,target);}}
        let b=target.get(month);if(!b){b=bucket(month);target.set(month,b);}
        if(e.ms<=0)continue;
        b.events++;b.ms+=e.ms;
        if(e.artist){b.known_events++;b.known_ms+=e.ms;b.days.add(day);inc(b.artists,artistKey(e),e.ms);}
        if(representative){let tracks=tracksByMonth.get(month);if(!tracks){tracks=new Map();tracksByMonth.set(month,tracks);}const id=identity(e);let r=tracks.get(id);if(!r){r={id,title:e.title,artist:e.artist||null,ms:0};tracks.set(id,r);}r.ms+=e.ms;}
    }
    const ordered=[...months.values()].sort((a,b)=>cmp(a.label,b.label)),rules={min_known_events:MIN_EVENTS,min_known_days:MIN_DAYS,min_known_share:MIN_SHARE,moderate:MODERATE,abrupt:ABRUPT};
    if(mode==="eras"){
        for(const m of ordered)eras.accept(m);
        return eras.result(rules);
    }
    if(advance)for(const [year,group] of yearGroups)finalizeYear(group,year);
    for(const m of ordered){
        const year=m.label.slice(0,4);let y=years.get(year);if(!y){y=bucket(year);years.set(year,y);}absorb(y,m);
    }
    const yearRows=advance?[...years.values()].sort((a,b)=>cmp(a.label,b.label)):[...years.values()];
    const qualifiedYears=yearRows.filter(qualified),presence=new Map(),profiles=[];
    const wantPersistent=params.type==="persistent",wantMovement=params.type==="movement";
    const wantProfiles=!wantPersistent&&!wantMovement;
    let previous=null;
    for(const y of yearRows){
        const profile=summary(y,params._identity),score=previous&&Number(y.label)===Number(previous.label)+1&&qualified(previous)&&profile.qualified?distance(previous,y):null;
        if(!demandedOnly||wantProfiles)profiles.push({year:y.label,...profile,previous_distance:score});
        if(profile.qualified){
            const top=new Set(profile.top.map(r=>r.id||r.name));
            for(const [name,ms] of y.artists){
                let r=presence.get(name);if(!r){r={name:params._identity?.label(name)||name,years:0,top_years:0,ms:0,first:y.label,last:y.label};presence.set(name,r);}
                r.years++;if(top.has(name))r.top_years++;r.ms+=ms;r.last=y.label;
            }
        }
        previous=y;
    }
    const eligible=qualifiedYears.length,last=qualifiedYears.at(-1),prior=qualifiedYears.at(-2);
    let persistentCount=eligible>=2?0:null;
    if(persistentCount!==null)for(const r of presence.values())if(r.years===eligible)persistentCount++;
    const persistent=!demandedOnly||wantPersistent?[...presence.values()].sort((a,b)=>b.years-a.years||b.top_years-a.top_years||b.ms-a.ms||cmp(a.name,b.name)):[];
    // Compare the last two adjacent qualified years only; no assumed continuity across gaps.
    const adjacent=!!last&&!!prior&&Number(last.label)===Number(prior.label)+1;
    const movement=[];
    if(adjacent&&(!demandedOnly||wantMovement)){
        const names=new Set([...prior.artists.keys(),...last.artists.keys()]);
        for(const name of names){
            const before=(prior.artists.get(name)||0)/prior.known_ms,after=(last.artists.get(name)||0)/last.known_ms;
            movement.push({name:params._identity?.label(name)||name,before,after,change:after-before});
        }
        movement.sort((a,b)=>Math.abs(b.change)-Math.abs(a.change)||cmp(a.name,b.name));
    }
    const rows=params.type==="persistent"?persistent:params.type==="movement"?movement:profiles;
    return {mode,observed_years:years.size,qualified_years:eligible,persistent_count:persistentCount,movement_from:adjacent?prior.label:null,movement_to:adjacent?last.label:null,rules,...paginate(rows,params)};
}
export function musicalChaos(playlists,events,params={}){return consumeResearch(chaosReducer(playlists,params),params.mode==="listening"?chronological(events):[]);}
export function* chaosReducer(playlists,params={}){
    const mode=params.mode||"playlist";
    if(!["playlist","listening"].includes(mode))throw Error("Invalid research selection.");
    const p=mode==="playlist"?playlists.find(x=>String(x.id)===String(params.id)):null;
    const artists=new Map(),decades=new Map(),metadata=new Map();
    // Only URI matches with one unambiguous observed release decade are used in listening mode.
    if(mode==="listening")for(const a of playlists)for(const t of a.tracks)if(t.uri&&music(t)){
        const d=releaseDecade(t);if(d===null)continue;
        if(!metadata.has(t.uri))metadata.set(t.uri,d);else if(metadata.get(t.uri)!==d)metadata.set(t.uri,null);
    }
    let entries=0,weight=0,knownWeight=0,transitions=0,artistPairs=0,artistChanges=0,trackChanges=0,decadePairs=0,decadeChanges=0,ambiguous=0,overlap=0,sessionBreaks=0,knownDecade=0;
    const jumps=[0,0,0,0,0];
    const decade=t=>mode==="playlist"?releaseDecade(t):t.uri?metadata.get(t.uri)??null:null;
    function observe(t){
        entries++;const w=mode==="playlist"?1:t.ms;weight+=w;
        if(t.artist){knownWeight+=w;inc(artists,artistKey(t),w);}
        const d=decade(t);if(d!==null){knownDecade++;inc(decades,d,w);}
    }
    function pair(a,b){
        transitions++;if(identity(a)!==identity(b))trackChanges++;
        if(a.artist&&b.artist){artistPairs++;if(artistKey(a)!==artistKey(b))artistChanges++;}
        const x=decade(a),y=decade(b);
        if(x!==null&&y!==null){decadePairs++;if(x!==y)decadeChanges++;jumps[Math.min(4,Math.abs(x-y)/10)]++;}
    }
    if(mode==="playlist"){
        let prev=null;
        for(const t of p?.tracks||[]){
            if(!music(t)){prev=null;continue;}observe(t);if(prev)pair(prev,t);prev=t;
        }
    }else{
        const order=observedOrder(pair);
        for(let e=yield;e!==null;e=yield)if(e.ms>0&&music(e)){observe(e);order.add(e);}
        const exclusions=order.finish();ambiguous=exclusions.ambiguous;overlap=exclusions.overlap;sessionBreaks=exclusions.session_breaks;
    }
    if(mode==="playlist")yield; // match the common reducer lifecycle, no event input required
    let sum=0,top=0;for(const w of artists.values()){const share=w/knownWeight;sum+=share*share;top=Math.max(top,share);}
    return {mode,selected:p?{id:p.id,name:playlistLabel(p)}:null,entries,weight,known_weight:knownWeight,distinct_artists:artists.size,effective_artists:sum?1/sum:null,top_artist_share:knownWeight?top:null,known_decade_entries:knownDecade,transitions,artist_pairs:artistPairs,artist_changes:artistChanges,artist_change_rate:artistPairs?artistChanges/artistPairs:null,track_changes:trackChanges,track_change_rate:transitions?trackChanges/transitions:null,decade_pairs:decadePairs,decade_changes:decadeChanges,decade_change_rate:decadePairs?decadeChanges/decadePairs:null,ambiguous,overlap,session_breaks:sessionBreaks,decade_jumps:jumps.map((count,i)=>({years:i*10,count})),decades:[...decades].sort((a,b)=>a[0]-b[0]).map(([decade,weight])=>({decade,weight})),genres_available:false,languages_available:false};
}
