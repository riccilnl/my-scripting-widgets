import {Profile,Entity,request,wsCommands,domain} from "./api";
export async function listConfig(p:Profile,type:"integrations"|"dashboards"):Promise<Record<string,any>[]>{const r=(await wsCommands(p,[{type:type==="integrations"?"config_entries/get":"lovelace/dashboards/list"}]))[0];if(!r?.ok||!Array.isArray(r.value)||r.value.some((x:unknown)=>!x||typeof x!=="object"||Array.isArray(x)))throw Error(r?.error||"配置列表不可用");return r.value;}
export async function dashboard(p:Profile,path:string){if(path&&!/^[a-zA-Z0-9_-]+$/.test(path))throw Error("仪表盘路径无效");const r=(await wsCommands(p,[{type:"lovelace/config",...(path?{url_path:path}:{})}]))[0];if(!r?.ok){if(/no config found/i.test(r?.error||""))return {views:[],note:"无已保存配置，可能为自动生成仪表盘。"};throw Error(r?.error||"仪表盘配置不可用");}if(!r.value||!Array.isArray(r.value.views))return {views:[],note:"此条目未返回 Lovelace 视图，可能为其他类型面板。"};return r.value;}
export async function automationConfig(p:Profile,e:Entity){const id=e.attributes?.id;if(domain(e)!=="automation"||typeof id!=="string"||!id||id.length>128)throw Error("此自动化缺少可编辑 ID，可能由 YAML 或蓝图管理");const data=await request(p,"/config/automation/config/"+encodeURIComponent(id));if(!data||typeof data!=="object"||Array.isArray(data))throw Error("自动化配置格式不支持");return {id,data};}
export function stable(x:any):string{if(Array.isArray(x))return "["+x.map(stable).join(",")+"]";if(x&&typeof x==="object")return "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+stable(x[k])).join(",")+"}";return JSON.stringify(x);}
export function automationDraft(base:any,alias:string,description:string){if(!alias.trim())throw Error("自动化名称不能为空");if(!base||typeof base!=="object"||Array.isArray(base))throw Error("配置格式异常");if(base.use_blueprint)throw Error("蓝图自动化仅支持查看，请使用 HA 原生编辑器修改");return {...base,alias:alias.trim(),description};}
export async function updateAutomation(p:Profile,e:Entity,base:any,alias:string,description:string){const current=await automationConfig(p,e);if(stable(current.data)!==stable(base))throw Error("自动化已被其他客户端修改，请重新读取");const next=automationDraft(current.data,alias,description);await request(p,"/config/automation/config/"+encodeURIComponent(current.id),"POST",next);const after=await automationConfig(p,e);if(after.data.alias!==next.alias||String(after.data.description||"")!==description)throw Error("HA 已接受请求，但修改未核实");return after.data;}
export function configTests(){const base={alias:"A",triggers:[{trigger:"state",entity_id:"light.test"}],actions:[{action:"light.turn_on",target:{entity_id:"light.test"}}]};const next=automationDraft(base," B ","说明");let reject=false;try{automationDraft({use_blueprint:{path:"test"}},"a","");}catch{reject=true;}return {automationPreserve:stable(next.triggers)===stable(base.triggers)&&stable(next.actions)===stable(base.actions)&&base.alias==="A",automationAlias:next.alias==="B",blueprintGuard:reject,stableKeyOrder:stable({a:1,b:2})===stable({b:2,a:1})};}

export async function integrationAction(p:Profile,baseline:any,action:"reload"|"disable"|"enable"){
 const id=baseline?.entry_id;if(typeof id!=="string"||!/^[a-zA-Z0-9_-]+$/.test(id))throw Error("集成 ID 无效");
 const current=(await listConfig(p,"integrations")).find(x=>x.entry_id===id);
 if(!current||current.domain!==baseline.domain||(current.disabled_by??null)!==(baseline.disabled_by??null))throw Error("集成配置已经变化，请重新读取");
 if(!["reload","disable","enable"].includes(action))throw Error("操作无效");
 let result:any;
 if(action==="reload"){if(current.disabled_by||current.supports_unload!==true)throw Error("当前集成不能重新加载");result=await request(p,"/config/config_entries/entry/"+encodeURIComponent(id)+"/reload","POST");if(result?.require_restart===false&&result?.success===false||result===false)throw Error("HA 报告重载失败");}
 else{if(action==="disable"&&current.disabled_by||action==="enable"&&current.disabled_by!=="user")throw Error("当前集成不可执行该操作");const r=(await wsCommands(p,[{type:"config_entries/disable",entry_id:id,disabled_by:action==="disable"?"user":null}]))[0];if(!r?.ok)throw Error(r?.error||"集成更新失败");result=r.value;}
 const after=(await listConfig(p,"integrations")).find(x=>x.entry_id===id);
 if(!after)throw Error("操作已返回，但集成状态未核实");
 if(action!=="reload"&&(after.disabled_by??null)!==(action==="disable"?"user":null))throw Error("操作已返回，但启停状态未核实");
 return {entry:after,requireRestart:!!result?.require_restart};
}
export function ruleDraft(base:any,alias:string,description:string,ruleText:Record<string,string>){
 const next=automationDraft(base,alias,description);
 for(const [key,text] of Object.entries(ruleText)){
  if(!["triggers","trigger","conditions","condition","actions","action"].includes(key)||!Object.prototype.hasOwnProperty.call(base,key))throw Error("不允许修改未知规则字段");
  let parsed:any;try{parsed=JSON.parse(text);}catch{throw Error(key+" 不是有效 JSON");}
  if(!Array.isArray(parsed)||parsed.some(x=>!x||typeof x!=="object"||Array.isArray(x)))throw Error(key+" 必须是对象数组");
  if(["trigger","triggers","action","actions"].includes(key)&&!parsed.length)throw Error(key+" 不能为空");
  next[key]=parsed;
 }return next;
}
export async function saveRuleConfig(p:Profile,e:Entity,base:any,next:any){
 const current=await automationConfig(p,e);
 if(stable(current.data)!==stable(base))throw Error("自动化已被其他客户端修改，请重新读取");
 if(base.use_blueprint)throw Error("蓝图自动化仅支持查看");
 await request(p,"/config/automation/config/"+encodeURIComponent(current.id),"POST",next);
 const after=await automationConfig(p,e);
 if(stable(after.data)!==stable(next))throw Error("HA 已接受保存，但完整配置未核实，请重新读取，不要重复提交");
 return after.data;
}
export function ruleTests(){const b={alias:"A",triggers:[{trigger:"state"}],actions:[{action:"light.turn_on"}],mode:"single"};const next=ruleDraft(b,"B","",{actions:'[{"action":"light.turn_off"}]'});let bad=false,unknown=false;try{ruleDraft(b,"A","",{actions:"[]"});}catch{bad=true;}try{ruleDraft(b,"A","",{mode:"[]"});}catch{unknown=true;}return {rulePreserve:next.mode==="single"&&next.triggers===b.triggers&&b.actions[0].action==="light.turn_on",ruleEdit:next.actions[0].action==="light.turn_off",ruleRejectEmpty:bad,ruleRejectUnknown:unknown};}
