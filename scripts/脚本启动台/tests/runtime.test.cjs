const {test}=require("node:test")
const assert=require("node:assert/strict")
const {registerHooks}=require("node:module")
const path=require("node:path")
registerHooks({resolve(specifier,ctx,next){
  if(specifier==="scripting")return {url:"data:text/javascript,export const Script=globalThis.__script",shortCircuit:true}
  if(specifier.startsWith(".")&&!path.extname(specifier)&&ctx.parentURL?.startsWith("file:"))return next(specifier+".ts",ctx)
  return next(specifier,ctx)
}})
globalThis.__script={name:"脚本启动台"}
const store=new Map()
let failWrite=null,failRead=null,failRemove=null
globalThis.Storage={
  get(k){if(k===failRead)throw Error("read failed");return store.has(k)?structuredClone(store.get(k)):null},
  set(k,v){if(k===failWrite)return false;store.set(k,structuredClone(v));return true},
  remove(k){if(k!==failRemove)store.delete(k)},
  contains(k){return store.has(k)},keys(){return [...store.keys()]}
}
function image(width,height,tag){
  return {width,height,tag,renderedIn:({width,height})=>image(width,height,tag),
    croppedTo:({width,height})=>image(width,height,tag),
    preparingThumbnail:({width,height})=>image(width,height,tag),
    toPNGBase64String:()=>Buffer.from(JSON.stringify({width,height,tag})).toString("base64")}
}
globalThis.UIImage={
  fromSFSymbol:s=>s.startsWith("not.")?null:image(10,10,s),
  fromBase64String:s=>{try{const v=JSON.parse(Buffer.from(s,"base64").toString());return image(v.width,v.height,v.tag)}catch{return null}}
}
let names=["a","b","c","new"]
let dirError=false
globalThis.FileManager={
  scriptsDirectory:"/scripts",readDirectorySync(){if(dirError)throw Error("permission denied");return names},
  isLinkSync:()=>false,isDirectorySync:p=>names.includes(p.split("/").at(-1)),
  existsSync:p=>names.includes(p.split("/").at(-2))&&p.endsWith("/index.tsx"),
  isFileSync:p=>p.endsWith("/index.tsx")||p.endsWith("/script.json"),
  statSync:()=>({size:100,creationDate:10,modificationDate:20}),
  readAsStringSync:()=>JSON.stringify({icon:"star.fill",color:"#123456"})
}
const {selfTest}=require("./shared-regression.ts")
const {iconSelfTest}=require("./icon-cache-regression.ts")
const {renameSelfTest}=require("./rename-regression.ts")
const shared=require("../shared.ts"),icons=require("../icon-cache.ts"),rename=require("../rename.ts"),{commitSelection}=require("../selection.ts")
const snapshot=p=>"script-launcher:profile:v2:"+p
const journal="script-launcher:rename-journal:v1"
function reset(groups=[["a","b"],["b"],[],[]]){
  store.clear();failWrite=failRead=failRemove=null;dirError=false;names=["a","b","c","new"]
  const scan=shared.scanScripts(),catalog=scan.entries.map(shared.readItem)
  shared.PROFILES.forEach((p,i)=>assert.equal(shared.saveSelection(p,groups[i],catalog),true))
  return {scan,catalog}
}
function cache(name){icons.saveCustomIcon(name,icons.prepareIcon(image(100,100,name)))}
for(const [name,run] of [["existing layout and group regression",selfTest],["existing icon regression",iconSelfTest],["existing rename regression",renameSelfTest]]){
  test(name,async t=>{reset();const result=run();for(const c of result.tests)await t.test(c.name,()=>assert.equal(c.ok,true));assert.equal(result.ok,true)})
}
test("clear group deletes only its last-reference images",()=>{
  const {scan,catalog}=reset();cache("a");cache("b");cache("c")
  const r=commitSelection("default",["a","b"],[],scan,catalog)
  assert.equal(r.ok,true);assert.equal(r.removed,2);assert.equal(r.deleted,1);assert.equal(r.shared,1)
  assert.equal(icons.hasCustomIcon("a"),false);assert.equal(icons.hasCustomIcon("b"),true);assert.equal(icons.hasCustomIcon("c"),true)
  assert.deepEqual(shared.loadSelection("default",scan).names,[])
  assert.equal(commitSelection("A",["b"],[],scan,catalog).deleted,1);assert.equal(icons.hasCustomIcon("b"),false)
})
test("restore defaults cleans only removed images, not the additions or retained entries",()=>{
  const {scan,catalog}=reset([["a","old","b"],["b"],[],[]]);cache("old");cache("a");cache("b")
  const r=commitSelection("default",["a","old","b"],["a","c","b"],scan,catalog)
  assert.equal(r.ok,true);assert.equal(r.deleted,1);assert.equal(icons.hasCustomIcon("old"),false);assert.equal(icons.hasCustomIcon("a"),true);assert.equal(icons.hasCustomIcon("b"),true)
})
test("stale action cannot overwrite newer selection or delete images",()=>{
  const {scan,catalog}=reset();cache("a")
  assert.equal(shared.saveSelection("default",["a","c"],catalog),true)
  const r=commitSelection("default",["a","b"],["b"],scan,catalog)
  assert.equal(r.ok,false);assert.deepEqual(r.names,["a","c"]);assert.equal(icons.hasCustomIcon("a"),true)
})
test("failed selection write preserves image",()=>{
  const {scan,catalog}=reset();cache("a");failWrite=snapshot("default")
  const r=commitSelection("default",["a","b"],["b"],scan,catalog)
  assert.equal(r.ok,false);assert.equal(r.blocked,true);assert.equal(icons.hasCustomIcon("a"),true)
})
test("unknown other group protects removed image",()=>{
  const {scan,catalog}=reset();cache("a");failRead=snapshot("C")
  const r=commitSelection("default",["a","b"],["b"],scan,catalog)
  assert.equal(r.ok,true);assert.ok(r.warning);assert.equal(icons.hasCustomIcon("a"),true)
})
test("image removal failure reports retained cache without resurrecting selection",()=>{
  const {scan,catalog}=reset();cache("a");failRemove="script-launcher:custom-icon:v1:a"
  const r=commitSelection("default",["a","b"],["b"],scan,catalog)
  assert.equal(r.ok,true);assert.equal(r.failed,1);assert.deepEqual(shared.loadSelection("default",scan).names,["b"])
  assert.equal(icons.hasCustomIcon("a"),true)
})
test("malformed journal blocks configuration changes",()=>{
  const {scan,catalog}=reset();cache("a");store.set(journal,{bad:true})
  assert.ok(rename.renamePending().error);assert.equal(commitSelection("default",["a","b"],["b"],scan,catalog).ok,false);assert.equal(icons.hasCustomIcon("a"),true)
})
test("rename journal preserves source and resumes after partial write",()=>{
  const {scan,catalog}=reset([["old","a"],["old"],[],[]]);cache("old");failWrite=snapshot("A")
  assert.throws(()=>rename.beginRename(scan,catalog,"old","new"))
  assert.ok(rename.renamePending());assert.deepEqual(shared.loadSelection("default",scan).names,["new","a"])
  assert.deepEqual(shared.loadSelection("A",scan).names,["old"]);assert.equal(icons.hasCustomIcon("old"),true);assert.equal(icons.hasCustomIcon("new"),true)
  failWrite=null;assert.equal(rename.resumeRename(scan,catalog),true)
  assert.equal(rename.renamePending(),null);assert.deepEqual(shared.loadSelection("A",scan).names,["new"]);assert.equal(icons.hasCustomIcon("old"),false)
})
test("rename rejects diverged group without further writes",()=>{
  const {scan,catalog}=reset([["old","a"],["old"],[],[]]);cache("old");failWrite=snapshot("A")
  assert.throws(()=>rename.beginRename(scan,catalog,"old","new"));failWrite=null
  assert.equal(shared.saveSelection("A",["c"],catalog),true)
  assert.throws(()=>rename.resumeRename(scan,catalog));assert.equal(icons.hasCustomIcon("old"),true);assert.ok(rename.renamePending())
})
test("rename journal write failure leaves source untouched",()=>{
  const {scan,catalog}=reset([["old","a"],["old"],[],[]]);cache("old");failWrite=journal
  assert.throws(()=>rename.beginRename(scan,catalog,"old","new"))
  assert.deepEqual(shared.loadSelection("default",scan).names,["old","a"]);assert.equal(icons.hasCustomIcon("old"),true);assert.equal(icons.hasCustomIcon("new"),false)
})
test("incomplete directory cannot mutate profiles",()=>{
  const {scan,catalog}=reset();cache("a");assert.equal(commitSelection("default",["a","b"],[],{...scan,skipped:1},catalog).ok,false);assert.equal(icons.hasCustomIcon("a"),true)
})
test("widget snapshot resolution uses no filesystem and preserves legacy selection",()=>{
  store.clear();dirError=false;names=["a","b","c","new"];const scan=shared.scanScripts();const catalog=scan.entries.map(shared.readItem)
  store.set("script-launcher:selected-scripts:v1",["b","a"])
  assert.equal(shared.syncProfiles(scan,catalog),null)
  dirError=true
  assert.deepEqual(shared.resolveWidgetScripts("default").items.map(x=>x.name),["b","a"])
  assert.deepEqual(shared.widgetSyncReport().groups[0].selected,["b","a"])
})

