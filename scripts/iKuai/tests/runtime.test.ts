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

const {draftFor,rulePayload,checkedSave,matchesPayload,matchesDevice,checkedBackup,mac,encode}=await import("../management.ts");
const mod=(key:string)=>modules.find(x=>moduleKey(x)===key)!;
test("management field contracts and normalization",()=>{
 const d=draftFor(mod("dhcp_static"),undefined,{mac:"02:00:00:00:00:01",ip_addr:"192.0.2.7",interface:"lan1"});
 const p=rulePayload(mod("dhcp_static"),d);assert.equal(p.mac,"02:00:00:00:00:01");assert.equal(p.ip_addr,"192.0.2.7");
 assert.throws(()=>rulePayload(mod("dhcp_static"),{...d,ip_addr:"192.0.2.999"}));
 assert.throws(()=>mac("ff:ff:ff:ff:ff:ff"));assert.equal(encode("A & B"),"A%20%26%20B");
 const n=draftFor(mod("mac_comment"),undefined,{mac:"02:00:00:00:00:01",termname:"设备 A"});assert.equal(rulePayload(mod("mac_comment"),n).tagname,"设备%20A");
});
test("port mapping preserves groups and disabled state, rejects mismatched ports",()=>{
 const m=mod("dnat"),row={id:3,enabled:"no",tagname:"test",comment:"",interface:"wan1",protocol:"tcp",lan_addr:"192.0.2.7",wan_port:"8000:8002",lan_port:"9000:9002",src_addr:{custom:["198.51.100.0/24"],object:[{id:2,group_name:"fixture"}]}};
 const d=draftFor(m,row),p=rulePayload(m,{...d,tagname:"updated"},row);assert.equal(p.enabled,"no");assert.deepEqual(p.src_addr.object,row.src_addr.object);assert.equal(p.id,"3");assert.equal(p.wan_port,"8000-8002");assert.equal(p.lan_port,"9000-9002");assert.throws(()=>rulePayload(m,{...d,wan_port:"8000-8002,8002"},row));
 assert.throws(()=>rulePayload(m,{...d,lan_port:"9000"},row));assert.throws(()=>draftFor(m,{...row,src_addr:{other:1}}));
});
test("DNS form uses matching parse field and rejects unknown source structures",()=>{
 const m=mod("dns"),d=draftFor(m);const p=rulePayload(m,{...d,domain:"example.test",parse_type:"ipv6",dns_addr:"2001:db8::1"});assert.equal(p.dns_addr_ipv6,"2001:db8::1");assert.equal(p.dns_addr_ipv4,"");assert.equal(p.dns_addr,p.dns_addr_ipv6);
 assert.throws(()=>rulePayload(m,{...d,domain:"example.test",dns_addr:"not an address"}));assert.throws(()=>draftFor(m,{enabled:"yes",src_addr:{custom:[]}}));
});
test("rate limit rules keep scope, schedule and units",()=>{
 const m=mod("mac_qos"),r={id:7,tagname:"limit",enabled:"yes",comment:"",interface:"lan1",ip_type:"4",type:0,download:1024,upload:0,mac_addr:{custom:["02:00:00:00:00:01"],object:[{id:4}]},time:{custom:[{type:"weekly",weekdays:"12"}],object:[]}};
 const p=rulePayload(m,{...draftFor(m,r),download:"2048"},r);assert.equal(p.download,2048);assert.deepEqual(p.time,r.time);assert.deepEqual(p.mac_addr.object,r.mac_addr.object);assert(matchesDevice(m,r,{mac:"02:00:00:00:00:01"}));
 assert.throws(()=>rulePayload(m,{...draftFor(m,r),download:"0",upload:"0"},r));
 const ip=mod("simple_qos"),d=draftFor(ip,undefined,{ip_addr:"192.0.2.7",interface:"lan1"});const q=rulePayload(ip,{...d,upload:"256"});assert.equal(q.protocol,"any");assert.deepEqual(q.ip_addr.custom,["192.0.2.7"]);
});
test("blacklist payload is scoped to one MAC and a weekly schedule",()=>{
 const m=mod("acl_mac"),d=draftFor(m,undefined,{mac:"02:00:00:00:00:01",termname:"fixture"});const p=rulePayload(m,d);assert.equal(p.mac,"02:00:00:00:00:01");assert.equal(p.time.custom[0].weekdays,"1234567");assert.equal(p.expires,0);
});
test("checked create and edit require unique readback, duplicate binding rejected",async()=>{
 const m=mod("mac_comment"),d=draftFor(m,undefined,{mac:"02:00:00:00:00:01",termname:"fixture"});let rows:any[]=[],calls=0;
 const c={list:async()=>({rows:structuredClone(rows),total:rows.length,complete:true}),saveRule:async(_f:string,a:string,p:any)=>{calls++;if(a==="add")rows.push({...p,id:1});else rows[0]={...p,id:1};}} as unknown as ClientType;
 await checkedSave(c,m,d);assert.equal(calls,1);await assert.rejects(checkedSave(c,m,d));assert.equal(calls,1);
 await checkedSave(c,m,{...draftFor(m,rows[0]),tagname:"updated"},structuredClone(rows[0]));assert.equal(calls,2);assert.equal(rows[0].tagname,"updated");
 const stale={...rows[0],comment:"stale"};await assert.rejects(checkedSave(c,m,d,stale));assert.equal(calls,2);
});
test("readback mismatch never retries write",async()=>{
 const m=mod("mac_comment"),d=draftFor(m,undefined,{mac:"02:00:00:00:00:01"});let calls=0;
 const c={list:async()=>({rows:[],total:0,complete:true}),saveRule:async()=>{calls++;}} as unknown as ClientType;
 await assert.rejects(checkedSave(c,m,d));assert.equal(calls,1);
});
test("backup creation is single shot and confirmed by new file",async()=>{
 let count=0,calls=0;const c={show:async()=>({backup_info:count++===0?[]:[{filename:"fixture.bak",timestamp:1,filesize:2}]}),createBackup:async()=>{calls++;}} as unknown as ClientType;
 assert.equal((await checkedBackup(c,async()=>{})).length,1);assert.equal(calls,1);
});
test("client forbids blacklist write in whitelist mode, no implicit mode change",async()=>{
 const calls:any[]=[];globalThis.fetch=async(_url:string,opts:any)=>{const b=JSON.parse(opts.body);calls.push(b);if(b.username)return {status:200,ok:true,json:async()=>({Result:10000}),cookies:[{name:"sess_key",value:"fixture",isSecure:true}]};return {status:200,ok:true,json:async()=>({code:0,results:{acl_mac:1}}),cookies:[]};};
 const c=new Client({base:"https://router.example",username:"admin",password:"fixture",mode:"salt"});
 await assert.rejects(c.saveRule("acl_mac","add",{mac:"02:00:00:00:00:01"}));assert.equal(calls.filter(x=>x.action==="add"||x.action==="seting").length,0);
});
test("system and edit operations submit exact action and do not replay",async()=>{
 const calls:any[]=[];globalThis.fetch=async(_url:string,opts:any)=>{const b=JSON.parse(opts.body);calls.push(b);if(b.username)return {status:200,ok:true,json:async()=>({Result:10000}),cookies:[{name:"sess_key",value:"fixture",isSecure:true}]};return {status:200,ok:true,json:async()=>({code:0}),cookies:[]};};
 const c=new Client({base:"https://router.example",username:"admin",password:"fixture",mode:"salt"});
 await c.saveRule("mac_comment","add",{mac:"02:00:00:00:00:01",tagname:"fixture"});await c.createBackup();await c.reboot();
 assert.deepEqual(calls.filter(x=>x.action).map(x=>[x.func_name,x.action]),[["mac_comment","add"],["backup","create"],["reboots","reboots"]]);
});

