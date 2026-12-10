// Run against an esbuild-transpiled api.ts (no native UI runtime required).
const test=require('node:test'),assert=require('node:assert/strict')
const api=require(process.env.CLOUD_CLIP_API_BUNDLE)
const p={base:'http://fixture.invalid',key:'',room:'default'}
let calls=[],answer,discoverResult={server:"ws://fixture.invalid/push"},health={status:"healthy",upgradePending:false},readiness={status:"ready"}
global.fetch=async (url,options)=>{calls.push({path:url.slice(p.base.length),method:options.method,body:options.body&&JSON.parse(options.body)});return new Response(JSON.stringify(url.endsWith("/health")?health:url.endsWith("/ready")?readiness:url.includes("/server?")?discoverResult:answer),{status:200})}
test('spaces use stable IDs and permissions, not display names',async()=>{
 answer={spaces:[{id:'default',name:'默认空间'},{id:'s-1',name:'开发',pinned:true,order:7}],canManage:true}
 const j=await api.listSpaces(p)
 assert.equal(j.canManage,true);assert.equal(j.spaces[1].id,'s-1');assert.equal(api.spaceName(j.spaces,'s-1'),'开发');assert.equal(j.spaces[0].order,0);assert.equal(calls.at(-1).path,'/spaces')
 answer={spaces:[{id:'s-1',name:'同名'},{id:'s-1',name:'重复'}],canManage:false}
 await assert.rejects(api.listSpaces(p),/空间标识无效/)
})
test('create, update, delete and move use exact v1.2.4 requests',async()=>{
 answer={status:'success'}
 await api.createSpace(p,' 测试 ');assert.deepEqual(calls.at(-1),{path:'/spaces',method:'POST',body:{name:'测试'}})
 await api.updateSpace(p,'s-1',{name:'开发2',order:2,pinned:false});assert.deepEqual(calls.at(-1).body,{id:'s-1',name:'开发2',order:2,pinned:false});assert.equal(calls.at(-1).method,'PATCH')
 await api.moveClip(p,{id:5,type:'text',room:'default'},'s-1');assert.deepEqual(calls.at(-1),{path:'/spaces/move',method:'POST',body:{id:5,from:'default',to:'s-1'}})
 await api.deleteSpace(p,'s-1');assert.equal(calls.at(-1).path,'/spaces?id=s-1')
 const n=calls.length;assert.throws(()=>api.deleteSpace(p,'default'));assert.throws(()=>api.updateSpace(p,'default',{name:'oops'}));assert.throws(()=>api.updateSpace(p,'s-1',{order:-1}));assert.throws(()=>api.moveClip(p,{id:5,room:'default'},'default'));assert.equal(calls.length,n)
})
test('file filter merges favorite-only files and deduplicates history',()=>{
 const f={id:1,type:'file',room:'default',timestamp:100,name:'a',cache:'abc',size:1}
 const g={...f,id:2,cache:'def'}
 assert.deepEqual(api.mergeFiles([f,{id:3,type:'text',room:'default',timestamp:99,content:'x'}],[{data:f},{data:g}]).map(x=>x.id),[2,1])
})
test('deleted space never verifies into a different space',async()=>{
 answer={spaces:[{id:'default',name:'默认空间'}],canManage:true}
 const n=calls.length;await assert.rejects(api.verifyProfile({...p,room:'deleted'}),api.MissingSpaceError);assert.equal(calls.length,n+3)
})

test("health and readiness must pass before authenticating or opening a socket",async()=>{
 const n=calls.length;health={status:"healthy",upgradePending:true};
 await assert.rejects(api.verifyProfile(p),/尚未就绪或正在升级/);
 assert.deepEqual(calls.slice(n).map(x=>x.path).sort(),["/health","/ready"]);
 health={status:"healthy",upgradePending:false};readiness={status:"not_ready"};
 await assert.rejects(api.checkService(p),/尚未就绪/);
 readiness={status:"ready"};
})
test("deadline bounds a stalled body, even if native request never resolves",async()=>{
 let aborted=false;
 await assert.rejects(api.bounded(()=>new Promise(()=>{}),10,"测试",()=>aborted=true),api.ConnectionTimeout);
 assert.equal(aborted,true);
})

test("explicit settings admission resolves a missing space without a duplicate catalog request",async()=>{
 answer={spaces:[{id:"s2",name:"开发"}],canManage:true};
 const n=calls.length,result=await api.verifyProfile({...p,room:"deleted"},undefined,true);
 assert.equal(result.profile.room,"s2");
 assert.equal(calls.slice(n).filter(x=>x.path==="/spaces").length,1);
 assert.ok(calls.slice(n).some(x=>x.path==="/server?room=s2&batch=1"));
})
