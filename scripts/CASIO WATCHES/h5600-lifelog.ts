// DW-H5600 LifeLog implementation. Protocol references:
// izivkov/GShockAPI (MIT), main/api/src/main/java/org/avmedia/gshockapi/io/
// H5600LifeLogSync, H5600HealthIO, H5600HealthDecoder, H5600SleepDecoder,
// H5600BodyDecoder, H5600WorkoutTrigger; see https://github.com/izivkov/GShockAPI.
// Independent TypeScript implementation of the captured wire format.
// No watch-data erase, no fetched-workout marks, no external upload.
export type H5600HR={at:number;bpm:number;reliability:number|null}
export type H5600Oxygen={at:string;percent:number}
export type H5600Slot={at:number;steps:number|null;kcal:number|null}
export type H5600Stage={at:number;stage:"awake"|"rem"|"light"|"deep"}
export type H5600Day={date:string;steps:number|null;kcal:number|null;maxBpm:number|null;minBpm:number|null;restingBpm:number|null;activeSeconds:number|null;stepGoal:number|null}
export type H5600Night={date:string;startUtc:number|null;endUtc:number|null;score:number|null;recharge:number|null;totalMinutes:number|null;deepMinutes:number|null;lightMinutes:number|null;remMinutes:number|null;awakeMinutes:number|null;nightBpm:number|null;hrv:number|null;breathingRate:number|null;stages:H5600Stage[]}
export type H5600Capture={notifications:number[][];announcements:[number,number][]}
export type H5600Health={atUtc:number;today:H5600Day;closedDays:H5600Day[];heartRate:H5600HR[];oxygen:H5600Oxygen[];nights:H5600Night[];slots:H5600Slot[];warnings:string[]}
const MAX_RAW=2*1024*1024, MAX_BLOCKS=64
const MAX_CHUNK=512
function validBytes(b:number[]){return Array.isArray(b)&&b.every(n=>Number.isInteger(n)&&n>=0&&n<=255)}
function prefix(b:number[],...p:number[]){return p.length<=b.length&&p.every((v,i)=>b[i]===v)}
function u16(b:ArrayLike<number>,i:number){return i>=0&&i+2<=b.length?(b[i]|b[i+1]<<8):null}
function u32(b:ArrayLike<number>,i:number){return i>=0&&i+4<=b.length?((b[i]|b[i+1]<<8|b[i+2]<<16|b[i+3]<<24)>>>0):null}
function bounded(n:number|null,min:number,max:number):number|null{return n!==null&&Number.isFinite(n)&&n>=min&&n<=max?n:null}
function bcd(n:number){return Number.isInteger(n)&&n>=0&&n<=255&&(n>>4)<10&&(n&15)<10?(n>>4)*10+(n&15):null}
function utc(y:number,m:number,d:number,h=0,min=0,sec=0):number|null{
 if(y<2000||y>2099||m<1||m>12||d<1||d>31||h<0||h>23||min<0||min>59||sec<0||sec>59)return null
 const t=Date.UTC(y,m-1,d,h,min,sec),v=new Date(t)
 return v.getUTCDate()===d&&v.getUTCMonth()===m-1?t:null
}
function bcdDate(b:ArrayLike<number>,i=0,withTime=false,seconds=false):number|null{
 const y=bcd(b[i]),m=bcd(b[i+1]),d=bcd(b[i+2])
 const h=withTime?bcd(b[i+3]):0,min=withTime?bcd(b[i+4]):0,s=seconds?bcd(b[i+5]):0
 if(y==null||m==null||d==null||h==null||min==null||s==null)return null
 return utc(2000+y,m,d,h,min,s)
}
function dayUtc(t:number){return new Date(t).toISOString().slice(0,10)}
function localDate(t:number){const d=new Date(t);return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")}
function bpm(b:ArrayLike<number>,i:number){return bounded(u16(b,i),30,220)}
function finiteFloat(b:Uint8Array,i:number,min:number,max:number){if(i+4>b.length)return null;const v=new DataView(b.buffer,b.byteOffset+i,4).getFloat32(0,true);return bounded(v,min,max)}
function minutePair(b:Uint8Array,i:number){const h=b[i],m=b[i+1];return h<254&&m<60?h*60+m:null}
function hms(b:Uint8Array,i:number){const h=b[i],m=b[i+1],s=b[i+2];return h<254&&m<60&&s<60?h*3600+m*60+s:null}
function blankDay(date:string):H5600Day{return {date,steps:null,kcal:null,maxBpm:null,minBpm:null,restingBpm:null,activeSeconds:null,stepGoal:null}}
function chunks(body:Uint8Array|undefined,size:number){const a:Uint8Array[]=[];if(body)for(let i=0;i+size<=body.length;i+=size)a.push(body.subarray(i,i+size));return a}
export function reassembleH5600(c:H5600Capture):{header:Uint8Array;frames:Map<number,Uint8Array>}{
 if(!Array.isArray(c.announcements)||c.announcements.length>MAX_BLOCKS||!Array.isArray(c.notifications))throw Error("LifeLog capture format")
 const lengths=new Map<number,number>()
 for(const pair of c.announcements){
  if(!Array.isArray(pair)||pair.length!==2)throw Error("LifeLog announcement format")
  const [tag,n]=pair
  if(!Number.isInteger(tag)||tag<0||tag>=255||!Number.isInteger(n)||n<5||n>MAX_RAW||lengths.has(tag))throw Error("LifeLog announcement invalid")
  lengths.set(tag,n)
 }
 const blocks:[[number,number],...[number,number][]]=[[0,lengths.get(0)??20],...[...lengths].filter(([t])=>t!==0)]
 if(blocks[0][1]!==20)throw Error("LifeLog header size")
 const total=blocks.reduce((n,[,len])=>n+len+Math.ceil(len/MAX_CHUNK)*2,0)
 if(total>MAX_RAW)throw Error("LifeLog capture exceeds bound")
 const wire=new Uint8Array(total);let pos=0
 for(const b of c.notifications){
  if(!validBytes(b)||b[0]!==5||b.length<2)throw Error("LifeLog bulk prefix")
  if(pos+b.length-1>wire.length)throw Error("LifeLog excess bulk")
  wire.set(b.slice(1),pos);pos+=b.length-1
 }
 if(pos!==wire.length)throw Error("LifeLog incomplete bulk: "+pos+"/"+wire.length)
 let at=0;let header=new Uint8Array(0);const frames=new Map<number,Uint8Array>()
 for(const [tag,len] of blocks){
  const out=new Uint8Array(len);let n=0
  while(n<len){const take=Math.min(MAX_CHUNK,len-n);for(let j=0;j<take;j++)out[n+j]=wire[at+j]^255;at+=take+2;n+=take}
  // The two-byte trailer is stripped according to upstream capture rules.
  // Its checksum value is not verified here; strict block lengths and headers are.
  if(tag===0)header=out
  else {if(out[0]!==tag||u32(out,1)!==len)throw Error("LifeLog frame header mismatch 0x"+tag.toString(16));frames.set(tag,out.subarray(5))}
 }
 if(!prefix(Array.from(header),0,15,0,0,0))throw Error("LifeLog header magic")
 return {header,frames}
}
export function decodeH5600(c:H5600Capture,stepGoal:number|null=null):H5600Health{
 const {header:h,frames:f}=reassembleH5600(c)
 const atUtc=utc(2000+h[5],h[6],h[7],h[8],h[9])
 if(atUtc===null)throw Error("LifeLog header date")
 const today=blankDay(localDate(atUtc))
 today.steps=h[16]===0&&h[17]===0?bounded(u16(h,14),0,65533):null
 today.kcal=bounded(u16(h,18),0,65533)
 today.stepGoal=bounded(stepGoal,100,200000)
 const warnings=["当日步数为 LifeLog 头部读数，尚未逐日与手表显示校验","5分钟样本按 UTC 时间栅格归档，真实区间边界仍待实机核验","分块长度及类型已校验；校验尾字节尚未进行 CRC 数值验证"]
 const now=f.get(0x65)
 if(now){
  if(now[87]===0x5e){today.maxBpm=bpm(now,88);today.minBpm=bpm(now,90);today.restingBpm=bpm(now,92)}
  if(now.length>=37&&now[15]===0x62)today.activeSeconds=hms(now,34)
 }
 const bySlot=new Map<number,H5600Slot>()
 for(const tag of [0x50,0x51]){
  chunks(f.get(tag),4).forEach((r,i)=>{
   const v=bounded(u16(r,0),0,65500);if(v===null)return
   const at=Math.floor(atUtc/300000)*300000-i*300000,row=bySlot.get(at)??{at,steps:null,kcal:null}
   if(tag===0x50)row.steps=v;else row.kcal=v/128
   bySlot.set(at,row)
  })
 }
 const slots=[...bySlot.values()].sort((a,b)=>a.at-b.at)
 const heartRate:H5600HR[]=[]
 const heart=f.get(0x52)
 if(heart){const start=atUtc-Math.floor(new Date(atUtc).getUTCMinutes()%2)*60000
  chunks(heart,4).forEach((r,i)=>{const v=bounded(r[0],30,220);if(v!==null)heartRate.push({at:start-i*120000,bpm:v,reliability:[0,25,50,75,100].includes(r[1])?r[1]:null})})
 }
 heartRate.sort((a,b)=>a.at-b.at)
 const oxygen:H5600Oxygen[]=[]
 // 0x59 timestamps are exposed as raw watch calendar labels: its zone is not established.
 for(const r of chunks(f.get(0x59),10)){const t=bcdDate(r,0,true),v=bounded(r[6],50,100);if(t!==null&&v!==null)oxygen.push({at:new Date(t).toISOString().slice(0,16).replace("T"," "),percent:v})}
 const closedDays:H5600Day[]=[]
 for(const r of chunks(f.get(0x63),109)){
  const t=bcdDate(r);if(t===null)continue
  const d=blankDay(dayUtc(t))
  if(r[4]===0x5d){const e=bounded(u32(r,5),0,0xfffffffd);d.kcal=e===null?null:Math.floor(e/128)}
  if(r[9]===0x5c){d.steps=bounded(u32(r,10),0,100000);d.stepGoal=bounded(u32(r,14),100,200000)}
  if(r[25]===0x62)d.activeSeconds=hms(r,44)
  if(r[99]===0x5e){d.maxBpm=bpm(r,100);d.minBpm=bpm(r,102);d.restingBpm=bpm(r,104)}
  if(Object.entries(d).some(([k,v])=>k!=="date"&&v!==null))closedDays.push(d)
 }
 const nights:H5600Night[]=[]
 const stageRecords=chunks(f.get(0x53),2016)
 for(const [index,r] of chunks(f.get(0x5a),55).entries()){
  const date=bcdDate(r);if(date===null)continue
  const clock=(i:number)=>r[i]<24&&r[i+1]<60?date+(r[i]*60+r[i+1])*60000:null
  const startUtc=clock(48);let endUtc=clock(50)
  if(startUtc!==null&&endUtc!==null&&endUtc<startUtc)endUtc+=86400000
  const n:H5600Night={date:endUtc===null?dayUtc(date):localDate(endUtc),startUtc,endUtc,score:bounded(r[30],1,100),recharge:bounded(r[5],1,6),totalMinutes:minutePair(r,34),deepMinutes:minutePair(r,44),lightMinutes:minutePair(r,46),remMinutes:minutePair(r,42),awakeMinutes:bounded(r[40],0,253),nightBpm:bounded(r[12],20,250),hrv:bounded(u16(r,18),0,0xfdff),breathingRate:finiteFloat(r,22,0.01,79.99),stages:[]}
  const sr=stageRecords[index]
  if(sr&&startUtc!==null&&bcdDate(sr,0,true,true)!==null){
   const stages:Record<number,H5600Stage["stage"]>={[-2]:"awake",[-3]:"rem",[-5]:"light",[-6]:"deep"}
   for(let i=0;i<250;i++){
    const p=8+i*8,sec=u32(sr,p),kind=u32(sr,p+4)
    if(sec===0xfffffffe||sec===0xffffffff)break
    if(sec===null||sec>172800||kind===null)continue
    const stage=stages[kind|0];if(stage)n.stages.push({at:startUtc+sec*1000,stage})
   }
   n.stages.sort((a,b)=>a.at-b.at)
  }
  if(Object.entries(n).some(([k,v])=>k!=="date"&&k!=="stages"&&v!==null)||n.stages.length)nights.push(n)
 }
 return {atUtc,today,closedDays,heartRate,oxygen,nights,slots,warnings}
}
export type H5600Message={channel:23|24;bytes:number[]}
export type H5600Port={
 subscribe:(ch:23|24,fn:(b:number[])=>void)=>Promise<void>
 unsubscribe:(ch:23|24,fn:(b:number[])=>void)=>Promise<void>
 write:(ch:23|24,b:number[])=>Promise<void>
 onAbort:(fn:(e:unknown)=>void)=>()=>void
 valid:()=>boolean
 invalidate:(e:unknown)=>void
}
class Inbox {
 private q:H5600Message[]=[];private error:unknown=null
 private waiter:((m:H5600Message|null)=>void)|null=null
 private bytes=0
 push(channel:23|24,b:number[]){
  if(this.error)return
  // A preparing watch can repeat busy notifications faster than the poll.
  // Coalesce only this status; never coalesce bulk or transaction replies.
  if(channel===24&&prefix(b,0,1)){
   const i=this.q.findIndex(m=>m.channel===24&&prefix(m.bytes,0,1))
   if(i>=0){this.bytes-=this.q[i].bytes.length;this.q.splice(i,1)}
  }
  if(channel===24&&equal(b,READY)){
   for(let i=this.q.length-1;i>=0;i--)if(this.q[i].channel===24&&prefix(this.q[i].bytes,0,1)){this.bytes-=this.q[i].bytes.length;this.q.splice(i,1)}
  }
  if(!validBytes(b)||this.bytes+b.length>MAX_RAW||this.q.length>8192){this.fail(Error("LifeLog inbox overflow"));return}
  if(this.waiter){const w=this.waiter;this.waiter=null;w({channel,bytes:[...b]});return}
  this.q.push({channel,bytes:[...b]});this.bytes+=b.length
 }
 fail(e:unknown){if(this.error)return;this.error=e;const w=this.waiter;this.waiter=null;w?.(null)}
 async take(ms:number):Promise<H5600Message|null>{
  if(this.error)throw this.error
  if(this.q.length){const m=this.q.shift()!;this.bytes-=m.bytes.length;return m}
  if(this.waiter)throw Error("LifeLog inbox already has a waiter")
  const result=await new Promise<H5600Message|null>(resolve=>{const timer=setTimeout(()=>{this.waiter=null;resolve(null)},ms);this.waiter=m=>{clearTimeout(timer);resolve(m)}})
  if(this.error)throw this.error
  return result
 }
}
const START=[0,0x2e,255,255,255,255,255],READY=[0,0,0]
const equal=(a:number[],b:number[])=>a.length===b.length&&a.every((v,i)=>v===b[i])
export async function transferH5600(port:H5600Port,progress:(s:string)=>void,cancelled:()=>boolean,now=()=>Date.now()):Promise<H5600Capture>{
 const box=new Inbox(),capture:H5600Capture={notifications:[],announcements:[]},deadline=now()+180000
 let raw=0,started=false,finished=false
 const cb23=(b:number[])=>box.push(23,b),cb24=(b:number[])=>box.push(24,b)
 const unreg=port.onAbort(e=>box.fail(e))
 function check(){if(cancelled())throw Error("用户取消健康同步");if(!port.valid())throw Error("连接已变化");if(now()>=deadline)throw Error("LifeLog 总时限")}
 const send=async(ch:23|24,b:number[])=>{check();await port.write(ch,b);check()}
 async function until(match:(m:H5600Message)=>boolean,ms:number){
  const stop=Math.min(now()+ms,deadline)
  while(now()<stop){check();const m=await box.take(Math.min(1000,Math.max(1,stop-now())));if(m&&match(m))return m}
  throw Error("LifeLog setup timeout")
 }
 try{
  await port.subscribe(23,cb23);await port.subscribe(24,cb24)
  started=true;progress("等待手表准备 LifeLog");await send(23,START)
  const readyBy=Math.min(now()+60000,deadline);let ready=false
  while(now()<readyBy){await send(24,READY)
   const m=await box.take(1000);check()
   if(m?.channel===24&&equal(m.bytes,READY)){ready=true;break}
   if(m?.channel===24&&prefix(m.bytes,0,1)&&m.bytes[2]===1)throw Error("手表电量不足")
   // Busy replies can arrive continuously; poll at most once each second.
   await new Promise<void>(resolve=>{setTimeout(()=>resolve(),1000)})
  }
  if(!ready)throw Error("手表未准备好 LifeLog；可能有待传输训练")
  await send(24,[4,...Array(9).fill(0)])
  await until(m=>m.channel===24&&prefix(m.bytes,4,0),10000)
  await send(24,[4,1,24,0,24,0,0,0,220,5])
  await until(m=>m.channel===24&&prefix(m.bytes,4,0),10000)
  await send(24,[6,...Array(13).fill(0)])
  const setup=await until(m=>m.channel===24&&m.bytes.length===9&&m.bytes[0]===6,10000)
  await send(24,setup.bytes)
  await until(m=>m.channel===24&&m.bytes.length===9&&m.bytes[0]===6,10000)
  await send(23,START)
  progress("接收健康数据")
  while(!finished){
   check();const m=await box.take(1000);if(!m)continue
   const b=m.bytes
   if(m.channel===24&&b[0]===5){
    raw+=b.length-1;if(raw>MAX_RAW)throw Error("LifeLog 数据超限")
    capture.notifications.push(b)
    await send(24,[7,...Array(14).fill(0)])
   }else if(m.channel===23&&prefix(b,0,0x2e)){
    if(b.length>=6&&b[2]!==255){
     const tag=b[2],len=b[3]|b[4]<<8|b[5]<<16
     const prior=capture.announcements.find(x=>x[0]===tag)
     if(len<5||len>MAX_RAW||(prior&&prior[1]!==len)||(!prior&&capture.announcements.length>=MAX_BLOCKS))throw Error("LifeLog 长度声明冲突")
     if(!prior)capture.announcements.push([tag,len])
     progress("接收健康数据 · "+raw+" B")
    }
    await send(23,b)
   }else if(m.channel===23&&prefix(b,7,0x2e)){await send(23,b)}
   else if(m.channel===23&&prefix(b,4,0x2e)){await send(23,b);finished=true}
   else if(b[0]===3)throw Error("手表拒绝 LifeLog 传输")
  }
  // Never return a partial transfer; validate capture even if END arrived.
  reassembleH5600(capture)
  return capture
 }catch(e){if(started&&port.valid())port.invalidate(e);throw e}
 finally{
  unreg()
  if(port.valid()){try{await port.unsubscribe(24,cb24)}finally{await port.unsubscribe(23,cb23)}}
 }
}


// Local archive: deduplicate by actual sample timestamp, keep unknowns null and
// preserve previous known fields when a later partial read omits a metric.
export type H5600History={version:1;id:string;latestAt:number;days:H5600Day[];heartRate:H5600HR[];oxygen:H5600Oxygen[];nights:H5600Night[];slots:H5600Slot[];warnings:string[]}
const validDate=(s:unknown)=>{if(typeof s!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(s))return false;const t=Date.parse(s+"T00:00:00Z");return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===s}
const validStamp=(t:unknown):t is number=>typeof t==="number"&&Number.isFinite(t)&&t>=Date.UTC(2000,0,1)&&t<Date.UTC(2100,0,1)
const nullable=(v:unknown,min=0,max=1e9)=>v===null||(typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max)
const validDay=(d:any)=>!!d&&validDate(d.date)&&nullable(d.steps,0,100000)&&nullable(d.kcal)&&nullable(d.maxBpm,30,220)&&nullable(d.minBpm,30,220)&&nullable(d.restingBpm,30,220)&&nullable(d.activeSeconds)&&nullable(d.stepGoal,100,200000)
const validHr=(h:any)=>!!h&&validStamp(h.at)&&nullable(h.bpm,30,220)&&h.bpm!==null&&[null,0,25,50,75,100].includes(h.reliability)
const validOxygen=(o:any)=>!!o&&typeof o.at==="string"&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(o.at)&&nullable(o.percent,50,100)&&o.percent!==null
const validSlot=(s:any)=>!!s&&validStamp(s.at)&&nullable(s.steps,0,65500)&&nullable(s.kcal,0,65500/128)
const validNight=(n:any)=>!!n&&validDate(n.date)&&[n.startUtc,n.endUtc].every(t=>t===null||validStamp(t))&&nullable(n.score,1,100)&&nullable(n.recharge,1,6)&&[n.totalMinutes,n.deepMinutes,n.lightMinutes,n.remMinutes,n.awakeMinutes,n.hrv].every(v=>nullable(v))&&nullable(n.nightBpm,20,250)&&nullable(n.breathingRate,0.01,79.99)&&Array.isArray(n.stages)&&n.stages.length<=250&&n.stages.every((s:any)=>!!s&&validStamp(s.at)&&["awake","rem","light","deep"].includes(s.stage))
export function validateH5600History(value:unknown,id:string):H5600History{
 const h=value as H5600History
 if(!h||h.version!==1||h.id!==id||!validStamp(h.latestAt)||!Array.isArray(h.days)||h.days.length>90||!h.days.every(validDay)||!Array.isArray(h.heartRate)||h.heartRate.length>70000||!h.heartRate.every(validHr)||!Array.isArray(h.oxygen)||h.oxygen.length>10000||!h.oxygen.every(validOxygen)||!Array.isArray(h.nights)||h.nights.length>90||!h.nights.every(validNight)||!Array.isArray(h.slots)||h.slots.length>30000||!h.slots.every(validSlot)||!Array.isArray(h.warnings)||!h.warnings.every(w=>typeof w==="string"))throw Error("LifeLog 历史损坏，禁止覆盖")
 return h
}
function mergeKnown<T extends object>(a:T|undefined,b:T):T{
 if(!a)return {...b}
 return Object.assign({},a,Object.fromEntries(Object.entries(b).filter(([,v])=>v!==null&&(!Array.isArray(v)||v.length>0)))) as T
}
export function mergeH5600History(previous:H5600History|null,id:string,incoming:H5600Health):H5600History{
 if(previous)validateH5600History(previous,id)
 const days=new Map((previous?.days??[]).map(d=>[d.date,d])),hr=new Map((previous?.heartRate??[]).map(h=>[h.at,h])),oxygen=new Map((previous?.oxygen??[]).map(o=>[o.at,o])),nights=new Map((previous?.nights??[]).map(n=>[n.date,n])),slots=new Map((previous?.slots??[]).map(s=>[s.at,s]))
 for(const d of incoming.closedDays)days.set(d.date,mergeKnown(days.get(d.date),d))
 if(!previous||incoming.atUtc>=previous.latestAt||!days.has(incoming.today.date))days.set(incoming.today.date,mergeKnown(days.get(incoming.today.date),incoming.today))
 for(const h of incoming.heartRate){const old=hr.get(h.at);if(!old||incoming.atUtc>= (previous?.latestAt??0))hr.set(h.at,mergeKnown(old,h))}
 for(const o of incoming.oxygen)oxygen.set(o.at,o)
 for(const n of incoming.nights)nights.set(n.date,mergeKnown(nights.get(n.date),n))
 for(const s of incoming.slots)slots.set(s.at,mergeKnown(slots.get(s.at),s))
 const latestAt=Math.max(previous?.latestAt??0,incoming.atUtc),cut=latestAt-90*86400000,cutDate=localDate(cut)
 const h:H5600History={version:1,id,latestAt,days:[...days.values()].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,90),heartRate:[...hr.values()].filter(x=>x.at>=cut).sort((a,b)=>a.at-b.at).slice(-70000),oxygen:[...oxygen.values()].filter(x=>x.at.slice(0,10)>=cutDate).sort((a,b)=>a.at.localeCompare(b.at)).slice(-10000),nights:[...nights.values()].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,90),slots:[...slots.values()].filter(x=>x.at>=cut).sort((a,b)=>a.at-b.at).slice(-30000),warnings:incoming.warnings}
 return validateH5600History(h,id)
}
