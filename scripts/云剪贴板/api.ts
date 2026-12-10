export type Profile={base:string;key:string;room:string};
export type Clip={id:number;type:"text"|"file";room?:string;timestamp?:number;content?:string;name?:string;size?:number;cache?:string;expire?:number};
export type Favorite={id:string;type:string;content:string;createTime:number;data:Clip};
export type Space={id:string;name:string;pinned:boolean;order:number};
export type SpaceList={spaces:Space[];canManage:boolean};
export const DEFAULT="", enc=encodeURIComponent;
export const scope=(s:string)=>s||"default";
export const baseOf=(s:string)=>{const v=s.trim().replace(/\/+$/,"");if(!/^https?:\/\/[a-zA-Z0-9.\-:\[\]]+(?:\/[a-zA-Z0-9._~-]+)*$/.test(v)||v.includes(".."))throw Error("请输入有效 HTTP 或 HTTPS 服务地址");return v;};
export function readProfile():Profile{try{const p=JSON.parse(Keychain.get("cloud-clip.profile")||"null");if(p&&typeof p.base==="string"&&typeof p.key==="string")return {base:baseOf(p.base),key:p.key,room:scope(p.room||"")};}catch{}return {base:DEFAULT,key:"",room:"default"};}
export function save(p:Profile){if(!Keychain.set("cloud-clip.profile",JSON.stringify(p),{accessibility:"unlocked_this_device"}))throw Error("钥匙串保存失败");}
export class AuthError extends Error {}
export class HttpError extends Error {constructor(readonly status:number){super(status===404?"服务器返回 HTTP 404（内容不存在或已过期）":"服务器返回 HTTP "+status);}}
export function errorMessage(e:unknown){return e instanceof Error?e.message:"操作失败，请检查网络";}
export async function req(p:Profile,path:string,method="GET",body?:string|FormData,contentType?:string,timeout=20,signal?:AbortSignal){
 if(!p.base)throw Error("请先配置服务地址");
 const headers:Record<string,string>={"Accept":"application/json"};if(p.key)headers.Authorization="Bearer "+p.key;if(contentType)headers["Content-Type"]=contentType;
 let r;try{r=await fetch(p.base+path,{method,headers,body,timeout,signal,allowInsecureRequest:p.base.startsWith("http:"),shouldAllowRedirect:async()=>false});}catch{throw Error("网络请求失败，请检查服务地址与局域网连接");}
 if(r.status===401||r.status===403)throw new AuthError("认证失败或没有空间权限（HTTP "+r.status+"）");if(!r.ok)throw new HttpError(r.status);return r;
}
export const roomQuery=(room:string)=>"?room="+enc(scope(room));
// Bound both the HTTP request and the response-body decode. Native timeout
// alone is not a deadline for the complete connection workflow.
export class ConnectionTimeout extends Error {}
export function bounded<T>(work:()=>Promise<T>,ms:number,label:string,abort?:()=>void,signal?:AbortSignal):Promise<T>{
 return new Promise<T>((resolve,reject)=>{
  let settled=false;
  let timer:ReturnType<typeof setTimeout>;
  function finish(ok:boolean,value:unknown){if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener("abort",cancel);if(ok)resolve(value as T);else reject(value);}
  function cancel(){finish(false,new ConnectionTimeout(label+"已取消"));}
  timer=setTimeout(()=>{finish(false,new ConnectionTimeout(label+"超时"));abort?.();},ms);
  if(signal?.aborted){cancel();return;}
  signal?.addEventListener("abort",cancel,{once:true});
  Promise.resolve().then(()=>{if(signal?.aborted)throw new ConnectionTimeout(label+"已取消");return work();}).then(value=>finish(true,value),error=>finish(false,error));
 });
}
export async function getJSON(p:Profile,path:string,signal?:AbortSignal,ms=5000){
 const controller=new AbortController();
 const cancel=()=>controller.abort();
 if(signal?.aborted)throw new ConnectionTimeout("连接已取消");
 signal?.addEventListener("abort",cancel,{once:true});
 try{return await bounded(async()=>{const r=await req(p,path,"GET",undefined,undefined,Math.max(1,Math.ceil(ms/1000)),controller.signal);return await r.json();},ms,"服务请求",cancel,controller.signal);}
 finally{signal?.removeEventListener("abort",cancel);controller.abort();}
}
export async function checkService(p:Profile,signal?:AbortSignal){
 const [health,ready]=await Promise.all([getJSON(p,"/health",signal),getJSON(p,"/ready",signal)]);
 if(health?.status!=="healthy"||health?.upgradePending===true||ready?.status!=="ready")throw Error("服务器尚未就绪或正在升级");
 return health.version;
}
export async function discover(p:Profile,signal?:AbortSignal){const j=await getJSON(p,"/server"+roomQuery(p.room)+"&batch=1",signal);if(j?.auth&&!p.key)throw new AuthError("服务器要求密码，请在设置中输入");const expected=p.base.replace(/^http/,"ws")+"/push";if(typeof j?.server!=="string"||j.server.split("?")[0]!==expected)throw Error("服务器返回了不同的 WebSocket 地址；请检查反向代理配置");return {url:expected+"?batch=1&room="+enc(scope(p.room))+(p.key?"&auth="+enc(p.key):""),roomList:j?.config?.server?.roomList!==false};}
export async function listSpaces(p:Profile,signal?:AbortSignal):Promise<SpaceList>{
 const j=await getJSON(p,"/spaces",signal);
 if(!Array.isArray(j?.spaces)||typeof j.canManage!=="boolean")throw Error("空间列表格式异常，请使用 Cloud Clip v1.2.4 或兼容服务");
 const seen=new Set<string>(),spaces:Space[]=[];
 for(const raw of j.spaces){if(!raw||typeof raw.id!=="string"||!raw.id||typeof raw.name!=="string"||!raw.name||seen.has(raw.id))throw Error("空间标识无效");seen.add(raw.id);spaces.push({id:raw.id,name:raw.name,pinned:raw.pinned===true,order:Number.isSafeInteger(raw.order)?raw.order:0});}
 return {spaces,canManage:j.canManage};
}
export function spaceName(spaces:Space[],id:string){return spaces.find(s=>s.id===scope(id))?.name||(scope(id)==="default"?"默认空间":"原空间不可用");}
export class MissingSpaceError extends Error{constructor(){super("当前空间已删除或不可访问，请选择可用空间");}}
export async function verifyProfile(p:Profile,signal?:AbortSignal){
 const controller=new AbortController(),cancel=()=>controller.abort();
 if(signal?.aborted)throw new ConnectionTimeout("连接已取消");
 signal?.addEventListener("abort",cancel,{once:true});
 try{return await bounded(async()=>{
  await checkService(p,controller.signal);
  const catalog=await listSpaces(p,controller.signal);
  if(!catalog.spaces.some(s=>s.id===scope(p.room)))throw new MissingSpaceError();
  const info=await discover(p,controller.signal);
  return {...info,...catalog};
 },8000,"服务可用性检查",cancel,controller.signal);}
 finally{signal?.removeEventListener("abort",cancel);controller.abort();}
}
async function spaceMutation(p:Profile,path:string,method:string,body?:object){const result=await(await req(p,path,method,body===undefined?undefined:JSON.stringify(body),body===undefined?undefined:"application/json")).json();if(result?.status!=="success")throw Error("未确认空间操作完成，请刷新核对");return result;}
export function createSpace(p:Profile,name:string){const value=name.trim();if(!value||Array.from(value).length>80)throw Error("请输入 1 至 80 个字符的空间名称");return spaceMutation(p,"/spaces","POST",{name:value});}
export function updateSpace(p:Profile,id:string,change:{name?:string;pinned?:boolean;order?:number}){if(!id||id==="default")throw Error("默认空间受保护");if(change.name!==undefined&&(!change.name.trim()||Array.from(change.name.trim()).length>80))throw Error("空间名称无效");if(change.order!==undefined&&(!Number.isInteger(change.order)||change.order<0||change.order>1000000))throw Error("排序必须是 0 至 1000000 的整数");return spaceMutation(p,"/spaces","PATCH",{id,...change,...(change.name!==undefined?{name:change.name.trim()}:{})});}
export function deleteSpace(p:Profile,id:string){if(!id||id==="default")throw Error("默认空间不可删除");return spaceMutation(p,"/spaces?id="+enc(id),"DELETE");}
export function moveClip(p:Profile,c:Clip,to:string){const from=scope(c.room||p.room);if(!Number.isSafeInteger(c.id)||c.id<=0||!to||from===to)throw Error("移动目标无效");return spaceMutation(p,"/spaces/move","POST",{id:c.id,from,to});}
export function mergeFiles(rows:Clip[],favorites:Favorite[]){return merge(rows.filter(c=>c.type==="file"),favorites.filter(f=>f.data.type==="file").map(f=>f.data));}

