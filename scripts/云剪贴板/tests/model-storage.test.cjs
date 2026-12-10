// Pure model and local-storage contract tests. Uses a temporary host directory,
// not the real Scripting app-group storage or the production server.
const test=require("node:test"),assert=require("node:assert/strict")
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path")
const model=require(process.env.CLOUD_CLIP_MODEL_BUNDLE)
const {DownloadStore,sameSource}=require(process.env.CLOUD_CLIP_DOWNLOAD_BUNDLE)
test("message and download indexes preserve identity, order and size compatibility",()=>{
 const c={id:1,type:"file",room:"default",timestamp:10,name:"报告.PDF",cache:"fixture",size:5};
 const other={...c,id:2,room:"other"},f={id:"f",data:c},duplicate={id:"duplicate",data:c},g={id:"g",data:other};
 const index=model.favoriteIndex([f,duplicate,g]);
 assert.equal(index.messages.get(model.messageKey(c)),f);assert.equal(index.messages.get(model.messageKey(other)),g);
 assert.ok(index.files.has("fixture"));
 const source={base:"http://fixture.invalid",room:"default",cache:"fixture",name:"报告.PDF",size:5}
 const files=[{id:"bad",source,incomplete:true},{id:"different",source:{...source,size:8},incomplete:false},{id:"match",source,incomplete:false},{id:"older",source:{...source,size:undefined},incomplete:false}];
 const local=model.downloadIndex(files)
 for(const target of [source,{...source,size:8},{...source,size:7},{...source,size:undefined},{...source,base:"http://other.invalid"},{...source,room:"other"}]){
  assert.equal(model.lookupDownload(local,target),files.find(f=>!f.incomplete&&sameSource(f.source,target)));
 }
 const rows=[{id:3,room:"default",type:"text",timestamp:30,content:"English first line"},{id:4,room:"default",type:"text",timestamp:20,content:"https://example.invalid"},c];
 assert.deepEqual(model.filterMessages(rows,[f]," english ","text").history.map(c=>c.id),[3]);
 assert.deepEqual(model.filterMessages(rows,[f],"","link").history.map(c=>c.id),[4]);
 assert.deepEqual(model.filterMessages(rows,[{id:"new",data:{...c,id:7,timestamp:50} }],"报告","file").history.map(c=>c.id),[7,1]);
 assert.equal(model.filterMessages(rows,[f],"PDF","all").favorites[0],f);
})
test("download snapshot enumerates root once and preserves guarded local operations",async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"clip-storage-fixture-"));
 let rootReads=0;const stat=async p=>{try{return await fs.lstat(p)}catch(e){if(e.code==="ENOENT")return null;throw e}};
 global.FileManager={
  isLink:async p=>!!(await stat(p))?.isSymbolicLink(),exists:async p=>!!await stat(p),
  isDirectory:async p=>!!(await stat(p))?.isDirectory(),isFile:async p=>!!(await stat(p))?.isFile(),
  stat:async p=>fs.lstat(p),readDirectory:async p=>{if(p===root)rootReads++;return fs.readdir(p)},
  createDirectory:(p,recursive)=>fs.mkdir(p,{recursive}),readAsString:p=>fs.readFile(p,"utf8"),
  writeAsString:(p,s)=>fs.writeFile(p,s),writeAsData:(p,data)=>fs.writeFile(p,data.bytes),
  rename:(a,b)=>fs.rename(a,b),remove:p=>fs.rm(p,{recursive:true})
 };
 const store=new DownloadStore(root),source={base:"http://fixture.invalid",room:"default",cache:"abc",name:"test.txt",size:5};
 const data={size:5,bytes:Buffer.from("hello")};
 try{
  const saved=await store.put(source,data);assert.equal(saved.incomplete,false);
  const duplicate=await store.put(source,data);assert.equal(duplicate.id,saved.id);
  const stage=path.join(root,"w-1796820000000-fixture");await fs.mkdir(stage);
  rootReads=0;const snapshot=await store.snapshot();
  assert.equal(rootReads,1);assert.equal(snapshot.files.length,1);assert.equal(snapshot.pending,1);assert.equal(snapshot.locked,false);
  console.log("PERF_DOWNLOAD_SNAPSHOT root_enumerations",rootReads);
  assert.equal((await store.find(source,saved.id)).id,saved.id);
  await store.withFile(saved.id,async f=>assert.equal(await fs.readFile(f.path,"utf8"),"hello"));
  await fs.mkdir(path.join(root,".mutation-lock"));assert.equal((await store.snapshot()).locked,true);assert.equal(await store.resetLock(),true);
  const cleared=await store.discardStages(["w-1796820000000-fixture"]);assert.equal(cleared.count,1);
  // A foreign item in a managed folder must not be deleted by bulk cleanup.
  const unexpected=path.join(root,saved.id,"foreign.txt");await fs.writeFile(unexpected,"keep");
  const refused=await store.clear([saved]);assert.equal(refused.failed,1);assert.equal(await fs.readFile(unexpected,"utf8"),"keep");
  await fs.unlink(unexpected);const removed=await store.clear([saved]);assert.equal(removed.count,1);
  assert.equal((await store.snapshot()).files.length,0);
 }finally{await fs.rm(root,{recursive:true,force:true})}
})
