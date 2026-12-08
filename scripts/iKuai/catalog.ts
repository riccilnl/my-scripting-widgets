import {Client,value,duration,bytes} from "./api";
export type Field=readonly [string,string];
export type Module={name:string;func:string;group:string;icon:string;kind:"list"|"interface"|"single";fields:readonly Field[];type?:string;dataKey?:string;totalKey?:string;hint?:string;key?:string};
const common:readonly Field[]=[["tagname","名称"],["comment","备注"],["enabled","启用"],["interface","接口"]];
const rule:readonly Field[]=[...common,["protocol","协议"],["src_addr","来源地址"],["dst_addr","目的地址"],["src_port","来源端口"],["dst_port","目的端口"]];
export const groups=["网络与地址","NAT 与转发","策略与安全"];
export const modules:Module[]=[
{name:"WAN 接口",func:"wan",group:groups[0],icon:"globe",kind:"interface",fields:[...common,["ip_addr","IP 地址"],["netmask","子网掩码"],["gateway","网关"],["dns1","DNS 1"],["dns2","DNS 2"],["internet","接入方式"],["member","物理接口"],["mac","MAC 地址"],["check_res","链路检查结果"],["errmsg","异常信息"]]},
{name:"LAN 网段",func:"lan",group:groups[0],icon:"network",kind:"interface",fields:[...common,["ip_addr","IP 地址"],["netmask","子网掩码"],["member","物理接口"],["mac","MAC 地址"]]},
{name:"DHCP 地址池",func:"dhcp_server",group:groups[0],icon:"network",kind:"list",fields:[...common,["addr_pool","地址池"],["gateway","网关"],["dns1","DNS 1"],["dns2","DNS 2"],["lease","租期"],["netmask","子网掩码"],["exclude_pool","排除地址池"],["available","可用地址"],["status","状态"]]},
{name:"DHCP 静态绑定",func:"dhcp_static",group:groups[0],icon:"link",kind:"list",type:"static_total,static_data",dataKey:"static_data",totalKey:"static_total",fields:[...common,["termname","终端"],["hostname","主机名"],["ip_addr","IP 地址"],["ip_addr_int","IP 地址（整数）"],["mac","MAC 地址"],["status","状态"],["static_status","静态状态"],["start_time","开始时间"],["end_time","结束时间"],["timeout","超时"],["gateway","网关"],["dns1","DNS 1"],["dns2","DNS 2"]]},
{name:"IPv4 DHCP 租约",func:"dhcp_lease",group:groups[0],icon:"clock",kind:"list",fields:[...common,["ip_addr","IP 地址"],["mac","MAC 地址"],["hostname","主机名"],["termname","终端"],["start_time","开始时间"],["end_time","结束时间"],["uptime","在线时长"],["status","状态"]]},
{name:"IPv6 DHCP 租约",func:"dhcp6_lease",group:groups[0],icon:"clock",kind:"list",type:"client_list,client_total",dataKey:"client_data",totalKey:"client_total",fields:[...common,["ipv6_addr","IPv6 地址"],["ip_addr","IP 地址"],["mac","MAC 地址"],["hostname","主机名"],["duid","DUID"],["start_time","开始时间"],["end_time","结束时间"],["expires","到期"],["timeout","超时"]]},
{name:"IPv6 静态绑定",func:"ipv6_static",group:groups[0],icon:"link",kind:"list",fields:[...common,["ipv6_addr","IPv6 地址"],["ip_addr","IP 地址"],["mac","MAC 地址"],["hostname","主机名"],["duid","DUID"]]},
{name:"终端名称",func:"mac_comment",group:groups[2],icon:"tag",kind:"list",fields:[...common,["mac","MAC 地址"],["termname","终端名称"],["name","名称"],["hostname","主机名"]]},
{name:"DNS 规则",func:"dns",group:groups[0],icon:"magnifyingglass",kind:"list",type:"dns_proxy_total,dns_proxy",fields:[["domain","域名"],["dns_addr","DNS 地址"],["parse_type","解析类型"],["src_addr","来源地址"],["enabled","启用"],["comment","备注"]]},
{name:"DNS 全局设置",key:"dns_global",func:"dns",group:groups[0],icon:"gearshape",kind:"single",type:"dns_config",fields:[["enabled","启用"],["dns1","DNS 1"],["dns2","DNS 2"],["cachemode","缓存模式"],["cache_ttl","缓存 TTL"],["defense","DNS 防护"],["forbid_dns_4a","禁止 AAAA"],["proxy_force","强制代理"],["proxy_force_dns","强制代理 DNS"]]},
{name:"多线路 DNS",func:"dns_replace",group:groups[0],icon:"arrow.triangle.branch",kind:"list",fields:[...common,["dns_addr","DNS 地址"],["domain","域名"],["src_addr","来源地址"]]},
{name:"IPv6 外网",func:"ipv6",group:groups[0],icon:"globe",kind:"list",fields:[...common,["internet","接入方式"],["ipv6_addr","IPv6 地址"],["dhcp6_ip_addr","动态 IPv6 地址"],["dhcp6_prefix1","动态前缀"],["ipv6_gateway","网关"],["dhcp6_ip_gateway","动态网关"],["dhcp6_dns1","DNS 1"],["dhcp6_dns2","DNS 2"]]},
{name:"IPv6 内网",key:"ipv6_lan",func:"ipv6",group:groups[0],icon:"network",kind:"list",type:"lan_data,lan_total",dataKey:"lan_data",totalKey:"lan_total",fields:[...common,["parent","上游接口"],["internet","接入方式"],["ipv6_addr","IPv6 地址"],["dhcpv6","DHCPv6"],["ipv6_dns1","DNS 1"],["ipv6_dns2","DNS 2"],["prefix_len","前缀长度"]]},
{name:"VLAN",func:"vlan",group:groups[0],icon:"square.stack",kind:"list",fields:[...common,["vlan_id","VLAN ID"],["ip_addr","IP 地址"],["netmask","子网掩码"]]},
{name:"DDNS",func:"ddns",group:groups[0],icon:"globe",kind:"list",fields:[...common,["domain","域名"],["status","状态"]],hint:"当前为空时仅确认读取接口"},
{name:"端口映射",func:"dnat",group:groups[1],icon:"arrow.left.arrow.right",kind:"list",type:"data,total,enabled_total,disabled_total",fields:[...common,["lan_addr","内网地址"],["lan_port","内网端口"],["protocol","协议"],["wan_port","外网端口"],["src_addr","允许访问 IP"]]},
{name:"NAT 规则",func:"nat_rule",group:groups[1],icon:"arrow.triangle.branch",kind:"list",fields:[...rule,["action","动作"],["iinterface","进接口"],["ointerface","出接口"],["nat_addr","NAT 地址"],["nat_port","NAT 端口"]]},
{name:"DMZ 主机",func:"netmap",group:groups[1],icon:"server.rack",kind:"list",type:"data,total,enabled_total,disabled_total",fields:[...common,["lan_addr","内网地址"],["protocol","排除协议"],["excl_port","排除端口"]]},
{name:"UPnP 规则",func:"upnpd",group:groups[1],icon:"switch.2",kind:"list",type:"ifconf_data,ifconf_total",fields:[...common,["src_addr","内网 IP"]]},
{name:"UPnP 全局设置",key:"upnpd_global",func:"upnpd",group:groups[1],icon:"gearshape",kind:"single",type:"interface_wan,data",fields:[["enabled","启用"],["interface","接口"],["lan_ip","内网 IP"],["exclude_port","排除端口"],["check_link","链路检查"],["check_interval","检查间隔"],["rst_switch","定时重启"]]},
{name:"UPnP 状态",func:"upnpd_leases",group:groups[1],icon:"list.bullet",kind:"list",fields:[["lan_ip","内网 IP"],["protocol","协议"],["lan_port","内网端口"],["wan_port","外网端口"],["comment","应用描述"],["create_time","创建时间"]]},
{name:"IP 限速",func:"simple_qos",group:groups[2],icon:"speedometer",kind:"list",fields:[...rule,["ip_addr","IP 地址"],["download","下载限制"],["upload","上传限制"],["type","类型"],["time","周期"]]},
{name:"MAC 限速",func:"mac_qos",group:groups[2],icon:"speedometer",kind:"list",fields:[...common,["mac_addr","MAC 地址"],["download","下载限制"],["upload","上传限制"],["type","类型"],["time","周期"]]},
{name:"ACL 规则",func:"acl",group:groups[2],icon:"shield",kind:"list",fields:[...rule,["action","动作"],["ip_type","协议栈"],["dir","方向"],["ctdir","连接方向"],["iinterface","进接口"],["ointerface","出接口"],["prio","优先级"],["time","周期"]]},
{name:"MAC 访问控制",func:"acl_mac",group:groups[2],icon:"lock.shield",kind:"list",fields:[...common,["termname","终端"],["mac","MAC 地址"],["time","周期"]]}
];
export const deviceFields:readonly Field[]=[["termname","终端"],["hostname","主机名"],["comment","备注"],["ip_addr","IP 地址"],["ipv6_addr","IPv6"],["ipv6","IPv6"],["mac","MAC 地址"],["interface","接口"],["download","下载"],["upload","上传"],["uptime","在线时长"],["connect_num","连接数"],["total_up","累计上传"],["total_down","累计下载"],["today_total","今日流量"],["client_vendor","厂商"],["client_model","型号"],["ssid","无线网络"],["vlan_id","VLAN ID"],["reject","访问限制"],["static_status","静态绑定状态"],["logout_time","离线时间"]];
export function safeFields(item:unknown,fields:readonly Field[]):{k:string;v:string}[]{
 if(!item||typeof item!=="object"||Array.isArray(item))return [];
 const obj=item as Record<string,unknown>;const result:{k:string;v:string}[]=[];
 for(const [key,k] of fields){const v=obj[key];if(v===undefined||v===null||v==="")continue;if(typeof v==="object"){if(Array.isArray(v)&&v.every(x=>typeof x==="string"||typeof x==="number"||typeof x==="boolean"))result.push({k,v:v.map(String).join("、")});else if(key==="src_addr"&&!Array.isArray(v)){const src=v as Record<string,unknown>;const known:string[]=[];for(const name of ["custom","object"]){const list=src[name];if(Array.isArray(list)&&list.length){known.push(name==="custom"?"自定义 "+list.length+" 项":"地址对象 "+list.length+" 项");}}result.push({k,v:known.length?known.join(" · "):"无明确来源限制"});}else continue;}else result.push({k,v:k==="启用"?enabledLabel(v):key==="uptime"?duration(v):["total_up","total_down","today_total"].includes(key)?bytes(v):value(v)});}
 return result;
}
export function enabledLabel(v:unknown):string{return v==="yes"||v===1||v===true?"启用":v==="no"||v===0||v===false?"停用":value(v);}
export const moduleKey=(m:Module)=>m.key??m.func;
export function moduleTitle(m:Module,x:any,i:number):string{return String(x?.tagname||x?.termname||x?.hostname||x?.domain||x?.lan_addr||x?.lan_ip||x?.ip_addr||x?.mac||x?.interface||m.name+" "+(i+1));}
export function moduleSummary(m:Module,x:any):string{if(m.func==="dnat")return enabledLabel(x.enabled)+" · "+value(x.interface)+":"+value(x.wan_port)+" → "+value(x.lan_addr)+":"+value(x.lan_port);if(m.func==="upnpd_leases")return value(x.wan_port)+" → "+value(x.lan_ip)+":"+value(x.lan_port);if(m.func==="nat_rule")return value(x.src_addr)+" → "+value(x.dst_addr);if(m.kind==="interface")return value(x.ip_addr)+(x.netmask?" / "+value(x.netmask):"");if(m.kind==="single")return "查看全局设置";return safeFields(x,m.fields).filter(f=>f.k!=="名称"&&f.k!=="备注").slice(0,2).map(f=>f.v).join(" · ")||"查看详情";}
export async function loadModule(c:Client,m:Module){
 if(m.kind==="interface"){
  const data=await c.show("lan",{TYPE:"ether_info,netinfo,snapshoot,wan_vlan_fail,stream",limit:"0,500"});
  const key=m.func==="wan"?"snapshoot_wan":"snapshoot_lan";
  const rows=data?.[key];if(!Array.isArray(rows))throw Error("接口响应缺少 "+key);
  return {rows,total:rows.length,complete:true};
 }
 if(m.kind==="single"){const data=await c.show(m.func,{TYPE:m.type});if(!Array.isArray(data?.data))throw Error("配置响应缺少 data");return {rows:data.data,total:data.data.length,complete:true};}
 return await c.list(m.func,m.type?{TYPE:m.type}:{},m.dataKey??"data",m.totalKey??"total");
}
export function catalogSelftest(){let n=0;const a=(v:boolean)=>{if(!v)throw Error("catalog test "+(n+1));n++};a(new Set(modules.map(moduleKey)).size===modules.length);a(modules.some(m=>m.func==="dhcp_static"));a(!modules.some(m=>m.func==="dhcp_addr_bind"));a(["dnat","nat_rule","netmap","upnpd","upnpd_leases","mac_qos"].every(k=>modules.some(m=>m.func===k)));a(safeFields({tagname:"A",secret:"X",comment:{token:"Y"}},common).length===1);a(safeFields({tagname:"A",enabled:0},common).some(x=>x.v==="停用"));a(safeFields({src_addr:{custom:["10.0.0.1"],object:[]}},[["src_addr","来源"]])[0].v==="自定义 1 项");a(moduleSummary(modules.find(m=>m.func==="dnat")!,{enabled:"no",interface:"wan1",wan_port:443,lan_addr:"10.0.0.2",lan_port:80})==="停用 · wan1:443 → 10.0.0.2:80");return n;}
