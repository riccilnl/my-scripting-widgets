import {Client,canonical,err,rate,record,ruleId,isEditableFunction} from "./api";
import {type Module,loadModule,enabledLabel} from "./catalog";

export type RuleAction="up"|"down"|"del";
export async function checkedChange(client:Client,m:Module,x:any,action:RuleAction){
 if(m.kind!=="list"||!isEditableFunction(m.func)||m.key)throw Error("不支持的规则操作");
 const id=ruleId(x?.id);if(id===null)throw Error("规则 ID 无效");
 const before=await loadModule(client,m);const matches=before.rows.filter(r=>String(r.id)===id);const current=matches[0];
 if(!before.complete||matches.length!==1||canonical(current)!==canonical(x))throw Error("规则已变化，请刷新后重新操作");
 await client.changeRule(m.func,action,id);
 const after=await loadModule(client,m);if(!after.complete)throw Error("回读不完整，操作结果待确认");
 const matchesAfter=after.rows.filter(r=>String(r.id)===id);const found=matchesAfter[0];
 const valid=action==="del"?matchesAfter.length===0:matchesAfter.length===1&&enabledLabel(found.enabled)===(action==="up"?"启用":"停用");
 if(!valid)throw Error("服务器响应成功，但回读未确认，请检查规则");
 return after;
}

export function cpuPercent(x:any):string{const v=Array.isArray(x)?x[0]:x;return percent(v);}
export function percent(v:any):string{const n=typeof v==="number"?v:typeof v==="string"&&/^\d+(\.\d+)?%?$/.test(v.trim())?parseFloat(v):NaN;return Number.isFinite(n)&&n>=0&&n<=100?Number(n.toFixed(2))+"%":"—";}
export function overviewFields(base:any,hardware:any,traffic:any,connections:any){const b=base?.sysstat??base??{};const h=hardware?.sysstat??hardware??{};return {...b,cpu:h.cpu,memory:h.memory,stream:traffic?.stream,online_user:{count:connections?.connection_current?.ip_count},connection_current:connections?.connection_current};}
export async function readOverview(c:Client){const errors:string[]=[];async function read(name:string,f:string,t:string){try{return await c.show(f,{TYPE:t});}catch(e){errors.push(name+"："+err(e));return null;}}
 const [base,hardware,traffic,connections,wan]=await Promise.all([read("系统","homepage","sysstat"),read("硬件","sysstat","cpu,memory,cputemp,disk"),read("流量","lan","stream"),read("连接","homepage","connection_current"),read("外网","homepage","wan_stat")]);
 const data={...overviewFields(base,hardware,traffic,connections),wan:wan?.wan_stat};
 if(hardware&&(cpuPercent(data.cpu)==="—"||percent(data.memory?.used??data.memory?.percent)==="—"))errors.push("硬件指标格式未知");
 if(traffic&&(rate(data.stream?.download)==="—"||rate(data.stream?.upload)==="—"))errors.push("流量指标格式未知");
 if(base&&!record(base?.sysstat??base))errors.push("系统信息格式未知");
 if(connections&&!record(data.connection_current))errors.push("连接统计格式未知");
 if(wan&&!record(data.wan))errors.push("外网状态格式未知");
 return {data,errors,ok:!!(base||hardware||traffic||connections||wan)};
}
