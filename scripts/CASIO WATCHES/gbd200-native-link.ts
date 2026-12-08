// Native connection ownership is independent of any one GATT/application epoch.
// No timers, BLE access or protocol work in this state machine.
export type LinkState={phase:"waiting"|"connected"|"reconnecting"|"failed"|"cancelled";generation:number;error?:unknown}
export class GbdNativeLink {
  private current:LinkState={phase:"waiting",generation:0}
  private listeners=new Set<()=>void>()
  snapshot():LinkState{return {...this.current}}
  private update(state:LinkState){
    this.current=state
    for(const notify of [...this.listeners])notify()
  }
  private terminal(){return this.current.phase==="cancelled"||this.current.phase==="failed"}
  connected(){
    if(this.terminal()||this.current.phase==="connected")return false
    this.update({phase:"connected",generation:this.current.generation+1});return true
  }
  initialPromiseResolved(connectedProperty:unknown,verifyGatt=false){
    // Only initial completion can confirm an initial connection. A late Promise
    // must never resurrect a disconnected or cancelled session.
    // A resolved native connect can start read-only GATT verification despite a stale SDK flag.
    // The caller must not publish transport READY until that verification succeeds.
    if(this.current.phase!=="waiting"||(connectedProperty===false&&!verifyGatt))return false
    return this.connected()
  }
  disconnected(isReconnecting:boolean,error:unknown){
    if(this.terminal())return false
    if(isReconnecting===true){
      if(this.current.phase==="reconnecting")return false
      this.update({phase:"reconnecting",generation:this.current.generation,error})
    }else this.update({phase:"failed",generation:this.current.generation,error:error??Error("原生连接已结束")})
    return true
  }
  failed(error:unknown){
    if(!this.terminal())this.update({phase:"failed",generation:this.current.generation,error})
  }
  cancel(){
    if(!this.terminal())this.update({phase:"cancelled",generation:this.current.generation,error:Error("连接已取消")})
  }
  isConnectedGeneration(generation:number){
    return this.current.phase==="connected"&&this.current.generation===generation
  }
  async waitConnected(after=0):Promise<number>{
    for(;;){
      const s=this.current
      if(s.phase==="failed"||s.phase==="cancelled")throw s.error??Error(s.phase)
      if(s.phase==="connected"&&s.generation>after)return s.generation
      await new Promise<void>(resolve=>{
        const wake=()=>{this.listeners.delete(wake);resolve()}
        this.listeners.add(wake)
      })
    }
  }
}
export class GbdPeripheralNotFound extends Error {}
// Only transient GATT discovery/transport failures are eligible; do not
// re-run an uncertain application-protocol handshake on this policy.
export function gbdGattRecoveryDelay(stage:string,error:unknown,attempts:number):number|null{
  if(stage!=="发现 GATT"||!Number.isInteger(attempts)||attempts<0||attempts>=3)return null
  const message=String(error)
  if(!/connection has timed out unexpectedly|GATT 初始化.{0,16}超时|发现服务超时|发现特征超时/i.test(message))return null
  return [5000,15000,30000][attempts]
}
