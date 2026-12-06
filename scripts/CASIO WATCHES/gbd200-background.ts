import {GBD_ENROLLED_STEPS,GBD_CONFIRM_AFTER,enrolledGbdTransition,matchesGbdFrame,normalizeGbdFrame,currentTimePacket} from "./gbd200-init"

export const GBD_SERVICE = "26eb000d-b012-49a8-b1f8-394fb2032b0f"
export const GBD_RX = {serviceUUID: GBD_SERVICE, characteristicUUID: "26eb002d-b012-49a8-b1f8-394fb2032b0f"}
export const GBD_TX = {serviceUUID: GBD_SERVICE, characteristicUUID: "26eb002c-b012-49a8-b1f8-394fb2032b0f"}
export type WriteMode = "withResponse" | "withoutResponse"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MODE = (mode: WriteMode) => mode === "withResponse" ? "r" : "n"
export function taskId(peripheralId: string, tx: WriteMode, rx: WriteMode): string {
  if (!UUID.test(peripheralId)) throw new Error("无效的 iOS 设备标识")
  return "gbd200-" + peripheralId.toLowerCase() + "-" + MODE(tx) + MODE(rx)
}
export function parseTaskId(id: unknown) {
  if (typeof id !== "string") return null
  const m = /^gbd200-([0-9a-f-]{36})-([rn])([rn])$/.exec(id)
  if (!m || !UUID.test(m[1])) return null
  return {id: m[1], tx: (m[2] === "r" ? "withResponse" : "withoutResponse") as WriteMode,
    rx: (m[3] === "r" ? "withResponse" : "withoutResponse") as WriteMode}
}