test("IPv6 device MAC limit keeps IPv6 scope",()=>{
 const m=mod("mac_qos"),d=draftFor(m,undefined,{mac:"02:00:00:00:00:01"},"v6");
 assert.equal(rulePayload(m,{...d,download:"128"}).ip_type,"6");
});
test("editing cannot default missing scope or silently remove DNS address groups",()=>{
 const dnat=mod("dnat");
 assert.throws(()=>draftFor(dnat,{id:1,enabled:"yes",protocol:"tcp",src_addr:{custom:[],object:[]}}));
 const dns=mod("dns");
 assert.throws(()=>draftFor(dns,{id:1,enabled:"yes",parse_type:"ipv4",src_addr:"",object:[{id:2}]}));
 const qos=mod("mac_qos");
 assert.throws(()=>draftFor(qos,{id:1,enabled:"yes",mac_addr:{custom:["02:00:00:00:00:01"],object:[]},download:1,upload:0,type:0}));
});
test("preflight failure does not mark submitted; write failure marks submitted once",async()=>{
 const m=mod("mac_comment"),d=draftFor(m,undefined,{mac:"02:00:00:00:00:01"});
 let submitted=0,writes=0,complete=false;
 const c={list:async()=>({rows:[],total:0,complete}),saveRule:async()=>{writes++;throw Error("transport");}} as unknown as ClientType;
 await assert.rejects(checkedSave(c,m,d,undefined,()=>submitted++));assert.equal(submitted,0);assert.equal(writes,0);
 complete=true;await assert.rejects(checkedSave(c,m,d,undefined,()=>submitted++));assert.equal(submitted,1);assert.equal(writes,1);
});
test("rule ID validation and duplicate IDs even with different contents",async()=>{
 const c=fakeClient([{data:[{id:0,tagname:"a"},{id:0,tagname:"b"}],total:2}]);assert.equal((await c.list("dnat")).complete,false);
 const {ruleId}=await import("../api.ts");assert.equal(ruleId(0),"0");for(const v of ["01",null,-1,{},true,"9007199254740992"])assert.equal(ruleId(v),null);
});
test("rule readback does not equate changed ordered groups",()=>{
 const m=mod("dnat"),d=draftFor(m),p=rulePayload(m,{...d,lan_addr:"192.0.2.7",wan_port:"8443",lan_port:"443",source:"192.0.2.1,192.0.2.2"});
 assert.equal(matchesPayload(m,{...p,src_addr:{custom:["192.0.2.2","192.0.2.1"],object:[]}},p),false);
});
