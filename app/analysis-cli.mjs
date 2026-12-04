import {snapshotView} from "./static/snapshots.js";
import {analysis} from "./static/analytics.js";
let input="";
for await(const chunk of process.stdin)input+=chunk;
const {playlists,events,params,snapshots}=JSON.parse(input);
process.stdout.write(JSON.stringify(params.kind==="snapshots"?snapshotView(snapshots,params):analysis(playlists,events,params)));
