// Compare the real temporary DEV API with the real read-only PROD API in pytest.
import {memoryApi,clearMemory} from "../app/static/memory-api.js";
let input="";
for await(const chunk of process.stdin)input+=chunk;
const fixture=JSON.parse(input);
const imports=[];
for(const f of fixture.files)imports.push(await memoryApi("import?"+new URLSearchParams({...f.params,filename:f.name}),{method:"POST",body:new Blob([f.text])}));
await memoryApi("wrapped",{method:"POST",body:JSON.stringify(fixture.wrapped)});
if(fixture.notes)await memoryApi("research-notes",{method:"POST",body:JSON.stringify(fixture.notes)});
const results=[];
for(const path of fixture.paths)results.push(await memoryApi(path));
clearMemory();
process.stdout.write(JSON.stringify({imports,results}));