test("absent group snapshot protects removed image",()=>{
  const {scan,catalog}=reset();cache("a");store.delete(snapshot("C"))
  const r=commitSelection("default",["a","b"],["b"],scan,catalog)
  assert.equal(r.ok,true);assert.ok(r.warning);assert.equal(icons.hasCustomIcon("a"),true)
})
test("image URL import checks empty body and keeps image request headers",async()=>{
  const original=globalThis.fetch
  let request
  try{
    globalThis.fetch=async(url,options)=>{
      request={url,options}
      return {ok:true,status:200,headers:{get:()=>null},data:async()=>null}
    }
    await assert.rejects(icons.pickIcon("url","https://example.com/icon.png"),/图片响应为空/)
    assert.equal(request.options.headers.Referer,"https://example.com/")
    assert.match(request.options.headers.Accept,/image/)
    await assert.rejects(icons.pickIcon("url","http://example.com/icon.png"),/HTTPS/)
  }finally{globalThis.fetch=original}
})

test("editable list uses modern observable data and subscribes to changes",()=>{
  const source=require("node:fs").readFileSync(path.join(__dirname,"../index.tsx"),"utf8")
  assert.match(source,/confirmationAction:\s*<EditButton\s*\/>/)
  assert.match(source,/ForEach data=\{rows\} editActions=\{canEdit\?"all":null\}/)
  assert.match(source,/rows\.subscribe\(listener\)/)
  assert.match(source,/rows\.unsubscribe\(listener\)/)
  assert.match(source,/apply\(next,current\.names\)/)
  assert.doesNotMatch(source,/ForEach count=|itemBuilder=|toggleEditing|\.value\s*=/)
})
test("native row deletion and movement preserve identity and persist through existing commit",()=>{
  const {selectionRows,nativeSelection}=require("../selection.ts")
  const {scan,catalog}=reset([["a","b","c"],["b"],[],[]]);cache("a");cache("b")
  const rows=selectionRows("default",["a","b","c"])
  const next=nativeSelection("default",["a","b","c"],[rows[2],rows[1]])
  assert.deepEqual(next,["c","b"])
  const result=commitSelection("default",["a","b","c"],next,scan,catalog)
  assert.equal(result.ok,true);assert.equal(result.deleted,1);assert.equal(icons.hasCustomIcon("b"),true)
  assert.deepEqual(shared.loadSelection("default",scan).names,["c","b"])
})
test("native events reject wrong group, unknown and duplicate rows",()=>{
  const {selectionRows,nativeSelection,sameSelectionRows}=require("../selection.ts")
  const rows=selectionRows("default",["a","b"])
  assert.equal(nativeSelection("A",["a","b"],rows),null)
  assert.equal(nativeSelection("default",["a","b"],[rows[0],rows[0]]),null)
  assert.equal(nativeSelection("default",["a","b"],selectionRows("default",["c"])),null)
  assert.deepEqual(nativeSelection("default",["a","b"],[]),[])
  assert.equal(sameSelectionRows(rows,selectionRows("default",["a","b"])),true)
  assert.equal(sameSelectionRows(rows,selectionRows("A",["a","b"])),false)
})