export function clip(v:any):Clip|null{if(!v||!Number.isSafeInteger(v.id)||!["text","file"].includes(v.type))return null;if(typeof v.room!=="string"||!Number.isFinite(v.timestamp)||v.timestamp<0)return null;if(v.type==="text"&&v.content!==undefined&&typeof v.content!=="string")return null;if(v.type==="file"&&(typeof v.name!=="string"||typeof v.cache!=="string"||!Number.isSafeInteger(v.size)||v.size<0))return null;return {id:v.id,type:v.type,room:scope(v.room),timestamp:v.timestamp,content:v.type==="text"?(v.content||""):undefined,name:v.type==="file"?v.name:undefined,cache:v.type==="file"?v.cache:undefined,size:v.type==="file"?v.size:undefined,expire:Number.isFinite(v.expire)?v.expire:undefined};}
export function merge(old:Clip[],v:any[]){const m=new Map(old.map(x=>[x.id,x]));for(const x of v){const c=clip(x);if(c)m.set(c.id,c);}return Array.from(m.values()).sort((a,b)=>(b.timestamp||0)-(a.timestamp||0)||b.id-a.id);}
export function parseFavorite(v:any):Favorite|null{const c=clip(v?.data);if(!c||typeof v.id!=="string"||!v.id)return null;return {id:v.id,type:c.type,content:typeof v.content==="string"?v.content:"",createTime:Number.isFinite(v.createTime)?v.createTime:0,data:c};}
export function favoriteMatches(f:Favorite,c:Clip){return scope(f.data.room||"")===scope(c.room||"")&&f.data.id===c.id;}
export function updateExisting(old:Clip[],v:any){if(!v||!Number.isSafeInteger(v.id))return old;return old.map(c=>{if(c.id!==v.id||v.type!==undefined&&v.type!==c.type||v.room!==undefined&&(typeof v.room!=="string"||scope(v.room)!==scope(c.room||"")))return c;return clip({...c,...v})||c;});}
export function fileProtected(favorites:Favorite[],c:Clip){return c.type==="file"&&!!c.cache&&favorites.some(f=>f.data.type==="file"&&f.data.cache===c.cache);}
export function expired(c:Clip,protectedFile=false,now=Math.floor(Date.now()/1000)){return c.type==="file"&&!protectedFile&&typeof c.expire==="number"&&c.expire>0&&c.expire<=now;}
export function classify(c:Clip):"text"|"link"|"file"{return c.type==="file"?"file":/^https?:\/\/\S+$/i.test((c.content||"").trim())?"link":"text";}
export function filterClips(c:Clip,query:string,kind:"all"|"text"|"link"|"file"){return (kind==="all"||classify(c)===kind)&&(c.content||c.name||"").toLowerCase().includes(query.trim().toLowerCase());}
export function fileIcon(c:Clip){if(c.type!=="file")return classify(c)==="link"?"link":"text.alignleft";const name=(c.name||"").toLowerCase();if(/\.(png|jpg|jpeg|gif|heic|webp|svg)$/.test(name))return "photo";if(/\.(zip|tar|gz|7z|rar)$/.test(name))return "archivebox";if(/\.(mp3|m4a|wav|flac|aac)$/.test(name))return "waveform";if(/\.(mp4|mov|mkv|avi)$/.test(name))return "film";if(/\.(pdf|txt|md|docx?|rtf)$/.test(name))return "doc.text";return "doc.fill";}
