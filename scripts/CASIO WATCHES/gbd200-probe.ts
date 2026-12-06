// Diagnostic task deliberately has no application-protocol write capability.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function probeTaskId(id:string){
  if(!UUID.test(id))throw Error("登记 UUID 无效")
  return "gbd200-"+id.toLowerCase()+"-probe"
}
export function parseProbeTaskId(id:unknown){
  if(typeof id!=="string")return null
  const m=/^gbd200-([0-9a-f-]{36})-probe$/.exec(id)
  return m&&UUID.test(m[1])?{id:m[1]}:null
}
const same=(a:unknown,b:string)=>typeof a==="string"&&a.toLowerCase()===b.toLowerCase()
const token=(v:unknown)=>typeof v==="string"&&v.length>0||typeof v==="number"&&Number.isSafeInteger(v)&&v>=0
export async function handleGbdProbe(event:any,context:any){
  const target=parseProbeTaskId(event?.taskId)
  if(!target)return false
  if(!Number.isSafeInteger(event.sequence)||event.sequence<0||!token(event.revision)||!token(event.generation)||!token(event.sessionEpoch))return true
  const epoch=JSON.stringify([event.taskId,event.revision,event.generation,event.sessionEpoch])
  const previous=await context.checkpoint.read()
  if(previous?.epoch===epoch&&Number.isSafeInteger(previous.sequence)&&event.sequence<=previous.sequence)return true
  let phase=String(event.type),detail="",keys:string[]=[]
  if(["connected","ready","notification"].includes(event.type)){
    if(!same(event.peripheralId,target.id)){
      console.log("CASIO probe: rejected different peripheral")
      return true
    }
    try{
      const state=await context.session.getState()
      keys=Object.keys(state??{}).sort()
      if(!same(state?.peripheralId,target.id)||state?.sessionEpoch!==event.sessionEpoch){
        phase="identityUnverified";detail="native identity/epoch missing or mismatched"
      }else{
        phase=event.type==="ready"?"subscriptionReady":event.type==="notification"?"notificationReceived":"linkConnected"
        detail="registered peripheral matched; no protocol writes"
      }
    }catch(e){phase="stateError";detail=String(e)}
  }else if(["error","gap","disconnected"].includes(event.type)){
    // An old terminal event must not overwrite a newer verified session.
    if(previous?.epoch&&previous.epoch!==epoch)return true
    detail=String(event.code??event.type)
  }else return true
  await context.checkpoint.write({version:1,epoch,sequence:event.sequence,phase,detail:detail.slice(0,200),at:Date.now(),stateKeys:keys})
  console.log("CASIO probe: "+phase+" · "+detail.slice(0,200)+" · state keys="+keys.join(","))
  return true
}
