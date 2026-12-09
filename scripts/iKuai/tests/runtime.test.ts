import {registerHooks} from "node:module";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {test} from "node:test";
import type {Client as ClientType,Mode} from "../api.ts";
import type {RuleAction} from "../runtime.ts";
registerHooks({resolve(specifier,context,next){return next(specifier.startsWith(".")&&!/\.[a-z]+$/i.test(specifier)?specifier+".ts":specifier,context);}});
const {Client,normalize,loginBody,unwrap,err,rate,bytes,duration,upgradeOrigin,redirectTarget,canonical,readProfile}=await import("../api.ts");
const {modules,moduleKey,safeFields,moduleSummary}=await import("../catalog.ts");
const {checkedChange,cpuPercent,percent,overviewFields}=await import("../runtime.ts");
const common=[["tagname","名称"],["comment","备注"],["enabled","启用"]] as const;
globalThis.Data={fromRawString:(v:string)=>({raw:v,toBase64String:()=>Buffer.from(v).toString("base64")})};
globalThis.Crypto={md5:(v:{raw:string})=>({toHexString:()=>createHash("md5").update(v.raw).digest("hex")})};
let profileValue:string|null=null;globalThis.Keychain={get:()=>profileValue};
function selftest(){let n=0;const a=(b:boolean)=>{if(!b)throw Error("selftest "+(n+1));n++};a(normalize("http://192.168.1.1/")==="http://192.168.1.1");try{normalize("http://host/path");throw Error("accepted");}catch(e){a(err(e)!=="accepted");}const p={base:"http://localhost",username:"admin",password:"abc",mode:"salt" as Mode};a(loginBody(p).passwd==="900150983cd24fb0d6963f7d28e17f72");a(loginBody(p).pass==="c2FsdF8xMWFiYw==");a(loginBody({...p,mode:"md5"}).pass===loginBody(p).passwd);a(unwrap({Result:30000,Data:{data:[]}}).data.length===0);a(unwrap({code:0,results:{a:1}}).a===1);try{unwrap({Result:30001});throw Error("accepted");}catch(e){a(err(e)!=="accepted");}for(const code of [1008,10014]){try{unwrap({code});throw Error("accepted");}catch(e){a(err(e)==="会话已过期");}}a(rate(null)==="—");a(rate(1024)==="1.0 KiB/s");a(duration(90061)==="1 天 1 小时 1 分钟");a(upgradeOrigin("http://router/Action/login","https://router:8443/Action/login")==="https://router:8443");a(upgradeOrigin("http://router/Action/login","https://other/Action/login")===null);a(upgradeOrigin("https://router/Action/login","http://router/Action/login")===null);a(upgradeOrigin("http://router/Action/login","/login.html")===null);a(redirectTarget("http://router/Action/login","/login.html")?.pathname==="/login.html");a(redirectTarget("http://router/Action/login","https://user:pw@router/")===null);return {passed:n};}
function catalogSelftest(){let n=0;const a=(v:boolean)=>{if(!v)throw Error("catalog test "+(n+1));n++};a(new Set(modules.map(moduleKey)).size===modules.length);a(modules.some(m=>m.func==="dhcp_static"));a(!modules.some(m=>m.func==="dhcp_addr_bind"));a(["dnat","nat_rule","netmap","upnpd","upnpd_leases","mac_qos"].every(k=>modules.some(m=>m.func===k)));a(safeFields({tagname:"A",secret:"X",comment:{token:"Y"}},common).length===1);a(safeFields({tagname:"A",enabled:0},common).some(x=>x.v==="停用"));a(safeFields({src_addr:{custom:["10.0.0.1"],object:[]}},[["src_addr","来源"]])[0].v==="自定义 1 项");a(moduleSummary(modules.find(m=>m.func==="dnat")!,{enabled:"no",interface:"wan1",wan_port:443,lan_addr:"10.0.0.2",lan_port:80})==="停用 · wan1:443 → 10.0.0.2:80");return n;}
function overviewSelftest(){const d=overviewFields({sysstat:{hostname:"router"}},{cpu:["68.00%","20%"],memory:{used:"36%"}},{stream:{download:39472,upload:37825,total_up:10,total_down:20}},{connection_current:{ip_count:18,connect_num:394}});const tests=[cpuPercent(d.cpu)==="68%",percent(d.memory.used)==="36%",rate(d.stream.download)==="38.5 KiB/s",rate(d.stream.upload)==="36.9 KiB/s",d.online_user.count===18,percent(undefined)==="—",cpuPercent([])==="—",cpuPercent(0)==="0%",rate(0)==="0.0 KiB/s"];if(tests.some(v=>!v))throw Error("overview selftest failed");return tests.length;}

