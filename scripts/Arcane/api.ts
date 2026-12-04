export type Profile = {base:string; key:string; agent:string};
export const DEFAULT_BASE="http://arcane.example:3552";
export function readProfile():Profile {
 try {const p=JSON.parse(Keychain.get("arcane.profile")||"null");if(p&&typeof p.base==="string"&&typeof p.key==="string"&&typeof p.agent==="string"&&p.key&&p.agent){normalizeBase(p.base);validateKey(p.key);return p;}}catch{}
 return {base:DEFAULT_BASE,key:"",agent:"0"};
}
export function normalizeBase(s:string):string {
 const b=s.trim().replace(/\/+$/,"").replace(/\/api$/,"");
 if(!/^https?:\/\/[A-Za-z0-9.\-\[\]:]+$/i.test(b))throw Error("请输入完整的 HTTP 或 HTTPS 服务地址（不含路径、账号或参数）");
 const u=new URL(b);if(!u.hostname||u.username||u.password||u.pathname!=="/"||u.search||u.hash||!["http:","https:"].includes(u.protocol))throw Error("服务地址无效");
 return b;
}
export function validateKey(key:string){if(typeof key!=="string"||!key||/[\x00-\x20\x7f]/.test(key))throw Error("请先设置有效 API Key");return key;}
export function saveProfile(p:Profile){if(!Keychain.set("arcane.profile",JSON.stringify(p)))throw Error("钥匙串保存失败");}
export function clearProfile(){Keychain.remove("arcane.profile");if(Keychain.get("arcane.profile"))throw Error("钥匙串凭据未能清除");}
export function pathSegment(v:string){if(typeof v!=="string"||!v.trim()||v==="."||v===".."||/[\x00-\x20\x7f]/.test(v))throw Error("资源标识无效");return encodeURIComponent(v);}
export function agentPath(p:Profile,part:string){return "/agents/"+pathSegment(p.agent)+"/"+part;}
export function cid(p:Profile,id:string){return agentPath(p,"containers/"+pathSegment(id));}
export async function request(p:Profile,path:string,method="GET",body?:any,raw=false):Promise<any>{
 validateKey(p.key);
 const opts:any={method,headers:{"X-Api-Key":p.key,"Accept":raw?"text/plain":"application/json"},timeout:60,handleRedirect:async()=>null};
 if(body!==undefined){opts.headers["Content-Type"]="application/json";opts.body=JSON.stringify(body);}
 const r=await fetch(normalizeBase(p.base)+"/api"+path,opts);
 if(r.status===401)throw Error("401：API Key 无效或已过期");
 if(r.status===403)throw Error("403：API Key 缺少当前操作权限");
 if(!r.ok)throw Error("Arcane 请求失败（HTTP "+r.status+"）");
 const t=await r.text();
 if(raw)return t;
 if(!t.trim()){if(method.toUpperCase()==="GET")throw Error("服务器返回空读取响应");return {};}
 let j:any;try{j=JSON.parse(t);}catch{throw Error("服务器未返回有效 JSON");}
 if(!j||typeof j!=="object"||Array.isArray(j))throw Error("服务器响应不是 JSON 对象");
 if(j.success===false)throw Error("Arcane 返回操作失败");
 return j;
}
export function listIdentity(path:string,item:any){const isVolume=/\/volumes(?:\?|$)/.test(path);if(!item||typeof item!=="object"||Array.isArray(item))throw Error("列表条目格式无效");const id=isVolume?item.name:item.id;if(typeof id!=="string"||!id.trim()||id==="."||id==="..")throw Error("列表资源标识缺失或无效");return id;}
export async function listAll(p:Profile,path:string,call=request):Promise<any[]>{
 let rows:any[]=[],start=0;const seen=new Set<string>();
 for(let page=0;page<100;page++){
  const r=await call(p,path+(path.includes("?")?"&":"?")+"start="+start+"&limit=50");
  if(!Array.isArray(r.data)||!r.pagination||typeof r.pagination.hasNextPage!=="boolean")throw Error("列表响应格式不匹配");
  if(r.failedEnvironments?.length)throw Error("部分环境读取失败，请检查 Agent 状态");
  for(const item of r.data){const id=listIdentity(path,item);if(seen.has(id))throw Error("分页返回重复数据");seen.add(id);rows.push(item);}
  if(!r.pagination.hasNextPage)return rows;
  if(!r.data.length)throw Error("分页无进展");start+=r.data.length;
 }throw Error("列表超过安全分页上限");
}
export const containers=(p:Profile)=>listAll(p,agentPath(p,"containers"));
// In-flight sharing is for read-only display requests, never mutation preconditions.
function coalescedReader<K extends object,V>(read:(key:K)=>Promise<V>){
 const pending=new WeakMap<K,Promise<V>>();
 return (key:K,fresh=false):Promise<V>=>{
  const previous=pending.get(key);if(previous&&!fresh)return previous;
  const next=(async()=>{if(previous)try{await previous;}catch{}return read(key);})();
  pending.set(key,next);
  const clear=()=>{if(pending.get(key)===next)pending.delete(key);};
  void next.then(clear,clear);return next;
 };
}
export const displayContainers=coalescedReader(containers);
export async function testDisplayReads(){
 let calls=0;const waits:{resolve:(v:number)=>void,reject:(e:Error)=>void}[]=[];
 const read=coalescedReader<object,number>(()=>{calls++;return new Promise((resolve,reject)=>waits.push({resolve,reject}));});
 const p={},q={};const a=read(p),b=read(p);if(a!==b||calls!==1)throw Error("display read not shared");
 const next=read(p,true),joined=read(p);if(next===a||joined!==next||calls!==1)throw Error("fresh display read not queued");
 waits[0].resolve(1);if(await a!==1||await b!==1)throw Error("first display result");await Promise.resolve();if(Number(calls)!==2)throw Error("fresh request count");
 waits[1].resolve(2);if(await next!==2||await joined!==2)throw Error("fresh result");await Promise.resolve();
 const c=read(p),d=read(q);if(c===next||c===d||Number(calls)!==4)throw Error("display read cached or profile mixed");
 const recovered=read(p,true);waits[2].reject(Error("expected failure"));try{await c;}catch{}await Promise.resolve();if(Number(calls)!==5)throw Error("fresh request blocked by failed read");
 waits[3].resolve(3);waits[4].resolve(4);if(await d!==3||await recovered!==4)throw Error("profile/recovery result");return 4;
}

