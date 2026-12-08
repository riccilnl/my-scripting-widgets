// Durable deterministic regression for the actual production protocol modules.
// No native Bluetooth manager or peripheral I/O is created by these tests.
import {handleGbdBackground,taskId,parseTaskId,GBD_TX,GBD_RX} from "./gbd200-background"
import {initializeGbd200Protocol,GBD_ENROLLED_STEPS} from "./gbd200-init"
import {handleGbdProbe,probeTaskId,parseProbeTaskId} from "./gbd200-probe"
import {GbdNativeLink,gbdGattRecoveryDelay} from "./gbd200-native-link"
import {inferGbdClock,validWireHours,validClockEvidence,shouldAutoReadActivity,formatGbdSyncTime,ACTIVITY_REFRESH_MS,ACTIVITY_RETRY_MS} from "./gbd200-activity"
import {stopNativeAndVerify,enableNativeAndVerify,acquireForegroundAfterPause,acquireNativeAfterRelease,canKeepNativeTask} from "./gbd200-ownership"

const ID="12345678-aaaa-bbbb-cccc-0123456789ab",OTHER="12345678-aaaa-bbbb-cccc-0123456789ac"
const TASK=taskId(ID,"withResponse","withResponse")
const encode=(bytes:number[])=>({toIntArray:()=>[...bytes]})
const assert=(v:unknown,msg:string)=>{if(!v)throw Error(msg)}
const equal=(a:unknown,b:unknown,msg:string)=>assert(JSON.stringify(a)===JSON.stringify(b),msg+" "+JSON.stringify(a)+" != "+JSON.stringify(b))
function response(a:number[]):number[]{
  switch(a[0]){
    case 0x22:return [0x22,0,1,2,3,4,5,6,7,8,9,2]
    case 0x1d:return [0x1d,...Array(14).fill(0)]
    case 0x1e:return [0x1e,a[1],0,0,0,0,0]
    case 0x1f:return [0x1f,a[1],...Array(18).fill(0)]
    default:return [...a,...Array(8).fill(0)]
  }
}
type Trace={char:string;bytes:number[]}
class Fake {
  seq=0;epoch=1;revision=1;generation=1;id=ID;state:any=null;queue:any[]=[];trace:Trace[]=[]
  delaySignal=false;signal=1;omitEpoch=false;wrongNativeId=false;failAt=0;checkpointFailure=false
  omitReply=-1;shortReply=-1;wrongSlot=false;blank=false;wrapped=true;latency=0;clock=0
  event(type:string,extra:any={}){
    return {type,taskId:TASK,peripheralId:this.id,revision:this.revision,generation:this.generation,sessionEpoch:this.epoch,sequence:++this.seq,timestamp:Date.now(),...extra}
  }
  notify(bytes:number[],extra:any={}){
    const e=this.event("notification",{characteristic:GBD_RX,value:encode(bytes),...extra})
    this.queue.push(e);return e
  }
  session={
    getState:async()=>({peripheralId:this.wrongNativeId?OTHER:this.id,lastSequence:this.seq,
      ...(this.omitEpoch?{}:{sessionEpoch:this.epoch}),revision:this.revision,generation:this.generation}),
    writeValue:async(c:any,d:any,mode:any,opt:any)=>{
      assert(c.serviceUUID===GBD_RX.serviceUUID,"service")
      assert(mode==="withResponse","write mode")
      assert(opt.timeoutMs>=1&&opt.timeoutMs<=4000,"native timeout cap")
      this.clock+=this.latency
      const a=d.toIntArray()
      this.trace.push({char:c.characteristicUUID,bytes:a})
      if(this.failAt===this.trace.length)throw Error("uncertain write")
      if(c.characteristicUUID===GBD_TX.characteristicUUID){
        if(a[0]===this.omitReply)return
        let b=this.blank&&a[0]===0x22?[0x22,...Array(11).fill(0)]:a[0]===this.shortReply?[...a]:response(a)
        if(this.wrongSlot&&a[0]===0x1e)b=[0x1e,1-a[1],0,0,0,0,0]
        this.notify([0x0a,2])
        this.notify(this.wrapped?[0xff,0x81,...b]:b)
      }else if(a[0]===0x09&&!this.delaySignal)this.notify([0x47,this.signal])
    }
  }
  checkpoint={
    read:async()=>this.state===null?null:JSON.parse(JSON.stringify(this.state)),
    write:async(v:any)=>{if(this.checkpointFailure)throw Error("checkpoint rejected");this.state=JSON.parse(JSON.stringify(v))}
  }
  async fire(type:string,extra:any={}){const e=this.event(type,extra);await this.dispatch(e);return e}
  async dispatch(e:any){
    // Each call reconstructs the handler state solely from persisted JSON.
    await handleGbdBackground(e,this,encode)
  }
  async drain(limit=150){
    for(let i=0;this.queue.length;i++){
      assert(i<limit,"event loop bound")
      await this.dispatch(this.queue.shift())
    }
  }
  async ready(){await this.fire("connected");await this.fire("ready");await this.drain()}
  requests(){return this.trace.filter(t=>t.char===GBD_TX.characteristicUUID).map(t=>t.bytes)}
  writes(){return this.trace.filter(t=>t.char===GBD_RX.characteristicUUID).map(t=>t.bytes)}
}
const stableTrace=(trace:Trace[])=>trace.map(t=>({char:t.char,bytes:t.char===GBD_RX.characteristicUUID&&t.bytes[0]===0x09?[0x09]:t.bytes}))

