// Coarse, allowlisted categories only. Never persist raw platform strings or device IDs.
export const platformCategories=["android","ios","windows","macos","linux","web","speaker","tv","console","other"];
export function classifyPlatform(value){
    if(typeof value!=="string"||!value.trim())return null;
    const s=value.toLowerCase().trim();
    if(/^(web(?:[ _-]|$)|browser(?:[ _-]|$))/.test(s)||/\bweb player\b/.test(s))return "web";
    if(/^(tv|smart tv|android tv|apple tv|tizen|webos)(?:[ _-]|$)/.test(s))return "tv";
    if(/^(android(?:[ _-]|$))/.test(s))return "android";
    if(/^(ios|iphone|ipad)(?:[ _-]|$)/.test(s))return "ios";
    if(/^(windows|win32|win64)(?:[ _-]|$)/.test(s))return "windows";
    if(/^(osx|macos|mac os|darwin|macintosh)(?:[ _-]|$)/.test(s))return "macos";
    if(/^linux(?:[ _-]|$)/.test(s))return "linux";
    if(/^(sonos|speaker|smart speaker|amazon echo)(?:[ _-]|$)/.test(s))return "speaker";
    if(/^(playstation|ps4|ps5|xbox)(?:[ _-]|$)/.test(s))return "console";
    return "other";
}
