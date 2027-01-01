const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { stripTypeScriptTypes } = require("node:module");

const root = path.join(__dirname, "..");

function load(relative, exportsList, overrides = {}) {
  let code = fs.readFileSync(path.join(root, relative), "utf8");
  code = code.replace(/^import\b[\s\S]*?;\s*/gm, "");
  code = stripTypeScriptTypes(code, { mode: "transform" });
  code = code.replace(/\bexport\s+(?=(?:async\s+)?(?:class|function|const|let|var)\b)/g, "");
  const scope = vm.createContext({
    console, Promise, Intl, Date, Math, Set, Map, Uint8Array,
    setTimeout, clearTimeout, TYPO_CORRECTOR_FINGERPRINT: "5:abcd", ...overrides
  });
  const statement = "\nglobalThis.__exports = {" + exportsList.join(",") + "};";
  vm.runInContext(code + statement, scope, { filename: relative, timeout: 1000 });
  return scope.__exports;
}

test("production typo-correction Lua: trigger, ranking and guard simulation", () => {
  const original = fs.readFileSync(path.join(root, "core/rime/CorrectionAsset.ts"), "utf8");
  const embeddedLua = /^export const TYPO_CORRECTOR_LUA = `([\s\S]*?)`;\s*$/m.exec(original);
  assert.ok(embeddedLua, "must extract exactly the production Lua source");

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "rime-correction-"));
  try {
    const correctorPath = path.join(temp, "typo_corrector.lua");
    fs.writeFileSync(correctorPath, embeddedLua[1]);
    const result = spawnSync("luajit", [
      path.join(__dirname, "correction_simulation.lua"), correctorPath
    ], { encoding: "utf8", timeout: 15000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, (result.stdout || "") + (result.stderr || ""));
    assert.match(result.stdout, /^CORRECTION_SIM_PASS assertions=\d+/m);
    const context = spawnSync("luajit", [
      path.join(__dirname, "context_graph_simulation.lua"), correctorPath, temp
    ], { encoding: "utf8", timeout: 15000 });
    if (context.error) throw context.error;
    assert.equal(context.status, 0, (context.stdout || "") + (context.stderr || ""));
    assert.match(context.stdout, /^CONTEXT_GRAPH_SIM_PASS dictionary_rows=30000/m);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("correction registration patches custom.yaml once and preserves existing patch entries", () => {
  const { ensureCorrectionRegistration } = load(
    "core/rime/CorrectionRuntime.ts",
    ["ensureCorrectionRegistration"],
    { Path: { join: (...parts) => parts.join("/"), dirname: (p) => p.split("/").slice(0, -1).join("/") },
      TYPO_CORRECTOR_LUA: "-- test asset" }
  );

  const empty = ensureCorrectionRegistration("");
  assert.equal(empty.changed, true);
  assert.match(empty.text, /patch:\n {2}"engine\/translators\/@before 0": lua_translator@\*typo_corrector_v5_abcd\n/);
  assert.match(empty.text, /"engine\/filters\/@before 0": lua_filter@\*typo_corrector_v5_abcd\*preferred_filter\n/);

  const old = ensureCorrectionRegistration('patch:\n  "engine/translators/@before 0": lua_translator@*typo_corrector\n  "engine/filters/@before 0": lua_filter@*existing\n');
  assert.equal(old.changed,true);
  assert.equal(old.text.match(/lua_translator@\*typo_corrector_v5_abcd/g).length,1);
  assert.match(old.text, /"engine\/filters\/@before 1": lua_filter@\*typo_corrector_v5_abcd\*preferred_filter/);
  const again = ensureCorrectionRegistration(empty.text);
  assert.equal(again.changed, false);
  assert.equal(again.text, empty.text);
  const previous = empty.text.replaceAll("typo_corrector_v5_abcd", "typo_corrector_v10_1234") + "  # typo_corrector_v10_1234 stays in comments\n";
  const migrated = ensureCorrectionRegistration(previous);
  assert.equal(migrated.text, empty.text + "  # typo_corrector_v10_1234 stays in comments\n");
  assert.equal(ensureCorrectionRegistration(migrated.text).changed, false);


  const existing = ensureCorrectionRegistration(
    "patch:\n  \"engine/translators/@before 0\": lua_translator@*other\n  translator/enable_correction: true\n"
  );
  assert.equal(existing.changed, true);
  assert.match(existing.text, /"engine\/translators\/@before 1": lua_translator@\*typo_corrector_v5_abcd/);
  assert.match(existing.text, /translator\/enable_correction: true/);

  assert.throws(
    () => ensureCorrectionRegistration("patch: { translator/enable_correction: true }\n"),
    /行内 patch/
  );
});

test("correction runtime is fail-open and wired only for qwerty layout", () => {
  const runtime = fs.readFileSync(path.join(root, "core/rime/CorrectionRuntime.ts"), "utf8");
  assert.match(runtime, /catch \{[\s\S]*ready: false, changed: false/);
  const coordinator = fs.readFileSync(
    path.join(root, "keyboard/runtime/RimeRuntimeCoordinator.ts"), "utf8");
  assert.match(coordinator, /chineseLayout === "qwerty"[\s\S]*prepareCorrectionRuntime/);
});


test("lazy prefix buckets preserve all 30,000 original correction dictionary rows", () => {
  const original = fs.readFileSync(path.join(root, "core/rime/CorrectionAsset.ts"), "utf8");
  const data=original.slice(original.indexOf("local DATA = {"),original.indexOf("local SYLLABLE_DATA"));
  const rows=data.match(/^[a-z]+\|[^|\r\n]+\|[\d.]+$/gm);
  assert.equal(rows.length,30000);
  assert.equal(new Set(rows.map(row=>row.split("|",1)[0])).size,30000);
  const digest=createHash("sha256").update(rows.sort().join("\n"),"utf8").digest("hex");
  assert.equal(digest,"f43afa12de3e7c6230b3a8b4ee384182a2eb0cb417ab8d117b2d56bd6c91ac51");
  assert.equal((data.match(/^  \["[a-z]+"\] = \[\[$/gm)||[]).length,1623);
});

test("Lite prediction is idempotent, uses vendor modules, preserves explicit switches and other schemas", () => {
  const {ensureCorrectionRegistration:f} = load("core/rime/CorrectionRuntime.ts",["ensureCorrectionRegistration"]);
  const base="schema:\n  schema_id: wanxiang_lite\n";
  const init=f("",base);
  for (const v of ["lua_processor@*wanxiang.user_predict*P","lua_translator@*wanxiang.user_predict*T","lua_filter@*wanxiang.user_predict*F"])
    assert.equal(init.text.split(v).length,2);
  assert.match(init.text,/options: \[user_predict_post, user_predict_reorder, user_predict_off\]/);
  assert.equal(f(init.text,base).text,init.text);
  assert.doesNotMatch(f("").text,/user_predict/);
  const own='patch:\n  "switches/@next": {options: [user_predict_off, user_predict_post], reset: 0}\n';
  assert.equal(f(own,base).text.split("user_predict_off").length,2);
  const custom='patch:\n  "switches/@next": {name: custom_flag, reset: 0}\n';
  const combined=f(custom,base).text;
  assert.equal(combined.match(/"switches\/@next"/g).length,1);
  assert.ok(combined.includes("custom_flag")&&combined.includes("user_predict_post"));
  const added=f("",base+'engine:\n  processors:\n    - lua_processor@*wanxiang.user_predict*P\n');
  assert.ok(!added.text.includes("user_predict*P"));
});

test("Google TSI adjacent prior is reproducible from held-out training count provenance", () => {
  const src=fs.readFileSync(path.join(root,"core/rime/CorrectionAsset.ts"),"utf8");
  const adj=Object.fromEntries([...src.split("local ADJ = {")[1].split("local ALPHA =")[0].matchAll(/([a-z])\s*=\s*"([a-z]+)"/g)].map(m=>[m[1],m[2]]));
  const body=src.split("local PHYSICAL_LOG_PRIOR = {")[1].split("local function adjacent_evidence")[0];
  const actual={};
  for (const row of body.matchAll(/([a-z])=\{([^}]+)\}/g)) {
    actual[row[1]]=Object.fromEntries([...row[2].matchAll(/([a-z])=([-0-9.]+)/g)].map(m=>[m[1],Number(m[2])]));
  }
  const lines=fs.readFileSync(path.join(root,"tests/google-tsi-train-confusion.csv"),"utf8").trim().split(/\r?\n/).map(x=>x.split(","));
  const header=lines.shift(),counts=Object.fromEntries(lines.map(row=>[row[0],Object.fromEntries(header.slice(1).map((v,i)=>[v,Number(row[i+1])]))]));
  let count=0,total=0;
  for(const o of Object.keys(adj)) for(const k of adj[o]){count+=counts[k][o];total+=counts[k].total;}
  const pooled=count/total;
  for(const o of Object.keys(adj)) for(const k of adj[o]) {
    const prob=(counts[k][o]+100*pooled)/(counts[k].total+100);
    const value=Math.max(-1.5,Math.min(1.5,Math.log(prob/pooled)));
    assert.ok(Math.abs(value-actual[o][k])<=0.00000501,`directional prior ${o}←${k}`);
  }
  assert.notEqual(actual.e.w,actual.w.e,"substitutions directional");
});