export async function runGbdBackgroundTests(){
  const passed:string[]=[],failed:{test:string;error:string}[]=[]
  const test=async(name:string,fn:()=>any)=>{try{await fn();passed.push(name)}catch(e){failed.push({test:name,error:String(e)})}}
  await test("exact UUID and encoded write modes",()=>{equal(parseTaskId(TASK),{id:ID,tx:"withResponse",rx:"withResponse"},"task ID");assert(!parseTaskId("gbd200-invalid-rr"),"reject bad ID")})
  await test("connected does not claim application READY",async()=>{const f=new Fake();await f.fire("connected");equal(f.state.phase,"connected","phase");equal(f.trace.length,0,"no I/O")})
  await test("full 17-stage handshake across independent events",async()=>{
    const f=new Fake();await f.fire("ready");equal(f.trace.length,1,"only first request");equal(f.state.phase,"waitingResponse","pending")
    await f.drain();equal(f.state.phase,"ready","phase");equal(f.requests(),[[0x22],[0x10],[0x26],[0x28],[0x20],[0x28],[0x20],[0x28],[0x1d],[0x1e,0],[0x1e,1],[0x1f,0],[0x1f,1],[0x2f],[0x45],[0x13],[0x20]],"required request order");equal(f.trace.length,28,"all native writes")
  })
  await test("foreground and background preserve enrolled wire order",async()=>{
    const f=new Fake();await f.ready();const trace:Trace[]=[]
    await initializeGbd200Protocol({
      requestFeature:async(a)=>{trace.push({char:GBD_TX.characteristicUUID,bytes:[...a]});return response(a)},
      write2D:async(a)=>{trace.push({char:GBD_RX.characteristicUUID,bytes:[...a]})},
      sendFeatureRequest:async(a)=>{trace.push({char:GBD_TX.characteristicUUID,bytes:[...a]})},
      waitForResponse:async(_l,match)=>{const a=[0x47,1];assert(match(a),"confirmation");return a}
    },false)
    equal(stableTrace(f.trace),stableTrace(trace),"wire trace")
  })
  await test("registered reopen requires confirmation and positive Basic/Version reads, not redundant Watch Condition",async()=>{
    const requests:number[][]=[];let confirmed=false
    await initializeGbd200Protocol({
      requestFeature:async(a)=>{requests.push([...a]);if(confirmed&&a[0]===0x28)throw Error("post Watch Condition timeout");return response(a)},
      write2D:async()=>{},sendFeatureRequest:async()=>{},
      waitForResponse:async(_l,match)=>{const a=[0x47,1];assert(match(a),"confirmation");confirmed=true;return a}
    },false)
    equal(requests.slice(-2),[[0x13],[0x20]],"positive post confirmation readback")
    let rejected=false
    try{await initializeGbd200Protocol({
      requestFeature:async(a)=>{if(confirmed&&a[0]===0x13)throw Error("Basic timeout");return response(a)},
      write2D:async()=>{},sendFeatureRequest:async()=>{},
      waitForResponse:async()=>[0x47,1]
    },false)}catch(e){rejected=String(e).includes("Basic timeout")}
    assert(rejected,"mandatory post confirmation read still blocks failure")
  })
  await test("foreground accepts wrapped 47 confirmation without extra writes",async()=>{
    const f=new Fake();await f.ready();const trace:Trace[]=[]
    await initializeGbd200Protocol({
      requestFeature:async(a)=>{trace.push({char:GBD_TX.characteristicUUID,bytes:[...a]});return response(a)},
      write2D:async(a)=>{trace.push({char:GBD_RX.characteristicUUID,bytes:[...a]})},
      sendFeatureRequest:async(a)=>{trace.push({char:GBD_TX.characteristicUUID,bytes:[...a]})},
      waitForResponse:async(_l,match)=>{const a=[0xff,0x81,0x47,1];assert(match(a),"wrapped confirmation");assert(!match([0xff,0x81,0x47,3]),"unexpected signal");return a}
    },false)
    equal(stableTrace(f.trace),stableTrace(trace),"wire trace")
  })
  await test("first enrollment preserves interactive confirmation",async()=>{
    let n=0;const f=new Fake()
    await initializeGbd200Protocol({
      requestFeature:async(a)=>{f.trace.push({char:GBD_TX.characteristicUUID,bytes:a});return response(a)},
      write2D:async(a)=>{f.trace.push({char:GBD_RX.characteristicUUID,bytes:a})},
      sendFeatureRequest:async(a)=>{f.trace.push({char:GBD_TX.characteristicUUID,bytes:a})},
      waitForResponse:async(_l,match)=>{const a=[0xff,0x81,0x47,++n===1?2:1];assert(match(a),"pair signal");return a}
    },true)
    assert(n===2&&f.requests().some(a=>a[0]===0x3d),"pair continuation")
  })
  await test("duplicate ready and notifications do not replay",async()=>{
    const f=new Fake();await f.fire("ready");const first=f.queue[f.queue.length-1];await f.drain();const n=f.trace.length
    await f.fire("ready");await f.dispatch(first);equal(f.trace.length,n,"no replay")
  })
  await test("incorrect peripheral never receives a write",async()=>{const f=new Fake();await f.fire("ready",{peripheralId:OTHER});equal(f.trace.length,0,"event ID");f.wrongNativeId=true;await f.fire("ready");equal(f.trace.length,0,"native ID")})
  await test("missing native epoch fails closed",async()=>{const f=new Fake();f.omitEpoch=true;await f.fire("ready");equal(f.trace.length,0,"no writes")})
  await test("old epoch and old revision rejected",async()=>{const f=new Fake();f.epoch=2;await f.fire("ready",{sessionEpoch:1});await f.fire("ready",{revision:0});await f.fire("ready",{generation:0});equal(f.trace.length,0,"old events")})
  await test("new epoch after disconnect restores",async()=>{const f=new Fake();await f.ready();await f.fire("disconnected");equal(f.state.phase,"disconnected","phase");f.epoch++;await f.ready();equal(f.state.phase,"ready","phase");equal(f.trace.length,56,"two handshakes")})
  await test("late gap from old epoch cannot invalidate new one",async()=>{const f=new Fake();await f.ready();f.epoch++;await f.ready();const old=f.state.epoch;await f.fire("gap",{sessionEpoch:1});equal(f.state.epoch,old,"epoch");equal(f.state.phase,"ready","phase")})
  await test("current gap requires new session",async()=>{const f=new Fake();await f.ready();await f.fire("gap");equal(f.state.phase,"recoveryRequired","phase");const n=f.trace.length;await f.fire("ready");equal(f.trace.length,n,"no replay");f.epoch++;await f.ready();equal(f.state.phase,"ready","new epoch")})
  await test("delayed confirmation proceeds without replay",async()=>{const f=new Fake();f.delaySignal=true;await f.ready();equal(f.state.phase,"waitingConfirmation","phase");const n=f.trace.length;f.notify([0x47,1]);await f.drain();equal(f.state.phase,"ready","phase");equal(f.trace.length,n+2,"only post-confirmation")})
  await test("expired confirmation requires recovery on next event",async()=>{const f=new Fake();f.delaySignal=true;await f.ready();f.state.deadline=Date.now()-1;const n=f.trace.length;f.notify([0x47,1]);await f.drain();equal(f.state.phase,"recoveryRequired","phase");equal(f.trace.length,n,"no expired write")})
  await test("interactive binding not performed in background",async()=>{const f=new Fake();f.signal=2;await f.ready();equal(f.state.phase,"recoveryRequired","phase");assert(!f.requests().some(a=>a[0]===0x3d),"no pair write")})
  await test("blank binding info not overwritten",async()=>{const f=new Fake();f.blank=true;await f.ready();equal(f.state.phase,"recoveryRequired","phase");equal(f.trace.length,1,"read only")})
  await test("short echo response rejected",async()=>{const f=new Fake();f.shortReply=0x1d;await f.ready();equal(f.state.phase,"recoveryRequired","phase");assert(!f.writes().some(a=>a[0]===0x1d),"no echo")})
  await test("wrong slot ignored then deadline expires",async()=>{const f=new Fake();f.wrongSlot=true;await f.ready();equal(f.state.phase,"waitingResponse","phase");f.state.deadline=Date.now()-1;await f.fire("ready");equal(f.state.phase,"recoveryRequired","phase");assert(!f.writes().some(a=>a[0]===0x1e),"no wrong echo")})
  await test("silent feature timeout is handled on next event",async()=>{const f=new Fake();f.omitReply=0x10;await f.ready();equal(f.state.phase,"waitingResponse","phase");f.state.deadline=Date.now()-1;const n=f.trace.length;await f.fire("ready");equal(f.state.phase,"recoveryRequired","phase");equal(f.trace.length,n,"no timeout replay")})
  await test("checkpoint rejection prevents initial command",async()=>{const f=new Fake();f.checkpointFailure=true;try{await f.fire("ready")}catch(_){}equal(f.trace.length,0,"no I/O")})
  await test("interrupted applying checkpoint never replays",async()=>{const f=new Fake();await f.fire("ready");f.state.phase="applying";const n=f.trace.length;await f.drain();equal(f.state.phase,"recoveryRequired","phase");equal(f.trace.length,n,"no replay")})
  await test("write failure stops current session",async()=>{const f=new Fake();f.failAt=5;await f.ready();equal(f.state.phase,"recoveryRequired","phase");const n=f.trace.length;await f.fire("ready");equal(f.trace.length,n,"no replay")})
  await test("old schema same epoch cannot restart",async()=>{const f=new Fake();f.state={version:1,epoch:JSON.stringify([TASK,1,1,1]),phase:"initializing",sequence:0};await f.fire("ready");equal(f.trace.length,0,"no replay");equal(f.state.phase,"recoveryRequired","phase")})
  await test("time request only after application READY; duplicate ignored",async()=>{const f=new Fake();f.notify([0x39,0]);await f.drain();equal(f.trace.length,0,"not ready");await f.ready();const n=f.trace.length;const e=f.notify([0x39,0]);await f.drain();await f.dispatch(e);equal(f.trace.length,n+1,"one time write")})
  await test("large cumulative latency no longer exhausts single event",async()=>{
    const f=new Fake();f.latency=600;const actual=Date.now,base=actual();Date.now=()=>base+f.clock
    try{await f.ready();equal(f.state.phase,"ready","phase");assert(f.clock>15000,"over old aggregate budget")}finally{Date.now=actual}
  })
  await test("short event budget failure refuses to replay uncertain writes",async()=>{
    const f=new Fake();f.latency=2500;const actual=Date.now,base=actual();Date.now=()=>base+f.clock
    try{await f.ready();equal(f.state.phase,"recoveryRequired","phase");const n=f.trace.length;await f.fire("ready");equal(f.trace.length,n,"no replay")}finally{Date.now=actual}
  })
  await test("pre-initialization gap is recoverable without replay",async()=>{const f=new Fake();await f.fire("connected");await f.fire("gap");equal(f.state.phase,"connected","phase");await f.fire("ready");await f.drain();equal(f.state.phase,"ready","phase")})
  await test("native stop readback must confirm disabled",async()=>{
    let calls=0;let rejected=false
    try{await stopNativeAndVerify(async()=>[{id:TASK,enabled:true}],async()=>{calls++})}catch(_){rejected=true}
    assert(rejected&&calls===1,"unconfirmed native stop")
  })
  await test("missing enabled flag cannot confirm stop",async()=>{
    let rejected=false;try{await stopNativeAndVerify(async()=>[{id:TASK}],async()=>{})}catch(_){rejected=true}
    assert(rejected,"unknown flag")
  })
  await test("native removal requires empty readback",async()=>{
    let rejected=false;try{await stopNativeAndVerify(async()=>[{id:TASK,enabled:false}],async()=>{},true)}catch(_){rejected=true}
    assert(rejected,"unconfirmed unregister")
  })
  await test("native enable requires positive readback and no competing task",async()=>{
    let tasks=[{id:TASK,enabled:false}];await enableNativeAndVerify(TASK,async()=>tasks,async()=>{tasks=[{id:TASK,enabled:true}]})
    let rejected=false;try{await enableNativeAndVerify(TASK,async()=>[{id:TASK,enabled:false},{id:"other",enabled:true}],async()=>{})}catch(_){rejected=true}
    assert(rejected,"competing task")
  })
  await test("failed foreground release never enables native task",async()=>{
    let enabled=false;try{await acquireNativeAfterRelease(async()=>{throw Error("release failed")},()=>true,async()=>{enabled=true})}catch(_){}
    assert(!enabled,"no overlap")
  })
  await test("failed native pause never starts legacy connection",async()=>{
    let connected=false;try{await acquireForegroundAfterPause(async()=>{throw Error("pause failed")},()=>true,()=>{connected=true})}catch(_){}
    assert(!connected,"no overlap")
  })
  await test("stale lifecycle generation cannot enable or connect",async()=>{
    let valid=true,enabled=false,connected=false
    await acquireNativeAfterRelease(async()=>{valid=false},()=>valid,async()=>{enabled=true})
    valid=true;await acquireForegroundAfterPause(async()=>{valid=false},()=>valid,()=>{connected=true})
    assert(!enabled&&!connected,"stale transition")
  })
  await test("successful ownership acquisition preserves barrier order",async()=>{
    const trace:string[]=[]
    await acquireNativeAfterRelease(async()=>{trace.push("release")},()=>true,async()=>{trace.push("enable")})
    await acquireForegroundAfterPause(async()=>{trace.push("pause")},()=>true,()=>{trace.push("connect")})
    equal(trace,["release","enable","pause","connect"],"order")
  })
  await test("probe ID is separate from writable protocol task",()=>{
    const id=probeTaskId(ID);equal(parseProbeTaskId(id),{id:ID},"probe identity");assert(!parseTaskId(id),"not writable");assert(!parseProbeTaskId(TASK),"not probe")
  })
  await test("probe connected and ready never perform protocol writes",async()=>{
    const f=new Fake(),id=probeTaskId(ID)
    await handleGbdProbe(f.event("connected",{taskId:id}),f);equal(f.state.phase,"linkConnected","connected")
    const ready=f.event("ready",{taskId:id})
    await handleGbdProbe(ready,f);equal(f.state.phase,"subscriptionReady","ready")
    const n=f.state.sequence
    await handleGbdProbe(ready,f);equal(f.state.sequence,n,"duplicate ignored")
    await handleGbdProbe(f.event("notification",{taskId:id,value:encode([0x39,0]),characteristic:GBD_RX}),f)
    equal(f.state.phase,"notificationReceived","notification");equal(f.trace.length,0,"no writes")
  })
  await test("probe rejects unrelated peripheral and old terminal event",async()=>{
    const f=new Fake(),id=probeTaskId(ID)
    await handleGbdProbe(f.event("ready",{taskId:id,peripheralId:OTHER}),f);equal(f.state,null,"wrong device")
    f.epoch=2;await handleGbdProbe(f.event("ready",{taskId:id}),f)
    await handleGbdProbe(f.event("disconnected",{taskId:id,sessionEpoch:1}),f)
    equal(f.state.phase,"subscriptionReady","old disconnect ignored");equal(f.trace.length,0,"no writes")
  })
  await test("probe records missing epoch instead of asserting verified identity",async()=>{
    const f=new Fake();f.omitEpoch=true
    await handleGbdProbe(f.event("ready",{taskId:probeTaskId(ID)}),f)
    equal(f.state.phase,"identityUnverified","native schema not verified");equal(f.trace.length,0,"no writes")
  })
  await test("native initial request stays pending without a JS timeout",async()=>{
    const link=new GbdNativeLink();let settled=false
    const result=link.waitConnected().then(n=>{settled=true;return n})
    const original=Date.now;const now=original()
    try{Date.now=()=>now+600000;await Promise.resolve();assert(!settled&&link.snapshot().phase==="waiting","no elapsed-time cancellation")}
    finally{Date.now=original}
    link.connected();equal(await result,1,"late connection accepted")
  })
  await test("native disconnect with isReconnecting preserves owner and next epoch",async()=>{
    const link=new GbdNativeLink();link.connected();const first=await link.waitConnected()
    link.disconnected(true,Error("out of range"));equal(link.snapshot().phase,"reconnecting","native pending");assert(!link.isConnectedGeneration(first),"old epoch invalidated")
    const next=link.waitConnected(first);link.connected();equal(await next,2,"new epoch");assert(link.isConnectedGeneration(2),"new live generation")
  })
  await test("duplicate connected callback cannot reinitialize current epoch",async()=>{
    const link=new GbdNativeLink();assert(link.connected(),"first");assert(!link.connected(),"duplicate");equal(await link.waitConnected(),1,"single generation")
  })
  await test("late initial Promise completion cannot confirm a native reconnect",async()=>{
    const link=new GbdNativeLink();link.connected();link.disconnected(true,Error("loss"))
    assert(!link.initialPromiseResolved(true),"late completion rejected");equal(link.snapshot().phase,"reconnecting","still pending")
    link.connected();equal(await link.waitConnected(1),2,"actual callback")
  })
  await test("initial Promise requires compatible native state",async()=>{
    const link=new GbdNativeLink();assert(!link.initialPromiseResolved(false),"explicit false cannot be connected")
    assert(!link.initialPromiseResolved(undefined),"missing SDK state is not confirmation")
    assert(link.initialPromiseResolved(true),"successful native Promise with connected state");equal(await link.waitConnected(),1,"confirmed")
    const stale=new GbdNativeLink()
    assert(stale.initialPromiseResolved(false,true),"explicit opt-in permits read-only verification after resolved native connect")
    equal(stale.snapshot().phase,"verifying","candidate not connected");equal(await stale.waitCandidate(),1,"candidate epoch")
    assert(!stale.isConnectedGeneration(1),"must not mark candidate connected")
    assert(stale.confirmGatt(1),"fresh GATT proves same epoch");equal(await stale.waitConnected(),1,"GATT confirmed")
    const unknown=new GbdNativeLink();assert(unknown.initialPromiseResolved(undefined,true),"missing SDK state can be verified")
    unknown.disconnected(true,null);assert(!unknown.confirmGatt(1),"late GATT proof cannot resurrect lost link")
    unknown.connected();equal(await unknown.waitConnected(1),2,"new native callback proves new epoch")
  })
  await test("cancellation wakes initial waiter and rejects late events",async()=>{
    const link=new GbdNativeLink(),pending=link.waitConnected().then(()=>false,()=>true)
    link.cancel();assert(await pending,"cancelled wait");assert(!link.connected()&&!link.initialPromiseResolved(true),"stale callbacks rejected")
  })
  await test("cancelled auto-reconnect cannot resume old epoch",async()=>{
    const link=new GbdNativeLink();link.connected();link.disconnected(true,null)
    const pending=link.waitConnected(1).then(()=>false,()=>true);link.cancel()
    assert(await pending&&!link.connected(),"cancelled")
  })
  await test("terminal native failure differs from pending connection",async()=>{
    const link=new GbdNativeLink(),pending=link.waitConnected().then(()=>false,()=>true)
    link.failed(Error("native failed"));assert(await pending,"native failure");equal(link.snapshot().phase,"failed","phase");assert(!link.connected(),"terminal")
  })
  await test("terminal disconnect after connected ends owner",async()=>{
    const link=new GbdNativeLink();link.connected();link.disconnected(false,null)
    equal(link.snapshot().phase,"failed","explicit terminal");assert(!link.isConnectedGeneration(1)&&!link.connected(),"not resumable")
  })
  await test("rapid reconnect before old business work finishes selects newest generation",async()=>{
    const link=new GbdNativeLink();link.connected();const first=await link.waitConnected()
    link.disconnected(true,null);link.connected();link.disconnected(true,null);link.connected()
    assert(!link.isConnectedGeneration(first),"old work stale");equal(await link.waitConnected(first),3,"newest connection")
  })
  await test("activity timestamp candidates preserve local and UTC evidence",()=>{
    const now=new Date(2026,11,6,17,47,30).getTime(),offset=-new Date(now).getTimezoneOffset()
    const utc=new Date(now).toISOString().slice(0,16).replace("T"," ")
    const local=formatGbdSyncTime(now)
    equal(inferGbdClock(utc,now-15000,now).basis,Math.abs(offset)<=2?"ambiguous":"utc-candidate","UTC candidate")
    equal(inferGbdClock(local,now-15000,now).basis,Math.abs(offset)<=2?"ambiguous":"local-candidate","local candidate")
    equal(inferGbdClock("2026-01-01 00:00",now-15000,now).basis,"unmatched","old sample")
    assert(validClockEvidence(inferGbdClock(utc,now-15000,now)),"valid evidence")
  })
  await test("hourly wire archive retains sentinel and multi-day sample counts",()=>{
    const series={steps:Array.from({length:144},(_,i)=>i===0?65535:i===1?65534:i),calories:[0,65535,65534]}
    assert(validWireHours(series),"valid full series")
    equal(series.steps[0],65535,"unknown sentinel preserved")
    assert(!validWireHours({steps:[-1]})&&!validWireHours({steps:[65536]})&&!validWireHours({steps:[1.5]}),"invalid raw counts rejected")
  })
  await test("activity refresh follows successful local sync time not ambiguous wire date",()=>{
    const now=new Date(2026,11,7,0,2).getTime(),today=formatGbdSyncTime(now).slice(0,10)
    const latest={at:"2026-12-06 16:01",syncedAt:now-60000}
    assert(!shouldAutoReadActivity(now,2,latest,today,undefined),"fresh local day not reread every minute")
    assert(shouldAutoReadActivity(now+ACTIVITY_REFRESH_MS,2,latest,today,undefined),"five-minute refresh")
    const yesterday={...latest,syncedAt:now-180000}
    assert(shouldAutoReadActivity(now,2,yesterday,today,undefined),"midnight refresh")
  })
  await test("activity failed attempt retry is bounded and generation-specific",()=>{
    const now=1000000,attempt={generation:1,at:now-1000}
    assert(!shouldAutoReadActivity(now,1,null,"1970-01-01",attempt),"same generation rate limited")
    assert(shouldAutoReadActivity(now,2,null,"1970-01-01",attempt),"new native epoch not blocked")
    assert(shouldAutoReadActivity(now+ACTIVITY_RETRY_MS,1,null,"1970-01-01",attempt),"retry due")
  })
  await test("transient GATT recovery has bounded backoff and excludes protocol failures",()=>{
    const error=Error("The connection has timed out unexpectedly.")
    equal([0,1,2,3].map(i=>gbdGattRecoveryDelay("发现 GATT",error,i)),[5000,15000,30000,null],"bounded retries")
    equal(gbdGattRecoveryDelay("协议初始化",error,0),null,"not replay uncertain protocol")
    equal(gbdGattRecoveryDelay("发现 GATT",Error("缺少 WATCH_FEATURES_SERVICE"),0),null,"not retry unsupported GATT")
  })
  await test("native background remains armed for same registered device only",()=>{
    assert(canKeepNativeTask([{id:TASK,enabled:true,peripheralId:ID}],TASK,ID),"same identity")
    assert(canKeepNativeTask([{id:TASK,enabled:true}],TASK,ID),"pending task")
    assert(!canKeepNativeTask([{id:TASK,enabled:true,peripheralId:OTHER}],TASK,ID),"wrong identity")
    assert(!canKeepNativeTask([{id:TASK,enabled:true},{id:"other",enabled:true}],TASK,ID),"competing task")
    assert(!canKeepNativeTask([{id:TASK,enabled:false}],TASK,ID),"disabled")
    assert(!canKeepNativeTask([{id:TASK,enabled:true},{id:"other"}],TASK,ID),"unknown competitor")
  })
  return {passed:passed.length,failed:failed.length,tests:passed,failures:failed}
}
