// Manual integration test: the current production installer controls a real
// native process over stdin. The FileManager/Storage bridge is host-isolated;
// no iOS user data, account or app is accessed.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawn } = require("node:child_process");
const readline = require("node:readline");
const assert = require("node:assert/strict");
const { stripTypeScriptTypes } = require("node:module");
const root = path.join(__dirname, "..");
const args = process.argv.slice(2).map(p => path.resolve(p));
if (args.length !== 6) throw Error("usage: node wanxiang_native_upgrade.cjs <native-upgrade-probe> <scheme-dir> <compiled-build> <legacy-CorrectionRuntime.ts> <.127-Lua> <.128-Lua>");
const [probeFile, sourceScheme, build, legacyRuntime, oldAsset, staleAsset] = args;

function fingerprint(text) {
  let h = 2166136261;
  for (let i=0; i<text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return text.length + ":" + (h >>> 0).toString(16);
}
function loadRuntime(file, lua, api) {
  let code = fs.readFileSync(file, "utf8").replace(/^import\b[\s\S]*?;\s*/gm,"");
  code = stripTypeScriptTypes(code,{mode:"transform"}).replace(/\bexport\s+(?=(?:async\s+)?(?:class|function|const|let|var)\b)/g,"");
  const scope = vm.createContext({ ...api, Path:path, TYPO_CORRECTOR_LUA:lua, TYPO_CORRECTOR_FINGERPRINT:fingerprint(lua) });
  vm.runInContext(code+"\nglobalThis.prepare=prepareCorrectionRuntime;",scope);
  return scope.prepare;
}
function currentAsset() {
  const text=fs.readFileSync(path.join(root,"core/rime/CorrectionAsset.ts"),"utf8");
  const scope=vm.createContext({});
  vm.runInContext(text.replace(/\bexport\s+(?=const\b)/g,"")+"\nglobalThis.asset=TYPO_CORRECTOR_LUA;globalThis.stamp=TYPO_CORRECTOR_FINGERPRINT;",scope);
  assert.equal(fingerprint(scope.asset),scope.stamp);
  return scope.asset;
}
async function main() {
  const work=fs.mkdtempSync(path.join(os.tmpdir(),"rime-old-install-"));
  const shared=path.join(work,"shared"), user=path.join(work,"user"), luaDir=path.join(user,"lua");
  let proc;
  try {
    fs.cpSync(sourceScheme,shared,{recursive:true,dereference:true});
    fs.mkdirSync(user);
    fs.cpSync(build,path.join(user,"build"),{recursive:true,dereference:true});
    fs.cpSync(path.join(shared,"lua"),luaDir,{recursive:true,dereference:true});
    const current=currentAsset(), old=fs.readFileSync(oldAsset,"utf8"), stale=fs.readFileSync(staleAsset,"utf8");
    fs.writeFileSync(path.join(luaDir,"typo_corrector.lua"),old);
    fs.writeFileSync(path.join(luaDir,"user_keep.lua"),"return {preserve=true}\n");
    const custom=path.join(shared,"wanxiang_lite.custom.yaml");
    fs.appendFileSync(custom,'\n  # preserve existing user customization\n  "menu/page_size": 6\n');
    const storage=new Map(), deletions=[], marks=[];
    let deployments=0, reads=0, stats=0;
    const stderr=fs.openSync(path.join(work,"native.err"),"w");
    proc=spawn(probeFile,[shared,user],{stdio:["pipe","pipe",stderr]});
    fs.closeSync(stderr);
    const reader=readline.createInterface({input:proc.stdout});
    const lines=reader[Symbol.asyncIterator]();
    const first=await lines.next();
    assert.match(first.value,/^GRAMMAR\t/);
    console.log(first.value);
    async function ask(command) {
      proc.stdin.write(command+"\n");
      const item=await lines.next();
      if (item.done) throw Error("native engine exited: "+fs.readFileSync(path.join(work,"native.err"),"utf8"));
      return item.value;
    }
    const api = {
      Rime:{
        sharedDataDir:shared,userDataDir:user,
        deploy:async opts=>{ deployments++; assert.equal(typeof opts.fullCheck,"boolean"); assert.match(await ask(opts.fullCheck?"full":"deploy"),/^DEPLOY\t[01]$/); }
      },
      Storage:{ get:key=>storage.get(key), set:(key,value)=>storage.set(key,value) },
      FileManager:{
        statSync:p=>{stats++;try{const s=fs.statSync(p);return {size:s.size,modificationDate:s.mtimeMs}}catch{return null}},
        existsSync:fs.existsSync,
        createDirectorySync:p=>fs.mkdirSync(p,{recursive:true}),
        readAsStringSync:p=>{reads++;return fs.readFileSync(p,"utf8")},
        writeAsStringSync:(p,v)=>fs.writeFileSync(p,v),
        readDirectorySync:p=>fs.readdirSync(p).map(n=>path.join(p,n)),
        removeSync:p=>{deletions.push(p);fs.unlinkSync(p);}
      }
    };
    const trace={mark:x=>marks.push(x)};
    const prepare=(file,asset)=>loadRuntime(file,asset,api)(["wanxiang_lite"],trace);
    const marker=()=>storage.get("rime_input_method_typo_corrector_runtime_v1");
    const actual=async (label,expected,input="jintianwunalichifan")=>{
      const fields=(await ask("probe "+input)).split("\t");
      assert.equal(fields[0],"PROBE");
      assert.equal(fields[4].split("|")[0],expected);
      assert.equal(fields[5],expected);
      console.log(label,fields.slice(1,4).join(" "),fields[4].split("|")[0],"commit="+fields[5]);
      return {getProperty:k=>({rime_typo_translator:fields[1],rime_typo_filter:fields[2],rime_typo_probe:fields[3]})[k]||null};
    };
    assert.equal((await prepare(legacyRuntime,old)).ready,true);
    assert.equal(marker().version,2);
    await actual("LEGACY_127","今天无奈里吃饭");
    assert.equal((await prepare(legacyRuntime,stale)).ready,true);
    assert.equal(marker().asset,fingerprint(stale));
    assert.equal(fs.readFileSync(path.join(luaDir,"typo_corrector.lua"),"utf8"),stale);
    await actual("LEGACY_128_DISK_CHANGED_BUT_STILL_CACHED","今天无奈里吃饭");
    assert.match(await ask("full"),/^DEPLOY\t[01]$/);
    await actual("LEGACY_128_FULL_DEPLOY_STILL_CACHED","今天无奈里吃饭");
    const installer=path.join(root,"core/rime/CorrectionRuntime.ts");
    const pending=await prepare(installer,current);
    assert.ok(pending.ready && pending.changed);
    assert.equal(marker().version,2,"do not write marker before native activation");
    assert.equal(await pending.confirm({getProperty:()=>null}),false);
    assert.equal(marker().version,2,"a stale/unverified native module must not mark success");
    assert.equal(fs.existsSync(path.join(luaDir,"typo_corrector.lua")),true,"do not clean up before activation");
    console.log("MIGRATION_SOURCE",fs.readFileSync(custom,"utf8").split("\n").filter(x=>x.includes("typo_corrector")));
    console.log("MIGRATION_BUILD",fs.readFileSync(path.join(user,"build","wanxiang_lite.schema.yaml"),"utf8").split("\n").filter(x=>x.includes("typo_corrector")));
    console.log("MIGRATION_MARKS",marks.slice(-12));
    const receipt=await actual("MIGRATION_CORRECT","今天去哪里吃饭");
    assert.equal(await pending.confirm(receipt),true);
    assert.equal(marker().version,3);
    assert.equal(marker().asset,fingerprint(current));
    assert.equal(fs.existsSync(path.join(luaDir,"typo_corrector.lua")),false);
    const managedFiles=()=>fs.readdirSync(luaDir).filter(n=>/^typo_corrector(?:_v\d+_[a-f0-9]+)?\.lua$/.test(n));
    assert.equal(managedFiles().length,1);
    const installed=fs.readFileSync(custom,"utf8");
    assert.match(installed,/# preserve existing user customization/);
    assert.match(installed,/"menu\/page_size": 6/);
    assert.equal((installed.match(/lua_translator@\*typo_corrector_v/g)||[]).length,1);
    assert.equal((installed.match(/lua_filter@\*typo_corrector_v/g)||[]).length,1);
    const oldReads=reads,oldDeploys=deployments,oldStats=stats;
    const warm=await prepare(installer,current);
    assert.ok(warm.ready&&!warm.changed);
    assert.equal(await warm.confirm(receipt),true);
    assert.equal(reads,oldReads,"warm start must not scan any asset or config text");
    assert.equal(deployments,oldDeploys,"warm start must not redeploy");
    assert.equal(stats-oldStats,2,"warm start stats only current Lua/custom");
    assert.match(await ask("full"),/^DEPLOY\t[01]$/);
    await actual("AFTER_FULL_DEPLOY","今天去哪里吃饭");
    await actual("CLEAN_CONTROL","今天五点钟准时出发","jintianwudianzhongzhunshichufa");
    // New content revision and rollback to the identical prior revision.
    // This exercises the new installer in both directions, not a claim that
    // the old publicly released legacy installer can understand v3 metadata.
    const next=current+"\n-- different content revision for migration test\n";
    for(const [label,asset] of [["UPGRADE_NEXT",next],["ROLLBACK_VERSIONED",current]]) {
      const result=await prepare(installer,asset);
      assert.ok(result.ready && result.changed);
      assert.equal(await result.confirm(await actual(label,"今天去哪里吃饭")),true);
      assert.equal(marker().asset,fingerprint(asset));
      assert.equal(managedFiles().length,1);
    }
    assert.equal(await ask("restart"),"RESTART");
    const afterRestart=await prepare(installer,current);
    assert.ok(afterRestart.ready&&!afterRestart.changed);
    assert.equal(await afterRestart.confirm(await actual("AFTER_ENGINE_RESTART","今天去哪里吃饭")),true);
    assert.equal(fs.readFileSync(path.join(luaDir,"user_keep.lua"),"utf8"),"return {preserve=true}\n");
    assert.ok(deletions.every(p=>path.dirname(p)===luaDir&&/^typo_corrector(?:_v\d+_[a-f0-9]+)?\.lua$/.test(path.basename(p))));
    console.log("NATIVE_UPGRADE_PASS",JSON.stringify({deployments,managedFiles:managedFiles().length,deletedManaged:deletions.length,warmTextReads:0,warmDeploys:0,activationMarks:marks.filter(x=>x==="correction.native.active").length}));
    proc.stdin.write("quit\n"); proc.stdin.end();
    await new Promise((resolve,reject)=>proc.once("exit",code=>code===0?resolve():reject(Error("exit "+code))));
    proc=null;
  } finally {
    if(proc)proc.kill();
    fs.rmSync(work,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
