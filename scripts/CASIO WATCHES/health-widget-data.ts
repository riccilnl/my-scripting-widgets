// Read-only widget data adapter. No BLE, registry migrations, or storage writes.
export type HealthWidgetData={module:string|null;steps:number|null;kcal:number|null;goal:number|null;heartRate:number|null;resting:number|null;sleepMinutes:number|null;sleepDate:string|null;updatedAt:number|null;history:{date:string;steps:number|null}[];error:string|null}
export function readHealthWidget(read:(key:string)=>unknown,parameter:unknown,now:Date):HealthWidgetData{
  const blank=(module:string|null=null,error:string|null=null):HealthWidgetData=>({module,steps:null,kcal:null,goal:null,heartRate:null,resting:null,sleepMinutes:null,sleepDate:null,updatedAt:null,history:[],error});
  const obj=(v:any):any=>v&&typeof v==="object"&&!Array.isArray(v)?v:null;
  const num=(v:unknown,min=0,max=1e9):number|null=>typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
  const same=(a:unknown,b:unknown)=>typeof a==="string"&&typeof b==="string"&&a.toUpperCase()===b.toUpperCase();
  const day=(d:Date)=>d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
  const dateKey=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
  const stamp=(v:unknown)=>num(v,Date.UTC(2000,0,1),now.getTime()+60000);
  let requested:any=parameter;
  if(typeof requested==="string"){try{requested=JSON.parse(requested)}catch(_){}}
  if(obj(requested))requested=requested.module;
  if(requested===3506||requested===3516)requested=String(requested);
  if(typeof requested==="string")requested=requested.trim();
  const normalized=requested==="3506"||requested==="GBD-200"?"3506":requested==="3516"||requested==="DW-H5600"?"3516":null;
  const registry=obj(read("casio.watches.registryV4")),watches=obj(registry?.watches);
  if(!registry||registry.version!==4||!watches)return blank(null,"请先在客户端添加手表");
  const modules=["3506","3516"].filter(m=>typeof watches[m]?.peripheralId==="string"&&watches[m].peripheralId.trim());
  const pref=obj(obj(read("casio.watches.clientConnectionV1"))?.preferred);
  let module:string|null=normalized;
  if(!module&&requested!=null&&requested!==""&&requested!=="auto")return blank(null,"小组件型号参数无效");
  if(!module&&pref&&modules.includes(pref.module)&&same(pref.id,watches[pref.module].peripheralId))module=pref.module;
  if(!module&&modules.length===1)module=modules[0];
  if(!module)return blank(null,modules.length?"请指定小组件的手表型号":"请先添加手表");
  if(!modules.includes(module))return blank(module,"该手表尚未登记");
  const id=watches[module].peripheralId;
  const result=blank(module);
  result.goal=num(read("casio.watches.localStepGoalV1."+module+"."+id.toUpperCase()),100,100000);
  if(result.goal!==null&&!Number.isInteger(result.goal))result.goal=null;
  const today=day(now), byDay=new Map<string,{steps:number|null;kcal:number|null;at:number}>();
  if(module==="3506"){
    const a=obj(read("casio.watches.activityV1."+module+"."+id.toUpperCase()));
    if(!a)return result;
    if(a.version!==1||!same(a.peripheralId,id)||!Array.isArray(a.days))return blank(module,"活动缓存不可用");
    for(const row of a.days){
      const d=typeof row?.at==="string"?row.at.slice(0,10):null,t=stamp(row?.syncedAt);
      if(!dateKey(d)||t===null||d>today)continue;
      const old=byDay.get(d);
      if(!old||t>old.at)byDay.set(d,{steps:num(row.steps,0,4294967293),kcal:num(row.calories,0,65533),at:t});
      result.updatedAt=Math.max(result.updatedAt??0,t);
    }
  }else{
    const a=obj(read("casio.watches.dwhLifeLogV1."+id.toUpperCase()));
    if(!a)return result;
    if(a.version!==1||!same(a.id,id)||!Array.isArray(a.days)||!Array.isArray(a.heartRate)||!Array.isArray(a.nights))return blank(module,"健康缓存不可用");
    result.updatedAt=stamp(a.latestAt);
    for(const d of a.days){if(dateKey(d?.date)&&d.date<=today)byDay.set(d.date,{steps:num(d.steps,0,100000),kcal:num(d.kcal),at:result.updatedAt??0});}
    const daily=a.days.find((d:any)=>d?.date===today);
    result.resting=num(daily?.restingBpm,30,220);
    if(result.goal===null)result.goal=num(daily?.stepGoal,100,200000);
    let latest:{at:number;bpm:number}|null=null;
    for(const h of a.heartRate){const t=stamp(h?.at),b=num(h?.bpm,30,220);if(t!==null&&b!==null&&day(new Date(t))===today&&(!latest||t>latest.at))latest={at:t,bpm:b};}
    result.heartRate=latest?.bpm??null;
    let night:any=null;
    for(const n of a.nights){if(dateKey(n?.date)&&n.date<=today&&(!night||n.date>night.date))night=n;}
    if(night){result.sleepMinutes=num(night.totalMinutes,0,1440);result.sleepDate=night.date;}
  }
  const current=byDay.get(today);
  result.steps=current?.steps??null;result.kcal=current?.kcal??null;
  for(let i=6;i>=0;i--){const d=new Date(now);d.setDate(d.getDate()-i);const key=day(d);result.history.push({date:key,steps:byDay.get(key)?.steps??null});}
  return result;
}