type Token = string|number
type Event = {type:string;taskId:string;peripheralId?:string;revision:Token;generation:Token;sessionEpoch:Token;sequence:number;timestamp?:number;characteristic?:typeof GBD_RX;value?:any;code?:string}
type NativeState={peripheralId:string;lastSequence:number;sessionEpoch?:Token;revision?:Token;generation?:Token}
type NativeSession={
  getState():Promise<NativeState>
  writeValue(characteristic:typeof GBD_RX,value:any,mode:WriteMode,options:{timeoutMs:number}):Promise<unknown>
}
type Context={session:NativeSession;checkpoint:{read():Promise<unknown>;write(value:unknown):Promise<unknown>}}
type Phase="connected"|"applying"|"waitingResponse"|"waitingConfirmation"|"ready"|"recoveryRequired"|"disconnected"
type Snapshot={version:2;epoch:string;phase:Phase;sequence:number;updatedAt:number;detail:string;step?:number;cursor?:number;deadline?:number;previous?:number[]}
type Encode=(bytes:number[])=>any
const validSeq=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0
const token=(v:unknown):v is Token=>(typeof v==="number"&&Number.isSafeInteger(v)&&v>=0)||(typeof v==="string"&&v.length>0&&v.length<=128)
const same=(a:unknown,b:unknown)=>typeof a==="string"&&typeof b==="string"&&a.toLowerCase()===b.toLowerCase()
const byteArray=(v:unknown):v is number[]=>Array.isArray(v)&&v.length>0&&v.length<=512&&v.every(x=>Number.isInteger(x)&&x>=0&&x<=255)
function snapshot(v:unknown):Snapshot|null{
  if(!v||typeof v!=="object")return null
  const s=v as Snapshot
  if(s.version!==2||typeof s.epoch!=="string"||!validSeq(s.sequence)||
    !["connected","applying","waitingResponse","waitingConfirmation","ready","recoveryRequired","disconnected"].includes(s.phase))return null
  return s
}
const WAIT_MS=20000
// This entry never requests legacy managers or schedules a background timer.
// The native event stream, rather than a live JS promise, advances the protocol.
export async function handleGbdBackground(event:Event,context:Context,encode:Encode){
  const identity=parseTaskId(event.taskId)
  if(!identity||!validSeq(event.sequence)||!token(event.revision)||!token(event.generation)||!token(event.sessionEpoch))return
  const epoch=JSON.stringify([event.taskId,event.revision,event.generation,event.sessionEpoch])
  const rawCheckpoint=await context.checkpoint.read()
  const old=snapshot(rawCheckpoint)
  if(old?.epoch===epoch&&event.sequence<=old.sequence)return
  const save=async(phase:Phase,detail:string,extra:Partial<Snapshot>={})=>{
    await context.checkpoint.write({version:2,epoch,phase,sequence:event.sequence,updatedAt:Date.now(),detail:detail.slice(0,250),...extra})
    console.log("CASIO background: "+phase+" · "+detail.slice(0,250))
  }
  // Disconnect or gap invalidates only its own epoch. No native I/O on these events.
  if(event.type==="disconnected"||event.type==="gap"||event.type==="error"){
    if(old?.epoch===epoch){
      if(event.type==="gap"&&old.phase==="connected")await save("connected","协议尚未启动；等待订阅 READY")
      else await save(event.type==="disconnected"?"disconnected":"recoveryRequired",event.type+"；等待新会话或前台恢复")
    }
    return
  }
  if(!["connected","ready","notification"].includes(event.type))return
  if(!same(event.peripheralId,identity.id)){console.log("CASIO background: ignored mismatched peripheral");return}
  const assertSession=async()=>{
    const state=await context.session.getState()
    // Missing epoch is not an acceptable substitute for verified identity.
    if(!same(state.peripheralId,identity.id)||!token(state.sessionEpoch)||state.sessionEpoch!==event.sessionEpoch||
      (state.revision!==undefined&&state.revision!==event.revision)||(state.generation!==undefined&&state.generation!==event.generation)||
      !validSeq(state.lastSequence))throw Error("原生会话身份、代次或游标未确认")
    return state
  }
  try{await assertSession()}catch(e){console.log("CASIO background: rejected native event · "+String(e));return}
  // Limit each event to a short transaction; the native runtime imposes its
  // own (possibly shorter) budget. Do not assume a fixed total runtime.
  const started=Date.now(),budget=8000
  const write=async(characteristic:typeof GBD_RX,bytes:number[],mode:WriteMode)=>{
    if(!byteArray(bytes))throw Error("无效的写入数据")
    await assertSession()
    const remaining=budget-(Date.now()-started)
    if(remaining<1)throw Error("本次后台事务预算不足")
    await context.session.writeValue(characteristic,encode(bytes),mode,{timeoutMs:Math.min(4000,remaining)})
    await assertSession()
  }
  const send=async(step:number,previous:number[]|null)=>{
    const item=GBD_ENROLLED_STEPS[step]
    if(!item)throw Error("无效握手阶段")
    const cursor=(await assertSession()).lastSequence
    // Persist intent BEFORE the write, but never persist an outgoing command
    // for replay. A matching later notification alone can advance the step.
    await save("waitingResponse",item.label,{step,cursor,deadline:Date.now()+WAIT_MS,...(previous?{previous}:{})})
    await write(GBD_TX,item.request,identity.tx)
  }
  const confirm=async()=>{
    const cursor=(await assertSession()).lastSequence
    await save("waitingConfirmation","等待 47 01",{cursor,deadline:Date.now()+WAIT_MS})
    await write(GBD_RX,currentTimePacket(),identity.rx)
  }
  const fail=async(e:unknown)=>{
    // Never overwrite a checkpoint belonging to a newer native session.
    try{await assertSession()}catch(_){return}
    await save("recoveryRequired",String(e)+"；禁止同会话重放，等待新会话或前台恢复")
  }
  if(event.type==="connected"){
    if(old?.epoch!==epoch){
      // Old-format checkpoint in the same epoch is ambiguous: do not restart.
      if(rawCheckpoint&&typeof rawCheckpoint==="object"&&(rawCheckpoint as any).epoch===epoch)
        await save("recoveryRequired","旧版本未完成事务；需要新会话")
      else await save("connected","原生链路已连接，应用协议未就绪")
    }
    return
  }
  if(event.type==="ready"){
    if(old?.epoch===epoch&&old.phase!=="connected"){
      if(old.phase==="applying")await fail(Error("前一事务执行结果不确定"))
      else if((old.phase==="waitingResponse"||old.phase==="waitingConfirmation")&&(!Number.isFinite(old.deadline)||Date.now()>old.deadline!))await fail(Error("协议等待已过期"))
      return
    }
    if(!old&&rawCheckpoint&&typeof rawCheckpoint==="object"&&(rawCheckpoint as any).epoch===epoch){
      await fail(Error("旧版本事务不能在同会话重放"));return
    }
    try{await send(0,null)}catch(e){await fail(e)}
    return
  }
  if(old?.epoch!==epoch||old.phase==="disconnected"||old.phase==="recoveryRequired"||old.phase==="connected")return
  if(old.phase==="applying"){await fail(Error("前一事务执行结果不确定"));return}
  if(old.phase==="waitingResponse"||old.phase==="waitingConfirmation"){
    if(!validSeq(old.cursor)||!Number.isFinite(old.deadline)||Date.now()>old.deadline!){
      await fail(Error("等待响应超时或恢复记录不完整"));return
    }
    if(event.sequence<=old.cursor)return
  }
  if(event.characteristic?.serviceUUID?.toLowerCase()!==GBD_SERVICE||
    event.characteristic?.characteristicUUID?.toLowerCase()!==GBD_RX.characteristicUUID)return
  let frame:number[]
  try{const a=event.value?.toIntArray?.();if(!byteArray(a))throw Error("原生通知数据异常");frame=normalizeGbdFrame(a)}
  catch(e){await fail(e);return}
  try{
    if(old.phase==="waitingResponse"){
      const index=old.step
      if(typeof index!=="number"||!Number.isInteger(index)||!GBD_ENROLLED_STEPS[index])throw Error("无效的恢复阶段")
      if(!matchesGbdFrame(GBD_ENROLLED_STEPS[index].request,frame))return
      const previous=old.previous===undefined?null:old.previous
      if(previous!==null&&!byteArray(previous))throw Error("无效的回读记录")
      const transition=enrolledGbdTransition(index,frame,previous)
      // Mark response consumed before any follow-up write. If interrupted
      // mid-burst, a new context must not send those writes again.
      await save("applying",GBD_ENROLLED_STEPS[index].label,{step:index})
      for(const bytes of transition.writes)await write(GBD_RX,bytes,identity.rx)
      if(index===GBD_CONFIRM_AFTER)await confirm()
      else if(index===GBD_ENROLLED_STEPS.length-1)await save("ready","应用协议 READY")
      else await send(index+1,transition.saved)
      return
    }
    if(old.phase==="waitingConfirmation"){
      if(frame[0]!==0x47||(frame[1]!==1&&frame[1]!==2))return
      if(frame[1]===2)throw Error("需要前台交互式绑定确认")
      await send(GBD_CONFIRM_AFTER+1,null)
      return
    }
    if(old.phase==="ready"&&frame[0]===0x39&&frame[1]===0x00){
      await save("applying","手表请求对时")
      await write(GBD_RX,currentTimePacket(),identity.rx)
      await save("ready","已响应手表对时请求")
    }
  }catch(e){await fail(e)}
}