async function mutationSelftest(){
 let n=0;const assert=(v:boolean)=>{if(!v)throw Error("mutation selftest "+(n+1));n++};
 const m=modules.find(x=>moduleKey(x)==="dnat")!;const row={id:1,enabled:"no",tagname:"test"};
 let state:any[]=[row],calls=0,mode="normal";
 const fake={list:async()=>({rows:state.map(x=>({...x})),total:state.length,complete:mode!=="incomplete"}),changeRule:async(_f:string,a:RuleAction,_id:string)=>{calls++;if(mode==="fail")throw Error("transport");if(mode==="nochange")return;if(a==="del")state=[];else state=state.map(x=>({...x,enabled:a==="up"?"yes":"no"}));}} as unknown as ClientType;
 assert(canonical({b:1,a:2})===canonical({a:2,b:1}));
 await checkedChange(fake,m,{tagname:"test",enabled:"no",id:1},"up");assert(calls===1&&state[0].enabled==="yes");
 try{await checkedChange(fake,m,row,"del");throw Error("accepted");}catch(e){assert(err(e)!=="accepted"&&calls===1);}
 await checkedChange(fake,m,state[0],"down");assert(calls===2&&state[0].enabled==="no");
 mode="nochange";try{await checkedChange(fake,m,state[0],"up");throw Error("accepted");}catch(e){assert(err(e)!=="accepted"&&calls===3);}
 mode="fail";try{await checkedChange(fake,m,state[0],"up");throw Error("accepted");}catch(e){assert(err(e)==="transport"&&calls===4);}
 mode="incomplete";try{await checkedChange(fake,m,state[0],"del");throw Error("accepted");}catch(e){assert(err(e)!=="accepted"&&calls===4);}
 mode="normal";await checkedChange(fake,m,state[0],"del");assert(calls===5&&state.length===0);return n;
}

test("existing 44 offline and mock checks",async()=>{assert.equal(selftest().passed+catalogSelftest()+overviewSelftest()+await mutationSelftest(),44);});
test("strict status codes",()=>{for(const code of [null,false,""," ","0x0"])assert.throws(()=>unwrap({code,results:{}}));assert.throws(()=>unwrap({Result:30000,code:17,Data:{}}));assert.throws(()=>unwrap({code:0,results:null}));assert.deepEqual(unwrap({code:"0",results:{a:1}}),{a:1});});
test("profile normalization",()=>{profileValue=JSON.stringify({base:"https://router.example/",username:" admin ",password:"fixture",mode:"salt",other:"discard"});assert.equal(readProfile().base,"https://router.example");assert.equal(readProfile().username,"admin");profileValue=JSON.stringify({base:"https://router.example",username:1,password:"fixture",mode:"salt"});assert.equal(readProfile().password,"");});
test("malformed numbers",()=>{for(const n of [false," ",{},[]]){assert.equal(rate(n),"—");assert.equal(bytes(n),"—");}});
test("unknown source shape",()=>{const f=[["src_addr","来源"]] as const;assert.equal(safeFields({src_addr:{other:"unknown"}},f)[0].v,"来源限制格式未知");assert.equal(safeFields({src_addr:{custom:[],object:[]}},f)[0].v,"未设置来源限制");});
function fakeClient(pages:any[]){const c=new Client({base:"https://router.example",username:"admin",password:"fixture",mode:"salt"});let i=0;c.show=async()=>pages[i++];return c;}
const rows=Array.from({length:100},(_,id)=>({id:id+1}));
test("pagination drift and duplicates",async()=>{assert.equal((await fakeClient([{data:rows,total:101},{data:[{id:101}],total:102}]).list("test")).complete,false);assert.equal((await fakeClient([{data:[],total:null}]).list("test")).complete,false);assert.equal((await fakeClient([{data:rows,total:101},{data:[{id:1}],total:101}]).list("test")).complete,false);await assert.rejects(fakeClient([{data:[null],total:1}]).list("test"));assert.equal((await fakeClient([{data:rows,total:101},{data:[{id:101}],total:101}]).list("test")).complete,true);});
test("duplicate target prevents writes",async()=>{const m=modules.find(x=>moduleKey(x)==="dnat")!;const row={id:1,enabled:"no"};let writes=0;const c={list:async()=>({rows:[row,{...row,tagname:"other"}],total:2,complete:true}),changeRule:async()=>{writes++;}} as unknown as ClientType;await assert.rejects(checkedChange(c,m,row,"up"));assert.equal(writes,0);});
test("mutation is never retried",async()=>{let requests=0;globalThis.fetch=async(_url:string,opts:any)=>{const body=JSON.parse(opts.body);if(body.username)return {status:200,ok:true,json:async()=>({Result:10000}),cookies:[{name:"sess_key",value:"fixture",isSecure:true}]};requests++;return {status:200,ok:true,json:async()=>({code:null}),cookies:[]};};const c=new Client({base:"https://router.example",username:"admin",password:"fixture",mode:"salt"});await assert.rejects(c.changeRule("dnat","up",1));assert.equal(requests,1);});
