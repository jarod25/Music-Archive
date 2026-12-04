// Canvas uses local fonts and plain text only; no third-party image requests.
export const formats={story:[1080,1920],square:[1080,1080],landscape:[1920,1080]};
export function drawRecap(canvas,data,settings,labels){
    const [w,h]=formats[settings.format]||formats.story;
    canvas.width=w;canvas.height=h;
    const c=canvas.getContext("2d"),accent=settings.palette==="copper"?"#E9A064":"#42D9A0",fg="#F1F5F9",muted="#94A3B8";
    c.fillStyle="#0B111C";c.fillRect(0,0,w,h);
    const m=Math.round(w*.065),wide=w>h;
    const font=(size,weight=400)=>c.font=weight+" "+size+"px system-ui, sans-serif";
    function text(s,x,y,size,color=fg,weight=400,max=w-2*m){
        font(size,weight);c.fillStyle=color;let str=String(s??"");
        if(c.measureText(str).width>max){
            const chars=Array.from(str);while(chars.length&&c.measureText(chars.join("")+"…").width>max)chars.pop();str=chars.join("")+"…";
        }
        c.fillText(str,x,y);
    }
    const rule=y=>{c.strokeStyle="#253247";c.lineWidth=2;c.beginPath();c.moveTo(m,y);c.lineTo(w-m,y);c.stroke();};
    text("musicarchive",m,m+36,36,accent,700);
    text(labels.title,m,m+104,wide?48:50,fg,650);
    text(data.start+" — "+data.end+"  ·  "+data.tz,m,m+151,28,muted,400);
    rule(m+182);
    const base=m+230;
    text(labels.time,m,base,27,muted,500);
    text(labels.minutes,m,base+100,wide?88:100,accent,700);
    const info=labels.artists+": "+labels.artistCount+"    "+labels.tracks+": "+labels.trackCount+"    "+labels.days+": "+labels.dayCount;
    text(info,m,base+155,wide?30:26,fg,500);
    rule(base+185);
    const groups=[];
    if(settings.artists)groups.push([labels.topArtists,data.artists]);
    if(settings.tracks)groups.push([labels.topTracks,data.tracks]);
    if(settings.albums)groups.push([labels.topAlbums,data.albums]);
    const areaTop=base+238,areaBottom=h-m-105,cols=wide?Math.max(1,groups.length):settings.format==="square"?Math.min(3,Math.max(1,groups.length)):Math.min(2,Math.max(1,groups.length));
    const gap=32,colW=(w-2*m-(cols-1)*gap)/cols,groupRows=Math.ceil(groups.length/cols)||1,groupH=(areaBottom-areaTop)/groupRows;
    groups.forEach(([heading,rows],i)=>{
        const x=m+(i%cols)*(colW+gap),y=areaTop+Math.floor(i/cols)*groupH;
        text(heading,x,y,Math.min(33,colW/13),accent,650,colW);
        const rowH=Math.min(67,(groupH-45)/Math.max(1,rows.length));
        rows.forEach((r,j)=>{
            const size=Math.max(16,Math.min(31,rowH*.52)),yy=y+35+(j+1)*rowH;
            text((j+1)+". "+r.name,x,yy,size,fg,600,colW);
            if(r.artist&&rowH>46)text(r.artist,x+20,yy+size*.83,size*.66,muted,400,colW-20);
        });
    });
    text(data.partial?labels.partial:labels.source,m,h-m-47,23,muted,400);
    text(labels.metric,m,h-m-12,23,muted,400);
}
