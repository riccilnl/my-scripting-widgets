export type Mode="salt"|"salt-md5"|"md5";
export type Profile={base:string;username:string;password:string;mode:Mode};
const KEY="ikuai.profile.v1";
export const DEFAULT_BASE="";
export const blank:Profile={base:DEFAULT_BASE,username:"admin",password:"",mode:"salt"};
export function normalize(s:string){const b=s.trim().replace(/\/+$/,"");if(!/^https?:\/\/[A-Za-z0-9.\-\[\]:]+$/i.test(b))throw Error("输入完整的 HTTP/HTTPS 管理地址，不包含路径");const u=new URL(b);if(!u.hostname||u.username||u.password||u.pathname!=="/"||u.search||u.hash)throw Error("管理地址无效");return u.origin;}
export function readProfile():Profile{try{const p=JSON.parse(Keychain.get(KEY)||"null");if(p&&p.password&&p.username&&["salt","salt-md5","md5"].includes(p.mode)){normalize(p.base);return p;}}catch{}return {...blank};}
export function saveProfile(p:Profile){if(!Keychain.set(KEY,JSON.stringify(p)))throw Error("钥匙串保存失败");}
export function clearProfile(){Keychain.remove(KEY);if(Keychain.get(KEY))throw Error("钥匙串清除失败");}
export function loginBody(p:Profile){const data=Data.fromRawString(p.password);if(!data)throw Error("密码编码失败");const md5=Crypto.md5(data).toHexString().toLowerCase();let pass=md5;if(p.mode!=="md5"){const salted=Data.fromRawString("salt_11"+(p.mode==="salt"?p.password:md5));if(!salted)throw Error("密码编码失败");pass=salted.toBase64String();}return {username:p.username,passwd:md5,pass,remember_password:""};}
export function unwrap(j:any){if(!j||typeof j!=="object"||Array.isArray(j))throw Error("响应结构无效");if([1008,10014].includes(Number(j.code??j.Result)))throw new SessionExpired("会话已过期");if(Number(j.Result)===30000){if(j.Data===undefined)throw Error("响应缺少 Data");return j.Data;}if(j.code!==undefined&&Number(j.code)===0&&j.results!==undefined)return j.results;throw Error("接口拒绝请求（代码 "+String(j.Result??j.code??"未知")+"）");}
class SessionExpired extends Error{}
const redirectStatus=(status:number)=>[301,302,303,307,308].includes(status);
export function redirectTarget(from:string,location:string|null){if(!location)return null;try{const u=new URL(location,from);if(!["http:","https:"].includes(u.protocol)||u.username||u.password)return null;return u;}catch{return null;}}
export function upgradeOrigin(from:string,location:string|null){const a=new URL(from),b=redirectTarget(from,location);return b&&a.protocol==="http:"&&b.protocol==="https:"&&a.hostname===b.hostname?b.origin:null;}
function redirectLabel(from:string,location:string|null){const u=redirectTarget(from,location);return u?u.origin+u.pathname:"未获得有效 Location";}
async function probe(base:string){let target:string|null=null;const r=await fetch(base+"/",{method:"GET",timeout:8,shouldAllowRedirect:async req=>{target=req.url;return false;}});return {status:r.status,location:r.headers.get("location")||target};}
export class Client{
 private cookie="";private pending:Promise<void>|null=null;private generation=0;private p:Profile;
 constructor(p:Profile){this.p={...p,base:normalize(p.base)};}
 get base(){return this.p.base;}
 async discover(){if(!this.p.base.startsWith("http:"))return;const r=await probe(this.p.base);if(!redirectStatus(r.status))return;const next=upgradeOrigin(this.p.base+"/",r.location);if(next)this.p.base=next;}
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
 async login(){if(this.pending)return this.pending;this.pending=(async()=>{this.cookie="";await this.discover();const {j,cookies}=await this.post("/Action/login",loginBody(this.p));if(Number(j?.Result)!==10000)throw Error("登录失败（代码 "+String(j?.Result??"未知")+"），检查账号、密码及认证模式");const c=cookies.find(x=>x.name==="sess_key");if(!c||!c.value||/[\r\n;]/.test(c.value))throw Error("登录成功但未收到有效会话 Cookie");if(c.isSecure&&this.p.base.startsWith("http:"))throw Error("服务要求 HTTPS");this.cookie="sess_key="+c.value;this.generation++;})();try{await this.pending;}finally{this.pending=null;}}
 async show(func:string,param:Record<string,any>){if(!this.cookie)await this.login();const gen=this.generation;const request=()=>this.post("/Action/call",{func_name:func,action:"show",param},this.cookie);try{return unwrap((await request()).j);}catch(e){if(!(e instanceof SessionExpired))throw e;if(this.generation===gen)await this.login();return unwrap((await request()).j);}}
 async changeRule(func:string,action:"up"|"down"|"del",id:string|number){
  if(!["dnat","dns","dhcp_static"].includes(func)||!["up","down","del"].includes(action))throw Error("不支持的规则操作");
  const key=String(id);if(!/^\d+$/.test(key)||Number(key)<=0)throw Error("无效规则 ID");
  if(!this.cookie)await this.login();
  // Never replay mutations, including after session expiry or transport failure.
  const {j}=await this.post("/Action/call",{func_name:func,action,param:{id:key}},this.cookie);
  if(j?.code!==undefined&&j.code!==null&&Number(j.code)===0||j?.Result!==undefined&&j.Result!==null&&Number(j.Result)===30000)return;
  if([1008,10014].includes(Number(j?.code??j?.Result))){this.cookie="";throw Error("会话已过期，请刷新后重新操作");}
  throw Error("操作未确认成功（代码 "+String(j?.Result??j?.code??"未知")+"），请刷新核对");
 }
 async list(func:string,param:Record<string,any>={},dataKey="data",totalKey="total"){let rows:any[]=[];let offset=0;let total:number|undefined;const seen=new Set<string>();for(let i=0;i<50;i++){const d=await this.show(func,{TYPE:"data,total",...param,limit:offset+",100"});const page=d?.[dataKey];const count=d?.[totalKey];if(!Array.isArray(page))throw Error("列表响应缺少 "+dataKey+" 数组");if(count!==undefined&&count!==null&&Number.isInteger(Number(count))&&Number(count)>=0)total=Number(count);if(page.length){const sig=JSON.stringify(page);if(seen.has(sig))return {rows,total:total??null,complete:false};seen.add(sig);}rows.push(...page);offset+=page.length;if(total!==undefined&&offset>=total)return {rows,total,complete:offset===total};if(page.length<100)return {rows,total:total??offset,complete:total===undefined||offset===total};}return {rows,total:total??null,complete:false};}
}
export const err=(e:any)=>e instanceof Error?e.message:"请求失败";
export function value(v:any):string{if(v===null||v===undefined||v==="")return "—";if(typeof v==="object")return JSON.stringify(v);return String(v);}
export function rate(v:any){if(v===null||v===undefined||v==="")return "—";const n=Number(v);if(!Number.isFinite(n)||n<0)return "—";return n>=1048576?(n/1048576).toFixed(2)+" MiB/s":(n/1024).toFixed(1)+" KiB/s";}
export function bytes(v:any){if(v===null||v===undefined||v==="")return "—";const n=Number(v);if(!Number.isFinite(n)||n<0)return "—";return n>=1073741824?(n/1073741824).toFixed(2)+" GiB":(n/1048576).toFixed(1)+" MiB";}
export function duration(v:any){if(v===undefined||v===null||v==="")return "—";const n=Number(v);if(!Number.isFinite(n)||n<0)return value(v);return Math.floor(n/86400)+" 天 "+Math.floor(n%86400/3600)+" 小时 "+Math.floor(n%3600/60)+" 分钟";}
export function deviceName(x:any){return String(x.comment||x.termname||x.hostname||x.ip_addr||x.ipv6_addr||x.ipv6||"未知终端");}
export function selftest(){let n=0;const a=(b:boolean)=>{if(!b)throw Error("selftest "+(n+1));n++};a(normalize("http://192.168.1.1/")==="http://192.168.1.1");try{normalize("http://host/path");throw Error("accepted");}catch(e){a(err(e)!=="accepted");}const p={base:"http://localhost",username:"admin",password:"abc",mode:"salt" as Mode};a(loginBody(p).passwd==="900150983cd24fb0d6963f7d28e17f72");a(loginBody(p).pass==="c2FsdF8xMWFiYw==");a(loginBody({...p,mode:"md5"}).pass===loginBody(p).passwd);a(unwrap({Result:30000,Data:{data:[]}}).data.length===0);a(unwrap({code:0,results:{a:1}}).a===1);try{unwrap({Result:30001});throw Error("accepted");}catch(e){a(err(e)!=="accepted");}for(const code of [1008,10014]){try{unwrap({code});throw Error("accepted");}catch(e){a(e instanceof SessionExpired);}}a(rate(null)==="—");a(rate(1024)==="1.0 KiB/s");a(duration(90061)==="1 天 1 小时 1 分钟");a(upgradeOrigin("http://router/Action/login","https://router:8443/Action/login")==="https://router:8443");a(upgradeOrigin("http://router/Action/login","https://other/Action/login")===null);a(upgradeOrigin("https://router/Action/login","http://router/Action/login")===null);a(upgradeOrigin("http://router/Action/login","/login.html")===null);a(redirectTarget("http://router/Action/login","/login.html")?.pathname==="/login.html");a(redirectTarget("http://router/Action/login","https://user:pw@router/")===null);return {passed:n};}
