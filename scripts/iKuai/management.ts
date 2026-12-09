import {Client,canonical,record,isEditableFunction,ruleId,type ListResult} from "./api";
import {type Module,loadModule,moduleKey} from "./catalog";

type Row=Record<string,any>;
export type Draft=Record<string,string>;
export type FormField={key:string;label:string;hint?:string;options?:readonly [string,string][]};
export const editable=(m:Module)=>m.kind==="list"&&isEditableFunction(moduleKey(m));
const f=(key:string,label:string,hint?:string,options?:readonly [string,string][]):FormField=>({key,label,hint,options});
const name=f("tagname","名称","最多 15 字符");
const note=f("comment","备注","可留空");
const enabled=f("enabled","规则状态",undefined,[["yes","启用"],["no","停用"]]);
const iface=f("interface","接口","输入接口名称，多个接口用逗号分隔");
const macField=f("mac","MAC 地址","输入设备 MAC 地址");
const speed=[f("download","下载上限 (KiB/s)","0 表示不限速"),f("upload","上传上限 (KiB/s)","0 表示不限速"),f("type","限速方式",undefined,[["0","独立"],["1","共享"]])];
const fields:Record<string,FormField[]>={
 mac_comment:[name,macField,note,enabled],
 dhcp_static:[name,macField,f("ip_addr","IPv4 地址"),f("interface","LAN 接口"),f("hostname","主机名","可留空"),f("gateway","网关","可留空"),f("dns1","DNS 1","可留空"),f("dns2","DNS 2","可留空"),note,enabled],
 dnat:[name,f("protocol","协议",undefined,[["tcp","TCP"],["udp","UDP"],["tcp+udp","TCP + UDP"]]),f("interface","外网接口 / 地址","all 表示所有外网接口"),f("wan_port","外网端口","单端口或范围，例如 8443-8445"),f("lan_addr","内网 IPv4"),f("lan_port","内网端口"),f("source","允许来源 IPv4","可留空；逗号分隔地址、网段或范围"),note,enabled],
 dns:[f("tagname","名称","可留空"),f("domain","域名"),f("parse_type","解析类型",undefined,[["ipv4","IPv4"],["ipv6","IPv6"],["proxy","DNS 代理"]]),f("dns_addr","目标地址","多个地址用逗号分隔"),f("src_addr","来源地址","留空表示不指定来源"),note,enabled],
 simple_qos:[name,f("target","IPv4 地址","多个地址用逗号分隔"),iface,...speed,note,enabled],
 mac_qos:[name,f("target","MAC 地址","多个 MAC 用逗号分隔"),iface,f("ip_type","IP 版本",undefined,[["4","IPv4"],["6","IPv6"]]),...speed,note,enabled],
 acl_mac:[name,macField,f("termname","终端名称","可留空"),note,enabled]
};
export const formFields=(m:Module)=>fields[moduleKey(m)]??[];
const raw=(v:unknown)=>typeof v==="string"?v:typeof v==="number"?String(v):"";
const text=(v:unknown)=>decode(raw(v));
const chars:Record<string,string>={"%":"%25",'"':"%22","\u0060":"%60","$":"%24","&":"%26",";":"%3B","\\":"%5C","|":"%7C","'":"%27"};
function decode(s:string){return s.replace(/%(20|25|22|60|24|26|3B|5C|7C|27|2F|21|28|29|0A)/gi,x=>String.fromCharCode(parseInt(x.slice(1),16)));}
export function encode(s:string,comment=false){return Array.from(comment?s.trim().replace(/\r\n/g,"\n"):s,c=>comment&&(c==="\n"||c==="\r")?"%0A":/\s/.test(c)?"%20":chars[c]??c).join("");}
const split=(s:string)=>s.split(/[,\n，]/).map(s=>s.trim()).filter(Boolean);
export function mac(s:string){const t=s.trim().replace(/[-:.]/g,"").toLowerCase();if(!/^[a-f0-9]{12}$/.test(t)||t==="000000000000"||t==="ffffffffffff"||(parseInt(t.slice(0,2),16)&1)!==0)throw Error("请输入有效的单播 MAC 地址");return t.match(/../g)!.join(":");}
function macOrEmpty(s:unknown){try{return mac(raw(s));}catch{return "";}}
function ipv4(s:string){const v=s.trim(),a=v.split(".");if(a.length!==4||!a.every(x=>/^(0|[1-9]\d{0,2})$/.test(x)&&Number(x)<=255))throw Error("IPv4 地址无效："+v);return v;}
function ipNumber(s:string){return ipv4(s).split(".").reduce((n,x)=>n*256+Number(x),0);}
function ipv4Spec(s:string){if(s.includes("/")){const a=s.split("/");if(a.length!==2||!/^\d{1,2}$/.test(a[1])||Number(a[1])>32)throw Error("网段无效");return ipv4(a[0])+"/"+Number(a[1]);}if(s.includes("-")){const a=s.split("-");if(a.length!==2||ipNumber(a[0])>ipNumber(a[1]))throw Error("地址范围无效");return ipv4(a[0])+"-"+ipv4(a[1]);}return ipv4(s);}
function ipv6(s:string){if(!/^[a-fA-F0-9:]+$/.test(s)||!s.includes(":"))throw Error("IPv6 地址无效");try{new URL("http://["+s+"]/");}catch{throw Error("IPv6 地址无效");}return s.toLowerCase();}
function portSpec(s:string){const list=split(s);if(!list.length)throw Error("端口不能为空");let total=0;const ranges:[number,number][]=[];const out=list.map(x=>{const a=x.split(/[-:]/);if(a.length>2||!a.every(n=>/^\d{1,5}$/.test(n)&&Number(n)>0&&Number(n)<=65535))throw Error("端口必须在 1–65535");const start=Number(a[0]),end=Number(a[1]??a[0]);if(end<start)throw Error("端口范围无效");if(ranges.some(([lo,hi])=>start<=hi&&end>=lo))throw Error("端口范围重复或重叠");ranges.push([start,end]);total+=end-start+1;return start===end?String(start):String(start)+"-"+String(end);});return {value:out.join(","),total};}
function domain(s:string){const v=s.trim().toLowerCase();if(v.length>253||!v||v==="*"||!v.split(".").every((x,i)=>i===0&&x==="*"||/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x)))throw Error("请输入有效域名，支持 *.example.com");return v;}
function domains(s:string){const a=split(s);if(!a.length)throw Error("域名不能为空");return [...new Set(a.map(domain))].join(",");}
function dnsTarget(s:string,mode:string){const list=split(s);if(!list.length)throw Error("目标地址不能为空");return list.map(x=>{if(mode==="ipv4")return ipv4(x);if(mode==="ipv6")return ipv6(x);if(mode==="proxy"){if(x.includes(":")&&x.indexOf(":")!==x.lastIndexOf(":"))return ipv6(x);const p=x.split(":");const host=/^\d+(?:\.\d+){3}$/.test(p[0])?ipv4(p[0]):domain(p[0]);if(p.length===1)return host;if(p.length===2&&/^\d+$/.test(p[1])&&Number(p[1])>=1&&Number(p[1])<=65535)return host+":"+Number(p[1]);}throw Error("DNS 代理地址无效");}).join(",");}
function integer(s:string,max=1073741824){if(!/^\d+$/.test(s)||!Number.isSafeInteger(Number(s))||Number(s)>max)throw Error("数值无效");return Number(s);}
function flag(s:string){if(s!=="yes"&&s!=="no")throw Error("规则状态无效");return s;}
function choice(s:string,a:readonly string[]){if(!a.includes(s))throw Error("选项无效");return s;}
function label(s:string,optional=false){const v=s.trim();if((!optional&&!v)||v.length>15||/[\r\n\x00-\x1f]/.test(v)||v.startsWith("-"))throw Error("名称须为有效的 1–15 字符");return encode(v);}
function remark(s:string){if(s.length>64)throw Error("备注最多 64 字符");return encode(s,true);}
function interfaceValue(s:string,required=false){const a=split(s);if(required&&!a.length)throw Error("请选择或填写接口");if(!a.every(v=>/^[a-zA-Z0-9_.-]{1,32}$/.test(v)))throw Error("接口名称无效");return a.join(",");}
function grouping(v:unknown){if(!record(v)||!Array.isArray(v.custom)||!Array.isArray(v.object)||!v.custom.every((x:any)=>typeof x==="string")||!v.object.every(record)||Object.keys(v).some(k=>k!=="custom"&&k!=="object"))throw Error("复杂地址对象无法安全编辑，请使用原厂界面");return v as {custom:string[];object:Row[]};}
const group=(custom:string[]=[],object:Row[]=[])=>({custom,object});
function allDay(){return {custom:[{start_time:"00:00",type:"weekly",end_time:"23:59",weekdays:"1234567",comment:""}],object:[]};}
function checkedTime(row:Row|undefined,defaultTime:Row){if(!row)return defaultTime;const t=row.time;if(!record(t)||!Array.isArray(t.custom)||!Array.isArray(t.object)||!t.custom.every(record)||!t.object.every(record)||Object.keys(t).some(k=>k!=="custom"&&k!=="object"))throw Error("原有时间计划格式未知，请使用原厂界面");return t;}
function state(row:Row|undefined){if(!row)return "yes";if(row.enabled==="yes"||row.enabled===1||row.enabled===true)return "yes";if(row.enabled==="no"||row.enabled===0||row.enabled===false)return "no";throw Error("规则状态未知");}
function idOf(x:Row){const v=ruleId(x.id);if(v===null)throw Error("规则 ID 无效");return v;}
export function draftFor(m:Module,row?:Row,device?:Row,family:"v4"|"v6"="v4"):Draft{
 const k=moduleKey(m);if(!editable(m))throw Error("此模块不支持编辑");
 const d:Draft={};for(const x of formFields(m))d[x.key]=text(row?.[x.key]);
 d.enabled=state(row);
 if(!row){
  const n=text(device?.termname||device?.hostname||device?.comment).trim().slice(0,15);
  d.tagname=n||({mac_comment:"终端",dhcp_static:"静态绑定",dnat:"端口映射",dns:"",simple_qos:"IP限速",mac_qos:"MAC限速",acl_mac:"终端限制"}[k]??"");
  if(device){d.mac=raw(device.mac);d.ip_addr=raw(device.ip_addr);d.termname=n;d.interface=raw(device.interface);}
 }
 if(k==="dhcp_static"&&!row){d.hostname=text(device?.hostname).slice(0,63);}
 if(k==="dnat"){if(!row){d.protocol="tcp";d.interface="all";}else if(!d.protocol||!d.interface)throw Error("原有协议或外网接口未知，请使用原厂界面");d.source=row?grouping(row.src_addr).custom.map(decode).join(","):"";}
 if(k==="dns"){if(!row)d.parse_type="ipv4";else {if(!d.parse_type)throw Error("原有 DNS 类型未知");checkDnsSource(row);}}
 if(k==="mac_qos"||k==="simple_qos"){
  const prop=k==="mac_qos"?"mac_addr":"ip_addr";
  d.target=row?grouping(row[prop]).custom.map(decode).join(","):raw(k==="mac_qos"?device?.mac:device?.ip_addr);
  if(!row){d.download="0";d.upload="0";d.type="0";if(k==="mac_qos")d.ip_type=family==="v6"?"6":"4";}
  else if(!d.download||!d.upload||!d.type||k==="mac_qos"&&!d.ip_type)throw Error("原有限速字段不完整，请使用原厂界面");
 }
 return d;
}
export function lockedDetail(m:Module,row?:Row){
 if(!row)return "";
 const k=moduleKey(m);let n=0;
 if(k==="dnat")n=grouping(row.src_addr).object.length;
 if(k==="simple_qos"||k==="mac_qos")n=grouping(row[k==="simple_qos"?"ip_addr":"mac_addr"]).object.length;
 return (n?"原有地址组 "+n+" 项将保留。":"")+(["simple_qos","mac_qos","acl_mac"].includes(k)?" 原有时间计划及高级匹配条件将保留。":"");
}
function checkDnsSource(row:Row){
 if(typeof row.src_addr!=="string"&&row.src_addr!=null)throw Error("DNS 来源对象无法安全编辑，请使用原厂界面");
 for(const k of ["custom","object"]){const v=row[k];if(v!==undefined&&(!Array.isArray(v)||v.length))throw Error("原有 DNS 地址组无法安全编辑，请使用原厂界面");}
}
export function rulePayload(m:Module,d:Draft,row?:Row):Row{
 const k=moduleKey(m);if(!editable(m))throw Error("不支持编辑");
 const p:Row={enabled:flag(d.enabled),tagname:label(d.tagname??"",k==="dns"),comment:remark(d.comment??"")};
 if(row)p.id=idOf(row);
 if(k==="mac_comment"){p.mac=mac(d.mac);return p;}
 if(k==="dhcp_static"){
  p.mac=mac(d.mac);p.ip_addr=ipv4(d.ip_addr);p.interface=interfaceValue(d.interface,true);
  if(p.interface.includes(","))throw Error("静态绑定只能选择一个 LAN 接口");
  const host=d.hostname.trim();if(host&&!/^[a-zA-Z0-9_.-]{1,63}$/.test(host))throw Error("主机名无效");
  p.hostname=host;p.gateway=d.gateway.trim()?ipv4(d.gateway):"";p.dns1=d.dns1.trim()?ipv4(d.dns1):"";p.dns2=d.dns2.trim()?ipv4(d.dns2):"";return p;
 }
 if(k==="dnat"){
  p.protocol=choice(d.protocol,["tcp","udp","tcp+udp"]);
  p.interface=d.interface.trim().includes(".")?ipv4(d.interface):interfaceValue(d.interface,true);
  const a=portSpec(d.wan_port),b=portSpec(d.lan_port);if(a.total!==b.total)throw Error("外网与内网端口数量必须一致");
  p.wan_port=a.value;p.lan_port=b.value;p.lan_addr=ipv4(d.lan_addr);
  const old=row?grouping(row.src_addr):group();
  p.src_addr=group(split(d.source).map(ipv4Spec),old.object);return p;
 }
 if(k==="dns"){
  if(row)checkDnsSource(row);
  p.domain=domains(d.domain);p.parse_type=choice(d.parse_type,["ipv4","ipv6","proxy"]);p.dns_addr=dnsTarget(d.dns_addr,p.parse_type);
  p.dns_addr_ipv4=p.parse_type==="ipv4"?p.dns_addr:"";p.dns_addr_ipv6=p.parse_type==="ipv6"?p.dns_addr:"";p.dns_addr_proxy=p.parse_type==="proxy"?p.dns_addr:"";
  p.src_addr=split(d.src_addr).map(ipv4Spec).join(",");p.custom=[];p.object=[];return p;
 }
 if(k==="simple_qos"||k==="mac_qos"){
  p.interface=interfaceValue(d.interface);p.type=integer(choice(d.type,["0","1"]),1);p.download=integer(d.download);p.upload=integer(d.upload);
  if(!p.download&&!p.upload)throw Error("请至少设置一个非零限速值");
  const prop=k==="simple_qos"?"ip_addr":"mac_addr",old=row?grouping(row[prop]):group();
  p[prop]=group([...new Set(split(d.target).map(k==="simple_qos"?ipv4Spec:mac))],old.object);
  if(!p[prop].custom.length&&!p[prop].object.length)throw Error("必须指定限速终端");
  p.time=checkedTime(row,group());
  if(k==="simple_qos"){
   p.protocol=row?raw(row.protocol):"any";
   if(row&&!p.protocol)throw Error("原有协议未知");
   p.src_port=row?grouping(row.src_port):group();p.dst_port=row?grouping(row.dst_port):group();
  }else p.ip_type=choice(d.ip_type,["4","6"]);
  return p;
 }
 if(k==="acl_mac"){
  p.mac=mac(d.mac);p.termname=label(d.termname??"",true);p.expires=row?(row.expires??0):0;p.time=checkedTime(row,allDay());return p;
 }
 throw Error("不支持的规则");
}
const scalar=(v:any)=>v===undefined||v===null?"":String(v);
function equalField(k:string,a:any,b:any){
 if(k==="enabled")return state({enabled:a})===state({enabled:b});
 if(k==="mac")return macOrEmpty(a)!==""&&macOrEmpty(a)===macOrEmpty(b);
 if(k==="wan_port"||k==="lan_port"){try{return portSpec(String(a)).value===portSpec(String(b)).value;}catch{return false;}}
 if(record(a)||record(b)||Array.isArray(a)||Array.isArray(b))return canonical(a)===canonical(b);
 return scalar(a)===scalar(b);
}
function comparable(m:Module,p:Row){
 const k=moduleKey(m);return Object.keys(p).filter(x=>x!=="id"&&!(k==="dns"&&["dns_addr_ipv4","dns_addr_ipv6","dns_addr_proxy","custom","object"].includes(x)));
}
export function matchesPayload(m:Module,row:Row,p:Row){
 try{return comparable(m,p).every(k=>equalField(k,row[k],p[k]));}catch{return false;}
}
export function matchesDevice(m:Module,row:Row,device:Row){
 const k=moduleKey(m),m0=macOrEmpty(device.mac),ip=raw(device.ip_addr);
 if(["dhcp_static","mac_comment","acl_mac"].includes(k))return !!m0&&macOrEmpty(row.mac)===m0||k==="dhcp_static"&&!!ip&&row.ip_addr===ip;
 if(k==="mac_qos")return !!m0&&Array.isArray(row.mac_addr?.custom)&&row.mac_addr.custom.some((x:any)=>macOrEmpty(x)===m0);
 if(k==="simple_qos")return !!ip&&Array.isArray(row.ip_addr?.custom)&&row.ip_addr.custom.includes(ip);
 return true;
}
export async function checkedSave(c:Client,m:Module,d:Draft,row?:Row,onSubmit:()=>void=()=>{}):Promise<ListResult>{
 const p=rulePayload(m,d,row);const before=await loadModule(c,m);
 if(!before.complete)throw Error("规则列表不完整，无法确认目标");
 const k=moduleKey(m);const id=row?idOf(row):undefined;
 if(row){const matches=before.rows.filter(r=>String(r.id)===id);if(matches.length!==1||canonical(matches[0])!==canonical(row))throw Error("规则已变化，请刷新后重试");}
 const idsBefore=before.rows.map(r=>ruleId(r.id));if(idsBefore.some(v=>v===null)||new Set(idsBefore).size!==idsBefore.length)throw Error("规则列表 ID 不完整或重复");
 const others=before.rows.filter(r=>String(r.id)!==id);
 if(k==="dhcp_static"&&others.some(r=>macOrEmpty(r.mac)===p.mac||r.ip_addr===p.ip_addr))throw Error("已有相同 MAC 或 IP 的静态绑定，请编辑原规则");
 if(k==="mac_comment"&&others.some(r=>macOrEmpty(r.mac)===p.mac))throw Error("已有终端名称规则，请编辑原规则");
 if(k==="acl_mac"&&others.some(r=>macOrEmpty(r.mac)===p.mac))throw Error("已有此 MAC 的访问控制规则，请编辑原规则");
 if(others.some(r=>matchesPayload(m,r,p)))throw Error("已存在相同规则");
 onSubmit();
 await c.saveRule(m.func,row?"edit":"add",p);
 const after=await loadModule(c,m);if(!after.complete)throw Error("提交后列表不完整，结果待核实");
 const ids=new Set(before.rows.map(r=>String(r.id)));
 const idsAfter=after.rows.map(r=>ruleId(r.id));if(idsAfter.some(v=>v===null)||new Set(idsAfter).size!==idsAfter.length)throw Error("提交后规则 ID 异常，结果待核实");
 const candidates=after.rows.filter(r=>row?String(r.id)===id:!ids.has(String(r.id)));
 if(candidates.length!==1||!matchesPayload(m,candidates[0],p))throw Error("已提交，但未能完整确认回读结果；请刷新核查，不要重复新增");
 return after;
}
export async function backups(c:Client):Promise<Row[]>{
 const d=await c.show("backup",{TYPE:"backup_info"});const a=d?.backup_info;
 if(!Array.isArray(a)||!a.every(x=>record(x)&&typeof x.filename==="string"&&x.filename))throw Error("备份列表格式未知");
 return a;
}
export async function checkedBackup(c:Client,delay:(ms:number)=>Promise<void>=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
 const before=await backups(c);
 await c.createBackup();
 for(let i=0;i<4;i++){if(i)await delay(1000);const after=await backups(c);if(after.some(x=>!before.some(y=>y.filename===x.filename&&y.timestamp===x.timestamp&&y.filesize===x.filesize)))return after;}
 throw Error("备份请求已接受，但尚未发现新增快照，请刷新核查");
}
