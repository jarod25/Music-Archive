import {analysis} from "./static/analytics.js";
let input="";
for await(const chunk of process.stdin)input+=chunk;
const {playlists,events,params}=JSON.parse(input);
process.stdout.write(JSON.stringify(analysis(playlists,events,params)));
