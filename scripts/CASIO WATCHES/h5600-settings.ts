// DW-H5600 (module 3516) setting codecs.
// Wire layouts: izivkov/GShockAPI, WatchHealthCodecs.kt (MIT).
// No generic cross-model writes. Preserve unrecognized fields and flag bits.
export type HealthSettingId="heart"|"schedule"|"body"|"basic"|"goal"|"profile"|"alarm"
export type SettingDraft=Record<string,string>
type Field={key:string;label:string;options?:readonly string[]}
type Group={id:HealthSettingId;code:number;title:string;fields:readonly Field[]}
export const DWH_SETTING_GROUPS:readonly Group[]=[
 {id:"heart",code:0x41,title:"心率测量",fields:[{key:"mode",label:"模式",options:["关闭","活动期间","持续测量"]}]},
 {id:"schedule",code:0x4f,title:"睡眠计划",fields:[{key:"bed",label:"就寝时间 HH:MM"},{key:"wake",label:"起床时间 HH:MM"}]},
 {id:"body",code:0x4f,title:"训练及身体指标",fields:[{key:"background",label:"训练背景",options:["未设置","偶尔","规律","频繁","高强度","半专业","专业"]},{key:"maxMode",label:"最高心率来源",options:["自动","手动"]},{key:"max",label:"最高心率 bpm"},{key:"restMode",label:"静息心率来源",options:["自动","手动"]},{key:"rest",label:"静息心率 bpm"},{key:"voMode",label:"最大摄氧量来源",options:["自动","手动"]},{key:"vo",label:"最大摄氧量"}]},
 {id:"basic",code:0x13,title:"健康提醒及夜间时段",fields:[{key:"unit",label:"距离单位",options:["公里","英里"]},{key:"reminder",label:"步数提醒",options:["关闭","开启"]},{key:"start",label:"夜间开始 HH:MM"},{key:"end",label:"夜间结束 HH:MM"}]},
 {id:"goal",code:0x43,title:"手表步数目标",fields:[{key:"steps",label:"每日步数 (100–200000)"}]},
 {id:"profile",code:0x45,title:"个人资料（公制）",fields:[{key:"sex",label:"手表性别字段",options:["男","女"]},{key:"height",label:"身高 cm"},{key:"weight",label:"体重 kg"},{key:"birth",label:"出生日期 YYYY-MM-DD"}]},
 {id:"alarm",code:0x50,title:"智能闹钟",fields:[{key:"time",label:"时间 HH:MM"},{key:"enabled",label:"状态",options:["关闭","开启"]},{key:"snooze",label:"贪睡",options:["关闭","开启"]},{key:"window",label:"唤醒窗口",options:["15","30","45","60"]}]}
]
export function healthSettingGroup(id:HealthSettingId){const g=DWH_SETTING_GROUPS.find(g=>g.id===id);if(!g)throw Error("未知设置");return g}
const int=(s:string,min:number,max:number)=>{if(typeof s!=="string"||!/^\d+$/.test(s)||!Number.isInteger(Number(s))||Number(s)<min||Number(s)>max)throw Error("数值范围 "+min+"–"+max);return Number(s)}
const time=(s:string)=>{if(!/^\d{2}:\d{2}$/.test(s))throw Error("时间格式必须为 HH:MM");return [int(s.slice(0,2),0,23),int(s.slice(3),0,59)]}
const pad=(n:number)=>String(n).padStart(2,"0")
const clock=(f:number[],i:number)=>{if(f[i]>23||f[i+1]>59)throw Error("未知手表时间编码");return pad(f[i])+":"+pad(f[i+1])}
const setClock=(f:number[],i:number,s:string)=>{const [h,m]=time(s);f[i]=h;f[i+1]=m}
const bit=(f:number[],i:number,mask:number,on:boolean)=>{f[i]=on?f[i]|mask:f[i]&~mask}
const bcd=(x:number)=>{const a=x>>4,b=x&15;if(a>9||b>9)throw Error("BCD 格式异常");return a*10+b}
const toBcd=(x:number)=>Math.floor(x/10)*16+x%10
function dateParts(s:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw Error("出生日期格式异常");const [y,m,d]=s.split("-").map(Number);if(y<1900||y>2100||m<1||m>12||d<1||d>31)throw Error("出生日期范围异常");const x=new Date(Date.UTC(y,m-1,d));if(x.getUTCFullYear()!==y||x.getUTCMonth()!==m-1||x.getUTCDate()!==d)throw Error("无效出生日期");return [y,m,d]}
function profile(f:number[]){
 if(f[1]&12)throw Error("当前资料使用非公制单位；暂不开放修改")
 const p=f.map((v,i)=>i>=2&&i<=9?v^255:v)
 const pair=(i:number,low:boolean)=>low?bcd(p[i])+100*bcd(p[i+1]):100*bcd(p[i])+bcd(p[i+1])
 const candidates:{low:boolean;height:number;weight:number;birth:string}[]=[]
 for(const low of [true,false]){
  try{const h=pair(2,low),w=pair(4,low),y=pair(6,low),m=bcd(p[8]),d=bcd(p[9]),birth=y+"-"+pad(m)+"-"+pad(d);dateParts(birth);if(h>=100&&h<=250&&w>=20&&w<=300)candidates.push({low,height:h,weight:w,birth})}catch{}
 }
 if(candidates.length!==1)throw Error("个人资料编码不明确；拒绝猜测写入")
 return candidates[0]
}
function frame(id:HealthSettingId,input:number[]){
 const g=healthSettingGroup(id),min={heart:5,schedule:6,body:10,basic:17,goal:4,profile:10,alarm:5}[id]
 if(!Array.isArray(input)||input.length<min||input[0]!==g.code||input.some(v=>!Number.isInteger(v)||v<0||v>255))throw Error("手表设置帧格式异常")
 return [...input]
}
export function decodeDwhSetting(id:HealthSettingId,raw:number[]):SettingDraft{
 const f=frame(id,raw),s=(n:number)=>String(n)
 switch(id){
  case "heart":{const mode=f[1]&3;if(mode>2)throw Error("未知心率模式");return {mode:s(mode)}}
  case "schedule":return {bed:clock(f,2),wake:clock(f,4)}
  case "body":{if(f[1]>6)throw Error("未知训练背景");const metric=(i:number,min:number,max:number,mask:number)=>{const n=f[i];if(n>=min&&n<=max)return s(n);if(f[6]&mask)throw Error("手动身体指标编码异常");return ""};return {background:s(f[1]),maxMode:s(f[6]&1?1:0),max:metric(7,100,230,1),restMode:s(f[6]&2?1:0),rest:metric(8,30,120,2),voMode:s(f[6]&4?1:0),vo:metric(9,10,90,4)}}
  case "basic":return {unit:s(f[12]&1),reminder:s((f[12]>>1)&1),start:clock(f,13),end:clock(f,15)}
  case "goal":{const n=f[1]+256*f[2]+65536*f[3];if(n<100||n>200000)throw Error("步数目标编码异常");return {steps:s(n)}}
  case "profile":{const p=profile(f);return {sex:s(f[1]&1),height:s(p.height),weight:s(p.weight),birth:p.birth}}
  case "alarm":{if(![15,30,45,60].includes(f[4]))throw Error("未知唤醒窗口");return {time:clock(f,1),enabled:s(f[3]&1),snooze:s((f[3]>>1)&1),window:s([15,30,45,60].indexOf(f[4]))}}
 }
}
export function editableDwhSetting(id:HealthSettingId,d:SettingDraft):SettingDraft{
 const r={...d}
 if(id==="body"){for(const key of ["max","rest","vo"])if(r[key+"Mode"]==="0")r[key]=""}
 if(id==="alarm"&&r.enabled==="0")r.snooze="0"
 return r
}
export function sameDwhSetting(id:HealthSettingId,a:SettingDraft,b:SettingDraft){
 const x=editableDwhSetting(id,a),y=editableDwhSetting(id,b)
 return healthSettingGroup(id).fields.every(f=>x[f.key]===y[f.key])
}
export function patchDwhSetting(id:HealthSettingId,raw:number[],d:SettingDraft):number[]{
 const f=frame(id,raw);decodeDwhSetting(id,f)
 d=editableDwhSetting(id,d)
 switch(id){
  case "heart":f[1]=(f[1]&~3)|int(d.mode,0,2);break
  case "schedule":setClock(f,2,d.bed);setClock(f,4,d.wake);break
  case "body":{
   f[1]=int(d.background,0,6)
   for(const [key,i,mask,min,max] of [["max",7,1,100,230],["rest",8,2,30,120],["vo",9,4,10,90]] as const){
    const on=int(d[key+"Mode"],0,1)===1;bit(f,6,mask,on);if(on)f[i]=int(d[key],min,max)
   }break
  }
  case "basic":bit(f,12,1,int(d.unit,0,1)===1);bit(f,12,2,int(d.reminder,0,1)===1);setClock(f,13,d.start);setClock(f,15,d.end);break
  case "goal":{const n=int(d.steps,100,200000);f[1]=n&255;f[2]=n>>8&255;f[3]=n>>16&255;break}
  case "profile":{
   const p=profile(f),[y,m,day]=dateParts(d.birth)
   const pair=(i:number,n:number)=>{const a=toBcd(n%100)^255,b=toBcd(Math.floor(n/100))^255;f[i]=p.low?a:b;f[i+1]=p.low?b:a}
   bit(f,1,1,int(d.sex,0,1)===1);pair(2,int(d.height,100,250));pair(4,int(d.weight,20,300));pair(6,y);f[8]=toBcd(m)^255;f[9]=toBcd(day)^255;break
  }
  case "alarm":{setClock(f,1,d.time);const enabled=int(d.enabled,0,1)===1;bit(f,3,1,enabled);bit(f,3,2,enabled&&int(d.snooze,0,1)===1);f[4]=[15,30,45,60][int(d.window,0,3)];break}
 }
 // Never issue a frame which the codec itself cannot read back.
 if(!sameDwhSetting(id,decodeDwhSetting(id,f),d))throw Error("新设置编码无法回读")
 return f
}
