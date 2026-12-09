export const editableFunctions=["dnat","dns","dhcp_static","mac_comment","simple_qos","mac_qos","acl_mac"] as const;
export function isEditableFunction(s:string){return editableFunctions.some(f=>f===s);}
export function ruleId(v:unknown){if(typeof v!=="number"&&typeof v!=="string")return null;const s=String(v);return /^(0|[1-9]\d*)$/.test(s)&&Number.isSafeInteger(Number(s))?s:null;}
export type Mode="salt"|"salt-md5"|"md5";
export type Profile={base:string;username:string;password:string;mode:Mode};
const KEY="ikuai.profile.v1";
export const blank:Profile={base:"",username:"admin",password:"",mode:"salt"};
export function normalize(s:string){const b=s.trim().replace(/\/+$/,"");if(!/^https?:\/\/[A-Za-z0-9.\-\[\]:]+$/i.test(b))throw Error("输入完整的 HTTP/HTTPS 管理地址，不包含路径");const u=new URL(b);if(!u.hostname||u.username||u.password||u.pathname!=="/"||u.search||u.hash)throw Error("管理地址无效");return u.origin;}
export function readProfile():Profile{try{const p=JSON.parse(Keychain.get(KEY)||"null");if(p&&typeof p.base==="string"&&typeof p.password==="string"&&p.password&&typeof p.username==="string"&&p.username.trim()&&["salt","salt-md5","md5"].includes(p.mode))return {base:normalize(p.base),username:p.username.trim(),password:p.password,mode:p.mode};}catch{}return {...blank};}
export function saveProfile(p:Profile){if(!Keychain.set(KEY,JSON.stringify(p)))throw Error("钥匙串保存失败");}
export function clearProfile(){Keychain.remove(KEY);if(Keychain.get(KEY))throw Error("钥匙串清除失败");}
export function loginBody(p:Profile){const data=Data.fromRawString(p.password);if(!data)throw Error("密码编码失败");const md5=Crypto.md5(data).toHexString().toLowerCase();let pass=md5;if(p.mode!=="md5"){const salted=Data.fromRawString("salt_11"+(p.mode==="salt"?p.password:md5));if(!salted)throw Error("密码编码失败");pass=salted.toBase64String();}return {username:p.username,passwd:md5,pass,remember_password:""};}
export function record(v:unknown):v is Record<string,any>{return !!v&&typeof v==="object"&&!Array.isArray(v);}
export function numeric(v:unknown):number|undefined{if(typeof v!=="number"&&(typeof v!=="string"||!/^[-+]?\d+(?:\.\d+)?$/.test(v.trim())))return undefined;const n=Number(v);return Number.isFinite(n)?n:undefined;}
function statusCode(v:unknown){const n=numeric(v);return n!==undefined&&Number.isSafeInteger(n)?n:undefined;}
class SessionExpired extends Error{}
function expired(j:any){return [j?.code,j?.Result].some(v=>{const n=statusCode(v);return n===1008||n===10014;});}
function success(j:any){return record(j)&&(j.Result!==undefined?statusCode(j.Result)===30000&&(j.code===undefined||statusCode(j.code)===0):statusCode(j.code)===0);}
export function unwrap(j:unknown){
 if(!record(j))throw Error("响应结构无效");
 if(expired(j))throw new SessionExpired("会话已过期");
 if(success(j)){const data=j.Result!==undefined?j.Data:j.results;if(data===undefined||data===null)throw Error("响应缺少数据");return data;}
 throw Error("接口拒绝请求（代码 "+String(statusCode(j.Result)??statusCode(j.code)??"未知")+"）");
}
const redirectStatus=(status:number)=>[301,302,303,307,308].includes(status);
export function redirectTarget(from:string,location:string|null){if(!location)return null;try{const u=new URL(location,from);if(!["http:","https:"].includes(u.protocol)||u.username||u.password)return null;return u;}catch{return null;}}
export function upgradeOrigin(from:string,location:string|null){const a=new URL(from),b=redirectTarget(from,location);return b&&a.protocol==="http:"&&b.protocol==="https:"&&a.hostname===b.hostname?b.origin:null;}
function redirectLabel(from:string,location:string|null){const u=redirectTarget(from,location);return u?u.origin+u.pathname:"未获得有效 Location";}
async function probe(base:string){let target:string|null=null;const r=await fetch(base+"/",{method:"GET",timeout:8,shouldAllowRedirect:async req=>{target=req.url;return false;}});return {status:r.status,location:r.headers.get("location")||target};}
export class Client{
 private cookie="";private pending:Promise<void>|null=null;private generation=0;private p:Profile;
 constructor(p:Profile){this.p={...p,base:normalize(p.base)};}
 get base(){return this.p.base;}
 async discover(){if(!this.p.base.startsWith("http:"))return;const r=await probe(this.p.base);if(!redirectStatus(r.status))return;const next=upgradeOrigin(this.p.base+"/",r.location);if(next){this.p.base=next;return;}const target=redirectTarget(this.p.base+"/",r.location);if(!target||target.origin!==this.p.base)throw Error("管理地址发生跨站重定向，未发送凭据");}
 private async post(path:string,body:any,cookie="",allowUpgrade=true):Promise<{j:any;cookies:Response["cookies"]}>{
  const url=this.p.base+path;const headers:Record<string,string>={"Content-Type":"application/json","Accept":"application/json","Origin":this.p.base,"Referer":this.p.base+"/"};if(cookie)headers.Cookie=cookie;
  let target:string|null=null;
  const r=await fetch(url,{method:"POST",headers,body:JSON.stringify(body),timeout:12,shouldAllowRedirect:async req=>{target=req.url;return false;}});
  if(redirectStatus(r.status)){
   const location=r.headers.get("location")||target;
   const next=upgradeOrigin(url,location);
   if(next&&allowUpgrade&&path==="/Action/login"&&!cookie){this.p.base=next;return this.post(path,body,"",false);}
   const info=path+" HTTP "+r.status+" → "+redirectLabel(url,location);
   if(path==="/Action/call"){const u=redirectTarget(url,location);if(u&&u.origin===this.p.base&&(/^\/(?:login(?:\.html)?|index(?:\.html)?)?\/?$/i.test(u.pathname)))throw new SessionExpired(info+"（登录会话无效）");}
   throw Error(info+"；未自动转发凭据");
  }
  if(r.status===401)throw new SessionExpired(path+" HTTP 401：会话失效");
  if(!r.ok)throw Error(path+" HTTP "+r.status);
  let j:any;try{j=await r.json();}catch{throw Error(path+" 未返回 JSON，请确认管理地址及固件");}
  return {j,cookies:r.cookies||[]};
 }
 async login(){if(this.pending)return this.pending;this.pending=(async()=>{this.cookie="";await this.discover();const {j,cookies}=await this.post("/Action/login",loginBody(this.p));if(statusCode(j?.Result)!==10000)throw Error("登录失败（代码 "+String(statusCode(j?.Result)??"未知")+"），检查账号、密码及认证模式");const c=cookies.find(x=>x.name==="sess_key");if(!c||!c.value||/[\r\n;]/.test(c.value))throw Error("登录成功但未收到有效会话 Cookie");if(c.isSecure&&this.p.base.startsWith("http:"))throw Error("服务要求 HTTPS");this.cookie="sess_key="+c.value;this.generation++;})();try{await this.pending;}finally{this.pending=null;}}
 async show(func:string,param:Record<string,any>){if(!this.cookie)await this.login();const gen=this.generation;const request=()=>this.post("/Action/call",{func_name:func,action:"show",param},this.cookie);try{return unwrap((await request()).j);}catch(e){if(!(e instanceof SessionExpired))throw e;if(this.generation===gen)await this.login();try{return unwrap((await request()).j);}catch(retryError){if(retryError instanceof SessionExpired&&this.generation===gen+1)this.cookie="";throw retryError;}}}
 private async mutate(func:string,action:string,param:Record<string,unknown>){
  if(!this.cookie)await this.login();
  const gen=this.generation;
  try{
   const {j}=await this.post("/Action/call",{func_name:func,action,param},this.cookie);
   if(expired(j))throw new SessionExpired("会话已过期，请刷新后重新操作");
   if(success(j))return;
   throw Error("操作未确认成功（代码 "+String(statusCode(j?.Result)??statusCode(j?.code)??"未知")+"），请刷新核对");
  }catch(e){if(e instanceof SessionExpired&&this.generation===gen)this.cookie="";throw e;}
 }
 async changeRule(func:string,action:"up"|"down"|"del",id:string|number){
  if(!isEditableFunction(func)||!["up","down","del"].includes(action))throw Error("不支持的规则操作");
  const key=ruleId(id);if(key===null)throw Error("无效规则 ID");
  if(func==="acl_mac")await this.requireBlacklist();
  await this.mutate(func,action,{id:key});
 }
 async saveRule(func:string,action:"add"|"edit",param:Record<string,unknown>){
  if(!isEditableFunction(func)||!["add","edit"].includes(action))throw Error("不支持的编辑操作");
  if(action==="edit"&&ruleId(param.id)===null)throw Error("无效规则 ID");
  if(action==="add"&&param.id!==undefined)throw Error("新增不能包含 ID");
  if(func==="acl_mac")await this.requireBlacklist();
  await this.mutate(func,action,param);
 }
 async aclMode(){const d=await this.show("acl_mac",{TYPE:"acl_mac"});const n=statusCode(d?.acl_mac);if(n!==0&&n!==1)throw Error("未知 MAC 访问控制模式");return n;}
 private async requireBlacklist(){if(await this.aclMode()!==0)throw Error("当前为白名单模式，不执行黑名单操作");}
 async createBackup(){await this.mutate("backup","create",{});}
 async reboot(){await this.mutate("reboots","reboots",{});this.cookie="";}
 async list(func:string,param:Record<string,any>={},dataKey="data",totalKey="total"):Promise<ListResult>{
  const rows:Record<string,any>[]=[];const seen=new Set<string>();let total:number|null=null;
  for(let i=0;i<50;i++){
   const d=await this.show(func,{TYPE:"data,total",...param,limit:rows.length+",100"});
   const page=d?.[dataKey];const count=statusCode(d?.[totalKey]);
   if(!Array.isArray(page)||!page.every(record))throw Error("列表响应缺少有效 "+dataKey+" 数组");
   if(count===undefined||count<0||total!==null&&count!==total)return {rows,total,complete:false};
   total=count;
   for(const row of page){const id=isEditableFunction(func)?ruleId(row.id):null;const key=id===null?canonical(row):"rule:"+id;if(isEditableFunction(func)&&id===null||seen.has(key))return {rows,total,complete:false};seen.add(key);rows.push(row);}
   if(rows.length>=total||page.length<100)return {rows,total,complete:rows.length===total};
  }
  return {rows,total,complete:false};
 }
}
export type ListResult={rows:Record<string,any>[];total:number|null;complete:boolean};
export function canonical(x:any):string{if(Array.isArray(x))return "["+x.map(canonical).join(",")+"]";if(x&&typeof x==="object")return "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}";return JSON.stringify(x)??"undefined";}
export const err=(e:unknown)=>e instanceof Error?e.message:"请求失败";
export function value(v:any):string{if(v===null||v===undefined||v==="")return "—";if(typeof v==="object")return "结构化数据";return String(v);}
export function rate(v:any){if(v===null||v===undefined||v==="")return "—";const n=numeric(v);if(n===undefined||n<0)return "—";return n>=1048576?(n/1048576).toFixed(2)+" MiB/s":(n/1024).toFixed(1)+" KiB/s";}
export function bytes(v:any){if(v===null||v===undefined||v==="")return "—";const n=numeric(v);if(n===undefined||n<0)return "—";return n>=1073741824?(n/1073741824).toFixed(2)+" GiB":(n/1048576).toFixed(1)+" MiB";}
export function duration(v:any){if(v===undefined||v===null||v==="")return "—";const n=numeric(v);if(n===undefined||n<0)return value(v);return Math.floor(n/86400)+" 天 "+Math.floor(n%86400/3600)+" 小时 "+Math.floor(n%3600/60)+" 分钟";}
export function deviceName(x:any){return String(x.comment||x.termname||x.hostname||x.ip_addr||x.ipv6_addr||x.ipv6||"未知终端");}