export const detail=async(p:Profile,id:string)=>{const d=(await request(p,cid(p,id))).data;if(!d||d.id!==id)throw Error("容器详情身份不匹配");return d;};
export const actionNames:Record<string,string>={start:"启动",stop:"停止",restart:"重启",pause:"暂停",unpause:"恢复",redeploy:"重新部署",delete:"删除"};
export function actionsFor(c:any):string[]{
 const s=typeof c?.state==="string"?c.state:c?.state?.status;
 if(s==="running")return ["stop","restart","pause",...(c.redeployDisabled?[]:["redeploy"])];
 if(s==="paused")return ["unpause"];
 if(["exited","created","dead","stopped"].includes(s))return ["start","delete"];
 return [];
}
export async function lifecycle(p:Profile,id:string,action:string){
 const path=cid(p,id);
 if(action==="delete")return request(p,path+"?force=false&volumes=false","DELETE");
 if(action==="redeploy")return request(p,path+"/redeploy","POST");
 if(!["start","stop","restart","pause","unpause"].includes(action))throw Error("不支持的操作");
 return request(p,path+"?action="+action,"POST");
}
export function nameOf(c:any):string{return String(c?.name||c?.names?.[0]||c?.repoTags?.[0]||c?.repo||c?.id||"未命名").replace(/^\//,"");}
export function stateOf(c:any):string{return typeof c?.state==="string"?c.state:String(c?.state?.status||c?.status||"unknown");}
export function stateGroup(s:string){return s==="running"?"running":["exited","stopped"].includes(s)?"stopped":"other";}
export function matchesState(s:string,filter:string){return filter==="all"||stateGroup(s)===filter;}
export function isProtectedContainer(c:any){return !c||nameOf(c).toLowerCase()==="arcane"||/getarcaneapp\/(manager|arcane)(?::|@|$)/i.test(String(c.image||""))||String(c.labels?.["com.getarcaneapp.arcane"])==="true";}
export function isProtectedProject(x:any){return !x?.id||!x?.name||x.isArchived||x.gitOpsManagedBy||x.redeployDisabled||/arcane/i.test(x.name)||/getarcaneapp\/(manager|arcane)/i.test(x.composeContent||"");}
export function stateLabel(s:string):string{return ({running:"运行中",exited:"已停止",stopped:"已停止",paused:"已暂停",restarting:"重启中",created:"已创建",dead:"异常",unhealthy:"不健康"} as any)[s]||s;}
export function stateColor(s:string):any{return s==="running"?"systemGreen":s==="paused"||s==="restarting"?"systemOrange":s==="dead"||s==="unhealthy"?"systemRed":"secondaryLabel";}
export function bytes(n:any):string{if(typeof n!=="number"||n<0||!Number.isFinite(n))return "—";let u=0;const units=["B","KB","MB","GB","TB"];while(n>=1024&&u<4){n/=1024;u++;}return n.toFixed(u?1:0)+" "+units[u];}
export function portText(p:any){return (p.publicPort?((p.ip||"")+":"+p.publicPort+" → "):"")+p.privatePort+"/"+p.type;}
export async function selfTest(){
 const p={base:DEFAULT_BASE,key:"mock",agent:"0"};let count=0;
 const rows=await listAll(p,"/agents/0/containers",async(_p,path)=>{count++;return {data:[{id:String(count)}],pagination:{hasNextPage:count===1}}});
 if(rows.length!==2||count!==2)throw Error("pagination");
 if(actionsFor({state:"running"}).includes("delete")||actionsFor({state:"paused"}).join()!=="unpause"||actionsFor({state:"exited"}).join()!=="start,delete")throw Error("action guard");
 if(["created","dead","paused","restarting","unknown"].some(x=>!matchesState(x,"other")||matchesState(x,"stopped"))||!matchesState("running","running")||!matchesState("exited","stopped"))throw Error("state filter partition");
 if(cid(p,"a/b")!=="/agents/0/containers/a%2Fb"||normalizeBase(DEFAULT_BASE+"/api/")!==DEFAULT_BASE)throw Error("path");
 let invalid=false;try{normalizeBase("http://x@evil");}catch{invalid=true;}if(!invalid)throw Error("URL validation");for(const x of ["http://","http://host:65536","http://:80","http://host:abc"]){let bad=false;try{normalizeBase(x);}catch{bad=true;}if(!bad)throw Error("invalid origin accepted");}let invalidKey=false;try{validateKey("a\rb");}catch{invalidKey=true;}if(!invalidKey)throw Error("header validation");
 let duplicate=false;try{await listAll(p,"/x",async()=>({data:[{id:"same"}],pagination:{hasNextPage:true}}));}catch{duplicate=true;}if(!duplicate)throw Error("duplicate page");for(const bad of [null,{}, {name:"no-id"},{id:".."}]){let rejected=false;try{await listAll(p,"/agents/0/containers",async()=>({data:[bad],pagination:{hasNextPage:false}}));}catch{rejected=true;}if(!rejected)throw Error("invalid list row");}if(listIdentity("/agents/0/volumes",{name:"data"})!=="data")throw Error("volume identity");for(const id of [".","..","a\nb",""]){let rejected=false;try{cid(p,id);}catch{rejected=true;}if(!rejected)throw Error("path traversal");}
 const configured=readProfile();const server=normalizeBase(configured.base);const r=await fetch(server+"/api/openapi.json",{timeout:20,handleRedirect:async()=>null});if(!r.ok)throw Error("无法读取当前服务器 OpenAPI");const j=await r.json();
 const required=[["/agents","get"],["/agents/{id}/containers","get"],["/agents/{id}/containers/{containerId}","get"],["/agents/{id}/containers/{containerId}","post"],["/agents/{id}/containers/{containerId}","delete"],["/agents/{id}/containers/{containerId}/redeploy","post"],["/agents/{id}/containers/{containerId}/logs/download","get"],...["projects","images","networks","volumes"].map(x=>["/agents/{id}/"+x,"get"])];
 required.push(...[["containers","post"],["containers/{containerId}/config","get"],["containers/{containerId}/config","put"],["containers/{containerId}/autoupdate","put"],["containers/{containerId}/processes","get"],["containers/{containerId}/update","post"],["projects/{projectId}","get"],["projects/{projectId}","post"],["projects/{projectId}/deploy","post"],["images/{imageId}","get"],["images/{imageId}","delete"],["images/pull","post"],["images/updates/check/{imageId}","post"],["networks/{networkId}","get"],["networks/{networkId}","delete"],["networks","post"],["volumes/{volumeName}","get"],["volumes/{volumeName}","delete"],["volumes","post"]].map(([k,m])=>["/agents/{id}/"+k,m]));
 required.push(...[["projects","post"],["projects/{projectId}","patch"],["projects/{projectId}/compose","get"],["projects/{projectId}/runtime","get"],["projects/{projectId}/workspace","get"],["projects/{projectId}/workspace","patch"],["projects/{projectId}/workspace/file","get"],["system/docker/info","get"],["system/df","get"],["containers/counts","get"]].map(([k,m])=>["/agents/{id}/"+k,m]));
 required.push(["/agents/{id}/activities","get"],["/agents/{id}/activities/{activityId}","get"]);
 const missing=required.filter(([k,m])=>!j.paths?.[k]?.[m]);
 let authRejected=false;try{await request({...p,base:server,key:"arcane-selftest-invalid",agent:configured.agent},agentPath(configured,"containers"));}catch(e){authRejected=String(e).includes("401");}if(!authRejected)throw Error("unauthenticated request not rejected");
 const probeKey="arcane.selftest."+Date.now();let secureStore=false;try{secureStore=Keychain.set(probeKey,"temporary")&&Keychain.get(probeKey)==="temporary";}finally{Keychain.remove(probeKey);}
 if(!secureStore)throw Error("Keychain roundtrip failed");
 if(missing.length)throw Error("API 路由缺失: "+JSON.stringify(missing));
 const schemas=j.components?.schemas||{};
 return {version:j.info?.version,http:r.status,checks:12,routes:required.length,missing,secureStore,authenticationRejected:authRejected,contracts:{editRestart:schemas.ContainerHostConfigEdit?.properties?.restartPolicy,pullResponse:Object.keys(j.paths["/agents/{id}/images/pull"].post.responses||{}),pullContent:Object.keys(j.paths["/agents/{id}/images/pull"].post.responses?.["200"]?.content||{}),networkBody:schemas.Network?.properties?.options?.$ref,portBindings:schemas.ContainerHostConfigCreate?.properties?.portBindings,exposedPorts:schemas.Container?.properties?.exposedPorts}};
}

async function consumeNDJSON(reader:any,onLog:(s:string)=>void=()=>{}){
 const decoder=new TextDecoder();let pending="",activityId="";
 function line(t:string){if(t.length>1048576)throw Error("流响应单行超过限制");if(!t.trim())return false;const j=JSON.parse(t);if(!j||typeof j!=="object"||Array.isArray(j))throw Error("流响应格式错误");if(j.error)throw Error("服务端流式操作失败，请查看 Arcane 活动记录");if(j.activityId)activityId=String(j.activityId);if(typeof j.log==="string")onLog(j.log);return j.done===true;}
 try{while(true){const {done,value}=await reader.read();if(done){pending+=decoder.decode();if(pending&&line(pending))return {activityId};throw Error("连接结束但未收到完成事件，请核对活动记录，勿直接重试");}pending+=decoder.decode(chunkBytes(value),{stream:true});let i:number;while((i=pending.indexOf("\n"))>=0){const t=pending.slice(0,i);pending=pending.slice(i+1);if(line(t))return {activityId};}if(pending.length>1048576)throw Error("流响应单行超过限制");}}finally{try{await reader.cancel();}catch{}try{reader.releaseLock();}catch{}}
}
export async function streamAction(p:Profile,path:string,body:any,onLog?:(s:string)=>void){
 validateKey(p.key);
 const r=await fetch(normalizeBase(p.base)+"/api"+path,{method:"POST",headers:{"X-Api-Key":p.key,"Content-Type":"application/json","Accept":"application/x-ndjson"},body:JSON.stringify(body),timeout:900,handleRedirect:async()=>null});
 if(!r.ok)throw Error("流式请求失败（HTTP "+r.status+"）");
 return consumeNDJSON(r.body.getReader(),onLog);
}
export async function testStream(){
 const enc=new TextEncoder();
 function mock(chunks:string[]){let n=0;return {read:async()=>n<chunks.length?{done:false,value:enc.encode(chunks[n++])}:{done:true},cancel:async()=>{},releaseLock:()=>{}}}
 const logs:string[]=[];const r=await consumeNDJSON(mock(['{"activityId":"a"}\n{"lo','g":"ok"}\n{"done":true}\n']),s=>logs.push(s));if(r.activityId!=="a"||logs[0]!=="ok")throw Error("NDJSON split");
 for(const lines of [['{"error":"fail"}\n'],['{"log":"incomplete"}\n'],['null\n'],['{"log":"'+ "x".repeat(1048577)+'"}\n{"done":true}\n']]){let rejected=false;try{await consumeNDJSON(mock(lines));}catch{rejected=true;}if(!rejected)throw Error("stream failure guard");}
 return 5;
}

function chunkBytes(value:any):Uint8Array{if(value instanceof Uint8Array)return value;if(typeof value?.toUint8Array==="function")return value.toUint8Array();throw Error("不支持的网络数据块");}
async function readTail(reader:any,lineCount:number,maxChars=262144,maxBytes=64*1024*1024){
 const decoder=new TextDecoder();let buffer="",totalBytes=0,truncated=false;
 try{while(true){const {done,value}=await reader.read();if(done)break;const chunk=chunkBytes(value);totalBytes+=chunk.length;if(totalBytes>maxBytes)throw Error("历史日志超过 64 MiB 下载上限，请使用实时日志或官方网页下载");buffer+=decoder.decode(chunk,{stream:true});if(buffer.length>maxChars){buffer=buffer.slice(-maxChars);truncated=true;}}
 buffer+=decoder.decode();const lines=buffer.replace(/\r?\n$/,"").split(/\r?\n/);return {text:lines.slice(-lineCount).join("\n").slice(-maxChars),totalBytes,truncated:truncated||lines.length>lineCount};
 }finally{try{await reader.cancel();}catch{}try{reader.releaseLock();}catch{}}
}
export async function logTail(p:Profile,id:string,n:number,signal?:any){
 validateKey(p.key);const r=await fetch(normalizeBase(p.base)+"/api"+cid(p,id)+"/logs/download",{headers:{"X-API-Key":p.key},handleRedirect:async()=>null,timeout:120,signal});
 if(!r.ok)throw Error("日志请求失败（HTTP "+r.status+"）");
 return readTail(r.body.getReader(),Math.max(1,Math.min(2000,Math.floor(n)||200)));
}
export async function testTail(){
 const enc=new TextEncoder(),chunks=["one\n","two\n","three\nfour"],reader={read:async()=>chunks.length?{done:false,value:enc.encode(chunks.shift()!)}:{done:true},cancel:async()=>{},releaseLock:()=>{}};
 const r=await readTail(reader,2,100);if(r.text!=="three\nfour"||!r.truncated)throw Error("日志尾部错误");const a=["one\ntwo\nthree\n"],mock={read:async()=>a.length?{done:false,value:enc.encode(a.shift()!)}:{done:true},cancel:async()=>{},releaseLock:()=>{}};const v=await readTail(mock,2,100);if(v.text!=="two\nthree")throw Error("尾部换行计数错误");let capped=false,closed=false;try{await readTail({read:async()=>({done:false,value:enc.encode("12345")}),cancel:async()=>{closed=true;},releaseLock:()=>{}},1,100,4);}catch(e){capped=String(e).includes("下载上限");}if(!capped||!closed)throw Error("日志下载上限或释放失败");return 3;
}

export const errorText=(e:any)=>String(e?.message||e);
