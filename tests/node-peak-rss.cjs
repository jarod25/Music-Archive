// Linux VmHWM measures this executable's resident high-water mark after exec.
// getrusage maxRSS can inherit a larger parent's high-water mark across exec.
const fs=require("node:fs");
function peakRss(){
    try{
        const match=fs.readFileSync("/proc/self/status","utf8").match(/^VmHWM:\s+(\d+)\s+kB$/m);
        if(match)return {max_rss_kib:Number(match[1]),rss_source:"linux-vmhwm"};
    }catch{}
    return {max_rss_kib:process.resourceUsage().maxRSS,rss_source:"getrusage-parent-peak-possible"};
}
exports.peakRss=peakRss;
// Only the standalone synthetic benchmark sets this private environment flag.
const output=process.env.MUSIC_ARCHIVE_BENCHMARK_NODE_METRICS;
if(output){
    process.on("exit",code=>{
        const cpu=process.cpuUsage();
        try{
            fs.appendFileSync(output,JSON.stringify({pid:process.pid,exit_code:code,...peakRss(),cpu_ms:Math.round((cpu.user+cpu.system)/1000)})+"\n");
        }catch{}
    });
}
