export type Profile={base:string;key:string;room:string};
export type Clip={id:number;type:"text"|"file";room?:string;timestamp?:number;content?:string;name?:string;size?:number;cache?:string;expire?:number};
export type Favorite={id:string;type:string;content:string;createTime:number;data:Clip};
export type Room={name:string;messageCount:number;deviceCount:number};
export const DEFAULT="", enc=encodeURIComponent;
export const scope=(s:string)=>s||"default";
export const baseOf=(s:string)=>{const v=s.trim().replace(/\/+$/,"");if(!/^https?:\/\/[a-zA-Z0-9.\-:\[\]]+(?:\/[a-zA-Z0-9._~-]+)*$/.test(v)||v.includes(".."))throw Error("请输入有效 HTTP 或 HTTPS 服务地址");return v;};
export function readProfile():Profile{try{const p=JSON.parse(Keychain.get("cloud-clip.profile")||"null");if(p&&typeof p.base==="string"&&typeof p.key==="string")return {base:baseOf(p.base),key:p.key,room:scope(p.room||"")};}catch{}return {base:DEFAULT,key:"",room:"default"};}
export function save(p:Profile){if(!Keychain.set("cloud-clip.profile",JSON.stringify(p),{accessibility:"unlocked_this_device"}))throw Error("钥匙串保存失败");}
export class AuthError extends Error {}
export class HttpError extends Error {constructor(readonly status:number){super(status===404?"服务器返回 HTTP 404（内容不存在或已过期）":"服务器返回 HTTP "+status);}}
export function errorMessage(e:unknown){return e instanceof Error?e.message:"操作失败，请检查网络";}
export async function req(p:Profile,path:string,method="GET",body?:string|FormData,contentType?:string,timeout=20){
 if(!p.base)throw Error("请先配置服务地址");
 const headers:Record<string,string>={"Accept":"application/json"};if(p.key)headers.Authorization="Bearer "+p.key;if(contentType)headers["Content-Type"]=contentType;
 let r;try{r=await fetch(p.base+path,{method,headers,body,timeout,allowInsecureRequest:p.base.startsWith("http:"),shouldAllowRedirect:async()=>false});}catch{throw Error("网络请求失败，请检查服务地址与局域网连接");}
 if(r.status===401||r.status===403)throw new AuthError("认证失败或没有房间权限（HTTP "+r.status+"）");if(!r.ok)throw new HttpError(r.status);return r;
}
export const roomQuery=(room:string)=>"?room="+enc(scope(room));
export async function discover(p:Profile){const j=await(await req(p,"/server"+roomQuery(p.room)+"&batch=1")).json();if(j?.auth&&!p.key)throw new AuthError("服务器要求密码，请在设置中输入");const expected=p.base.replace(/^http/,"ws")+"/push";if(typeof j?.server!=="string"||j.server.split("?")[0]!==expected)throw Error("服务器返回了不同的 WebSocket 地址；请检查反向代理配置");return {url:expected+"?batch=1&room="+enc(scope(p.room))+(p.key?"&auth="+enc(p.key):""),roomList:j?.config?.server?.roomList!==false};}
export async function verifyProfile(p:Profile){const info=await discover(p);await req(p,"/favorites"+roomQuery(p.room));return info;}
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
