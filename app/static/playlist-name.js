// Exportify filenames are lossy. Improve presentation only, never import identity.
const acronyms=new Map(Object.entries({audhd:"AuDHD",f1:"F1",edm:"EDM",dj:"DJ",djs:"DJs",ost:"OST",us:"US",jk:"JK",lol:"LoL",gta:"GTA"}));
const emoji=/[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u;
export function displayName(value){
    const raw=String(value??"");
    const cleaned=raw.normalize("NFC").replace(/[_\s]+/gu," ").trim();
    if(!cleaned)return raw;
    const words=cleaned.replace(/[\p{L}\p{N}]+/gu,w=>acronyms.get(w.toLowerCase())||w);
    let result=words;
    if(typeof Intl.Segmenter==="function"){
        const gs=[...new Intl.Segmenter(undefined,{granularity:"grapheme"}).segment(words)].map(x=>x.segment);
        result="";
        for(let i=0;i<gs.length;i++){
            const g=gs[i],prev=gs[i-1];
            if(prev&&!/\s/u.test(prev)&&!/\s/u.test(g)&&emoji.test(prev)!==emoji.test(g)&&(/[\p{L}\p{N}]/u.test(prev)||/[\p{L}\p{N}]/u.test(g)))result+=" ";
            result+=g;
        }
    }
    return result.replace(/^\p{Ll}/u,c=>c.toLocaleUpperCase());
}

// User labels are literal, not subjected to filename normalization.
export const playlistLabel=p=>p?.display_name||displayName(p?.name);
export function validatePlaylistLabel(value){
    if(value===null)return null;
    if(typeof value!=="string"||Array.from(value.trim()).length>250||/[\u0000-\u001f\u007f]/u.test(value))throw Error("Invalid playlist name.");
    return value.trim()||null;
}
