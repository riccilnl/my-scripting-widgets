// Shared, injectable foreground ownership barriers. No background API is used
// unless supplied by the installed main script.
type Task={id:string;enabled?:boolean}
type List=()=>Promise<Task[]>
export async function stopNativeAndVerify(list:List,stop:(id:string)=>Promise<unknown>,remove=false){
  for(const t of await list()){
    if(remove||t.enabled!==false)await stop(t.id)
  }
  const remaining=await list()
  if(remove?remaining.length!==0:remaining.some(t=>t.enabled!==false))
    throw Error("未确认原生后台任务停止")
}
export async function enableNativeAndVerify(id:string,list:List,enable:(id:string)=>Promise<unknown>){
  const tasks=await list(),current=tasks.find(t=>t.id===id)
  if(!current)throw Error("后台执行包已失效，请重新连接并注册")
  if(tasks.some(t=>t.id!==id&&t.enabled!==false))throw Error("存在其他未停用的后台任务")
  if(current.enabled!==true)await enable(id)
  const result=(await list()).find(t=>t.id===id)
  if(result?.enabled!==true)throw Error("未确认后台任务启用")
  return result
}
export async function acquireForegroundAfterPause(pause:()=>Promise<void>,valid:()=>boolean,connect:()=>void){
  if(!valid())return false
  await pause()
  if(!valid())return false
  connect()
  return true
}
export async function acquireNativeAfterRelease<T>(release:()=>Promise<void>,valid:()=>boolean,enable:()=>Promise<T>){
  if(!valid())return null
  await release()
  if(!valid())return null
  return await enable()
}

// An enabled task for the same registered physical device can remain armed:
// Scripting explicitly arbitrates legacy foreground use of that device.
// A task that reports a different identity, or any competing enabled task,
// must not be treated as safe to preserve.
export function canKeepNativeTask(tasks:{id:string;enabled?:boolean;peripheralId?:string|null}[],id:string,peripheralId:string){
  const current=tasks.find(t=>t.id===id)
  return !!current&&current.enabled===true&&
    (current.peripheralId==null||typeof current.peripheralId==="string"&&current.peripheralId.toLowerCase()===peripheralId.toLowerCase())&&
    !tasks.some(t=>t.id!==id&&t.enabled!==false)
}
