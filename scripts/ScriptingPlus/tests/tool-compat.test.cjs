const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require(process.env.TYPESCRIPT_MODULE || "typescript");
const source = fs.readFileSync(path.join(__dirname, "../index.tsx"), "utf8");
const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, strict: true };
const parsed = ts.createSourceFile("index.tsx", source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
const functionNames = new Set(["isPlainObject", "controlProject", "runResultType", "serializeRunResult", "hostVersionField", "sessionCallAvailable", "nativeArchiveExtractAvailable", "extractVerifiedZip", "scriptingStatusPayload", "parseRunJson", "checkRunParameterKeys", "sessionCallError", "scriptingRunPayload"]);
const constants = new Set(["VERSION", "TUNNEL_WIRE_VERSION", "MAX_RUN_QUERY_PARAMETERS", "MAX_RUN_RESULT_BYTES", "MAX_RUN_JSON_BYTES", "MAX_RUN_JSON_DEPTH", "MAX_ARCHIVE_ENTRIES", "MAX_ARCHIVE_UNCOMPRESSED_BYTES", "SCRIPTING_RUN_TOOL", "SCRIPTING_STATUS_TOOL", "SCRIPTING_VALIDATE_TOOL"]);
const selected = parsed.statements.filter(n => ts.isFunctionDeclaration(n) && n.name && functionNames.has(n.name.text) || ts.isVariableStatement(n) && n.declarationList.declarations.some(d => constants.has(d.name.getText(parsed)))).map(n=>n.getText(parsed)).join("\n");
const compiled = ts.transpileModule(selected + "\nmodule.exports = { scriptingRunPayload, scriptingStatusPayload, parseRunJson, extractVerifiedZip, sessionCallError, SCRIPTING_RUN_TOOL, SCRIPTING_STATUS_TOOL, SCRIPTING_VALIDATE_TOOL };", { compilerOptions: options, reportDiagnostics: true });
assert.equal(compiled.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
function harness({oldHost=false, sessionFailure=false, archiveFailure=false, stageExists=false, stageLink=false, missingAfterExtract=false}={}) {
  const calls=[];
  const module={exports:{}};
  let exists=stageExists;
  const ctx={
    module, console,
    FileManager:{
      exists:async()=>exists,isLink:async()=>stageLink,isDirectory:async()=>exists,
      createDirectory:async(...args)=>{calls.push(["mkdir",...args]);exists=true;},
      unzip:async(...args)=>{calls.push(["legacy_unzip",...args]);},
    },
    utf8ByteLength:s=>Buffer.byteLength(s,"utf8"),
    validateProjectName:s=>!s || /[\\/]/.test(s) ? "invalid project" : null,
    resolveExistingProject: async n => { calls.push(["resolve",n]); },
    scriptingGitHubCompatRunPayload:async p=>{calls.push(["github",p]);return {legacy:true};},
    Script:{env:"index",run:async o=>{calls.push(["run",o]);return o.queryParameters??null;}},
    Device:oldHost?{}:{appVersion:"3.3.0",appBuildNumber:"0027",systemVersion:"27.1"},
    stopRequested:false, running:true, starting:false, controlConnectionHealthy:()=>true, keeperHealthy:()=>true,connectionEvents:[],
  };
  if(!oldHost)ctx.Archive={extractZip:async o=>{calls.push(["archive",o]);if(archiveFailure)throw Error("native archive rejected");exists=!missingAfterExtract;}};
  if(!oldHost)ctx.ScriptSession={call:async o=>{calls.push(["session",o]);if(sessionFailure)throw sessionFailure===true?Error("native failure"):sessionFailure;return {reply:o.message};}};
  vm.runInNewContext(compiled.outputText,ctx);
  return {...module.exports,calls};
}
const plain = x => JSON.parse(JSON.stringify(x));
test("whole source syntax and transpile check",()=>{
  assert.equal(parsed.parseDiagnostics.length,0);
  const result=ts.transpileModule(source,{fileName:"index.tsx",compilerOptions:options,reportDiagnostics:true});
  assert.equal(result.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
});
test("19 published tool names preserved and optional compatibility fields",()=>{
  const list=source.match(/const tools = \[([\s\S]*?)\]\s*const result = modern/)[1].match(/SCRIPTING_[A-Z_]+_TOOL/g);
  assert.equal(list.length,19);assert.equal(new Set(list).size,19);
  const {SCRIPTING_RUN_TOOL:r,SCRIPTING_STATUS_TOOL:s,SCRIPTING_VALIDATE_TOOL:v}=harness();
  assert.deepEqual(plain(r.inputSchema.required),["project"]);
  assert.equal(r.inputSchema.properties.query_parameters.additionalProperties.type,"string");
  assert.equal(r.inputSchema.properties.query_parameters_json.type,"string");
  assert.equal(s.outputSchema.properties.host_app_build.type,"string");
  assert.equal(s.outputSchema.properties.native_archive_extract_available.type,"boolean");
  assert.equal(v.outputSchema.properties.validation_scope.enum[0],"structure_only");
});
test("legacy invocation and result",async()=>{
  const h=harness();
  const r=await h.scriptingRunPayload({project:"Example",query_parameters:{n:"3"},single_mode:false});
  assert.deepEqual(plain(h.calls),[["resolve","Example"],["run",{name:"Example",queryParameters:{n:"3"},singleMode:false}]]);
  assert.equal(r.result_json,'{"n":"3"}');assert.equal(r.mode,"run");assert.equal(r.single_mode,false);
});
test("legacy default single_mode",async()=>{
  const h=harness();const r=await h.scriptingRunPayload({project:"Example"});
  assert.equal(h.calls[1][1].singleMode,true);assert.equal(r.result_json,"null");
});
test("typed run preserves all JSON types",async()=>{
  const h=harness(), data={n:3,b:false,x:null,a:[1,"a"],o:{k:true},s:"str"};
  const r=await h.scriptingRunPayload({project:"Example",query_parameters_json:JSON.stringify(data)});
  assert.deepEqual(plain(h.calls[1][1].queryParameters),data);assert.deepEqual(JSON.parse(r.result_json),data);
});
test("GitHub route unchanged and not callable as session or typed run",async()=>{
  const h=harness();await h.scriptingRunPayload({project:"@github",query_parameters:{action:"status"}});
  assert.deepEqual(plain(h.calls),[["github",{action:"status"}]]);
  await assert.rejects(h.scriptingRunPayload({project:"@github",query_parameters_json:"{}"}),/legacy/);
  await assert.rejects(h.scriptingRunPayload({project:"@github",mode:"session",session_message_json:"null"}),/does not support/);
  assert.equal(h.calls.length,1);
});
test("session calls native service without Script.run fallback",async()=>{
  const h=harness();
  const r=await h.scriptingRunPayload({project:"Example",mode:"session",session_message_json:'{"cmd":"status"}',session_timeout_ms:1500});
  assert.deepEqual(plain(h.calls),[["resolve","Example"],["session",{name:"Example",message:{cmd:"status"},timeout:1500}]]);
  assert.equal(r.mode,"session");assert.equal(r.single_mode,false);assert.deepEqual(JSON.parse(r.result_json),{reply:{cmd:"status"}});
});
test("session failure is not replayed",async()=>{
  const h=harness({sessionFailure:true});
  await assert.rejects(h.scriptingRunPayload({project:"Example",mode:"session",session_message_json:"null"}),/SCRIPTINGPLUS_SESSION_UNKNOWN/);
  assert.deepEqual(h.calls.map(c=>c[0]),["resolve","session"]);assert.equal(h.calls[1][1].timeout,30000);
});
test("old host still runs legacy calls, unavailable session fails before invocation",async()=>{
  const h=harness({oldHost:true});
  assert.equal(h.scriptingStatusPayload().session_call_available,false);
  assert.equal(h.scriptingStatusPayload().host_app_version,"");
  await assert.rejects(h.scriptingRunPayload({project:"Example",mode:"session",session_message_json:"null"}),/unavailable/);
  assert.equal(h.calls.length,0);
  await h.scriptingRunPayload({project:"Example"});assert.equal(h.calls[1][0],"run");
});
test("host version string preserves build leading zeros and old status fields",()=>{
  const h=harness(),r=h.scriptingStatusPayload();
  assert.equal(r.host_app_build,"0027");assert.equal(r.host_app_version,"3.3.0");assert.equal(r.host_system_version,"27.1");assert.equal(r.session_call_available,true);assert.equal(r.tunnel,"online");assert.equal(r.background_keep_alive,true);
});
test("control projects blocked before native calls",async()=>{
  const h=harness();
  for(const project of ["ScriptingPlus","scriptingplus local","Scripting Tunnel Probe","__ScriptingPlus_Txn_test"]){
    for(const mode of ["run","session"])await assert.rejects(h.scriptingRunPayload({project,mode,session_message_json:"null"}),/control project/);
  }
  assert.equal(h.calls.length,0);
});
test("invalid args and mode mixing rejected before native calls",async()=>{
  const h=harness();
  for(const a of [
    {mode:"bad"},{single_mode:1},{query_parameters:{a:1}},
    {query_parameters:{a:"x".repeat(4097)}},{query_parameters_json:"{}" ,query_parameters:{}},
    {query_parameters_json:"[]"}, {query_parameters_json:"null"},{query_parameters_json:"oops"},
    {query_parameters_json:'{"x":{"__proto__":{}}}'},{query_parameters_json:'{"__proto__":{}}'},{query_parameters_json:'{"x":1e999}'},
    {query_parameters_json:JSON.stringify(Object.fromEntries(Array.from({length:51},(_,i)=>["k"+i,i])))},
    {query_parameters_json:JSON.stringify({x:"中".repeat(22000)})},
    {query_parameters_json:'{"x":'+"[".repeat(34)+"0"+"]".repeat(34)+"}"},
    {session_message_json:"null"},{mode:"session"},{mode:"session",session_message_json:"null",single_mode:false},
    {mode:"session",session_message_json:"null",query_parameters:{}},
    {mode:"session",session_message_json:"null",session_timeout_ms:99},
    {mode:"session",session_message_json:"null",session_timeout_ms:30001},
    {mode:"session",session_message_json:"null",session_timeout_ms:100.5}
  ])await assert.rejects(h.scriptingRunPayload({project:"Example",...a}));
  assert.equal(h.calls.length,0);
});
test("strict TypeScript checks changed functions against documented API shapes",()=>{
  const stub = [
    'declare const Archive:{extractZip(o:{sourcePath:string;destinationPath:string;overwrite?:"error";maxEntries?:number;maxEntryUncompressedBytes?:number;maxUncompressedBytes?:number}):Promise<unknown>};',
    'declare const FileManager:{exists(p:string):Promise<boolean>;isLink(p:string):Promise<boolean>;isDirectory(p:string):Promise<boolean>;createDirectory(p:string,recursive:boolean):Promise<void>;unzip(source:string,destination:string):Promise<void>};',
    'declare const Device: {appVersion:string;appBuildNumber:string;systemVersion:string};',
    'declare const Script: {env:string;run<T>(options:{name:string;queryParameters?:Record<string,any>;singleMode?:boolean}):Promise<T|null>};',
    'declare namespace ScriptSession {type Value=null|boolean|number|string|Value[]|{[k:string]:Value};function call<T extends Value=Value>(options:{name:string;message:Value;timeout?:number}):Promise<T>;}',
    'declare const stopRequested:boolean,running:boolean,starting:boolean,connectionEvents:unknown[];',
    'declare function controlConnectionHealthy():boolean;declare function keeperHealthy():boolean;',
    'declare function utf8ByteLength(v:string):number;declare function validateProjectName(v:string):string|null;',
    'declare function resolveExistingProject(v:string):Promise<unknown>;',
    'declare function scriptingGitHubCompatRunPayload(p:Record<string,string>|undefined):Promise<unknown>;'
  ].join("\n");
  const name="compat-extract.ts";const opts={...options,noEmit:true,skipLibCheck:true};
  const host=ts.createCompilerHost(opts);
  const original=host.getSourceFile.bind(host);
  host.getSourceFile=(f,...args)=>f===name?ts.createSourceFile(f,stub+"\n"+selected,ts.ScriptTarget.ES2022,true):original(f,...args);
  const program=ts.createProgram([name],opts,host);
  const diagnostics=ts.getPreEmitDiagnostics(program);
  assert.equal(diagnostics.length,0,ts.formatDiagnosticsWithColorAndContext(diagnostics,{getCanonicalFileName:s=>s,getCurrentDirectory:()=>process.cwd(),getNewLine:()=>"\n"}));
});

test("PRO native extraction uses bounded options and does not precreate destination",async()=>{
  const h=harness();
  assert.equal(h.scriptingStatusPayload().native_archive_extract_available,true);
  await h.extractVerifiedZip("/input.zip","/stage");
  assert.deepEqual(plain(h.calls),[["archive",{sourcePath:"/input.zip",destinationPath:"/stage",overwrite:"error",maxEntries:1000,maxEntryUncompressedBytes:8388608,maxUncompressedBytes:8388608}]]);
});
test("old host uses original unzip path only when native API absent",async()=>{
  const h=harness({oldHost:true});
  assert.equal(h.scriptingStatusPayload().native_archive_extract_available,false);
  await h.extractVerifiedZip("/input.zip","/stage");
  assert.deepEqual(plain(h.calls),[["mkdir","/stage",false],["legacy_unzip","/input.zip","/stage"]]);
});
test("native failure never falls back",async()=>{
  const h=harness({archiveFailure:true});
  await assert.rejects(h.extractVerifiedZip("/input.zip","/stage"),/native archive rejected/);
  assert.deepEqual(h.calls.map(c=>c[0]),["archive"]);
});
test("existing destination and invalid native result are rejected",async()=>{
  const a=harness({stageExists:true});await assert.rejects(a.extractVerifiedZip("/input.zip","/stage"),/already exists/);assert.equal(a.calls.length,0);
  const b=harness({stageLink:true});await assert.rejects(b.extractVerifiedZip("/input.zip","/stage"),/missing or invalid/);
  const c=harness({missingAfterExtract:true});await assert.rejects(c.extractVerifiedZip("/input.zip","/stage"),/missing or invalid/);
});
test("all four extraction call sites retain prior metadata validation and use shared extractor",()=>{
  assert.equal((source.match(/await extractVerifiedZip\(zip(?:Path|Snapshot), stage\)/g)||[]).length,4);
  assert.equal((source.match(/await FileManager\.unzip\(/g)||[]).length,1);
  assert.ok(source.includes("const inspected = inspectZipArchive(archiveBytes)"));
  assert.ok(source.includes("const inspected = inspectZipArchive(currentBytes)"));
});


test("native session error code and timeout diagnostics are preserved without replay or secret echo",async()=>{
  const h=harness({sessionFailure:{code:"SCRIPT_SESSION_TIMEOUT",message:"secret should never be returned"}});
  await assert.rejects(h.scriptingRunPayload({project:"Example",mode:"session",session_message_json:"null",session_timeout_ms:1000}),e=>{
    assert.match(e.message,/\[SCRIPT_SESSION_TIMEOUT\]/);
    assert.match(e.message,/elapsed_ms=\d+ budget_ms=1000/);
    assert.match(e.message,/Accepted work may still run/);
    assert.ok(!e.message.includes("secret"));
    return true;
  });
  assert.deepEqual(h.calls.map(c=>c[0]),["resolve","session"]);
  const fn=h.sessionCallError;
  for(const code of ["SCRIPT_SESSION_SERVER_NOT_REGISTERED","SCRIPT_SESSION_START_FAILED","SCRIPT_SESSION_CLOSED","SCRIPT_SESSION_HANDLER_FAILED","SCRIPT_SESSION_INVALID_DATA","SCRIPT_SESSION_BUSY","SCRIPT_SESSION_SELF_CALL","SCRIPT_INVOCATION_BLOCKED","SCRIPT_SESSION_SCRIPT_NOT_FOUND"]){
    assert.ok(fn({code},12,30000).message.startsWith("["+code+"]"));
  }
  for(const e of [null,"SCRIPT_SESSION_TIMEOUT",{code:"unknown"},{code:"constructor"},{get code(){throw Error("secret")}}]){
    assert.match(fn(e,0,30000).message,/^\[SCRIPTINGPLUS_SESSION_UNKNOWN\]/);
  }
});
test("create_project success flags verified in actual branch; legacy ZIP flags and source semantics retained",async()=>{
  const apply=parsed.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==="applyProjectPreview");
  const create=apply.body.statements.find(n=>ts.isIfStatement(n)&&n.expression.getText(parsed)==='operation === "create_project"');
  assert.ok(create);
  const code=ts.transpileModule("async function createFixture(previewId, preview, projectPath, root, operation)"+create.thenStatement.getText(parsed)+"\nmodule.exports=createFixture;",{compilerOptions:options}).outputText;
  const module={exports:{}};
  const paths=new Map();
  const files=new Map();
  const fsMock={
    exists:async p=>paths.has(p)||files.has(p),
    isDirectory:async p=>paths.has(p),
    isLink:async()=>false,
    isFile:async p=>files.has(p),
    createDirectory:async p=>{paths.set(p,true)},
    readAsString:async p=>files.get(p),
    rename:async (a,b)=>{paths.delete(a);paths.set(b,true);for(const [k,v] of [...files])if(k.startsWith(a+"/")){files.delete(k);files.set(b+k.slice(a.length),v);}},
    remove:async p=>{paths.delete(p)}
  };
  vm.runInNewContext(code,{module,FileManager:fsMock,Path:{join:(a,b)=>a+"/"+b},pendingChangePreviews:new Map([["p",true]]),stagingProjectPath:()=>"/root/stage",populateSeedDirectory:async (stage,seed)=>{for(const f of seed)files.set(stage+"/"+f.relativePath,f.content)}});
  const seed=[{relativePath:"index.tsx",content:"test"}];
  const result=await module.exports("p",{project:"test",projectSeedFiles:seed,newSizeBytes:4},"/root/test","/root","create_project");
  assert.equal(result.created,true);assert.equal(result.directory_created,true);assert.equal(files.get("/root/test/index.tsx"),"test");
  const schemaText=source.match(/const SCRIPTING_CHANGE_PREVIEW_TOOL = \{[\s\S]*?const SCRIPTING_MOVE_PREVIEW_TOOL/)[0];
  assert.match(schemaText,/Existence of path before apply/);
  assert.match(source,/copied: true, destination_path: preview.destinationPath/);
  assert.match(source,/zip retains legacy copied=true/);
});


function nodeText(sourceFile,name){
  let found;
  function visit(n){
    if(found)return;
    if((ts.isFunctionDeclaration(n)||ts.isVariableDeclaration(n))&&n.name?.getText(sourceFile)===name){found=n;return}
    ts.forEachChild(n,visit)
  }
  visit(sourceFile);
  assert.ok(found,"missing "+name);
  return ts.isVariableDeclaration(found)?"const "+found.getText(sourceFile):found.getText(sourceFile);
}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}

function keeperHarness(native={}){
  const calls=[],events=[],module={exports:{}};
  const selected=["keeperDetails","keeperHealthy","setBackgroundDesired","releaseBackgroundKeepAlive","handleScenePhase"].map(n=>nodeText(parsed,n)).join("\n");
  const code=ts.transpileModule('let backgroundKeepAliveDesired=false,backgroundKeepAliveRequested=false,backgroundTransition=null,backgroundState="未申请",lastScenePhase="active";\nlet wanted=true;\nfunction tunnelWanted(){return wanted}\nfunction connectionEvent(...args){events.push(args)}\nfunction observeResume(...args){events.push(args)}\n'+selected+'\nmodule.exports={setBackgroundDesired,releaseBackgroundKeepAlive,handleScenePhase,keeperHealthy,state:()=>({desired:backgroundKeepAliveDesired,requested:backgroundKeepAliveRequested,scene:lastScenePhase,status:backgroundState}),settle:()=>backgroundTransition??Promise.resolve(),stop:()=>{wanted=false;return releaseBackgroundKeepAlive()}};',{compilerOptions:options}).outputText;
  vm.runInNewContext(code,{module,events,Script:{env:"index"},BackgroundKeeper:{keepAlive:async()=>{calls.push("acquire");return native.acquire?native.acquire():true},stopKeepAlive:async()=>{calls.push("release");if(native.release)await native.release()}}});
  return {...module.exports,calls,events};
}
test("rescue-style lifecycle: background-only ownership, repeated scene events are harmless",async()=>{
  const h=keeperHarness();
  h.handleScenePhase("inactive");await h.settle();assert.deepEqual(h.calls,[]);
  h.handleScenePhase("background");await h.settle();assert.deepEqual(h.calls,["acquire"]);assert.equal(h.keeperHealthy(),true);
  h.handleScenePhase("background");await h.settle();assert.deepEqual(h.calls,["acquire"]);
  h.handleScenePhase("inactive");await h.settle();assert.deepEqual(h.calls,["acquire"]);
  h.handleScenePhase("active");await h.settle();assert.deepEqual(h.calls,["acquire","release"]);assert.equal(h.keeperHealthy(),false);
  await h.stop();assert.deepEqual(h.calls,["acquire","release"]);
});
test("late keeper acquisition after foreground/stop is released exactly once",async()=>{
  for(const stop of [false,true]){
    const d=deferred(),h=keeperHarness({acquire:()=>d.promise});
    h.handleScenePhase("background");await Promise.resolve();
    const done=stop?h.stop():(h.handleScenePhase("active"),h.settle());
    d.resolve(true);await done;
    assert.deepEqual(h.calls,["acquire","release"]);assert.equal(h.state().requested,false);
  }
});
test("rapid return to background while releasing reacquires; denial does not spin",async()=>{
  const d=deferred(),h=keeperHarness({release:()=>d.promise});
  h.handleScenePhase("background");await h.settle();
  h.handleScenePhase("active");await Promise.resolve();h.handleScenePhase("background");d.resolve();await h.settle();
  assert.deepEqual(h.calls,["acquire","release","acquire"]);
  const denied=keeperHarness({acquire:()=>false});denied.handleScenePhase("background");await denied.settle();
  denied.handleScenePhase("background");await denied.settle();assert.deepEqual(denied.calls,["acquire"]);assert.equal(denied.keeperHealthy(),false);
});
test("no proactive network observer or keeper sampler in Tunnel",()=>{
  assert.doesNotMatch(source,/Device\.(?:addNetworkChangeListener|getNetworkState|removeNetworkChangeListener)|BackgroundKeeper\.getState\(/);
  assert.match(source,/const TUNNEL_RUNTIME_HEARTBEAT_MS = 2000/);
  assert.match(source,/function checkControlWatchdog\(/);
  assert.match(source,/invalidateControlHealth\("响应通道鉴权待确认"\)/);
  const run=nodeText(parsed,"runTunnel");
  assert.match(run,/if\(lastScenePhase==="background"\)void setBackgroundDesired\(true\)/);
  const scene=nodeText(parsed,"handleScenePhase");
  assert.doesNotMatch(scene,/abortControlRequest|queryNetworkPath/);
});

test("rapid no-op foreground to background does not lose the next keeper acquisition",async()=>{
  const h=keeperHarness();
  h.handleScenePhase("inactive");h.handleScenePhase("active");h.handleScenePhase("background");await h.settle();
  assert.deepEqual(h.calls,["acquire"]);assert.equal(h.state().requested,true);
});
