import { WebView,Text,VStack,HStack,Button,Spacer,ScrollView,useState,useRef,useEffect } from "scripting"
import { AnsiSurface } from "./ansi_surface"
import { TextTerminal } from "./text_terminal"
import { uiVisibility } from "./ui_lifecycle"

export class TerminalInputQueue{
 private current={tail:Promise.resolve(),bytes:0,count:0,revision:0,interrupt:false}
 reset(){this.current={tail:Promise.resolve(),bytes:0,count:0,revision:0,interrupt:false}}
 enqueue(value:string,run:(value:string)=>Promise<boolean>):Promise<boolean>{
  const s=this.current,bytes=Data.fromString(value)?.size??0
  if(bytes<1||bytes>32768)return Promise.resolve(false)
  const interrupt=value==="\x03"
  if(interrupt){
   // Reserve an interrupt even when full. Cancel unsent ordinary input, but never
   // interleave bytes with a write already dispatched to the transport.
   if(s.interrupt)return Promise.resolve(false)
   s.revision++;s.bytes=0;s.count=0;s.interrupt=true
  }else if(s.bytes+bytes>65536||s.count>=128)return Promise.resolve(false)
  const rev=s.revision
  s.bytes+=bytes;s.count++
  const work=s.tail.then(()=>this.current===s&&s.revision===rev?run(value):false).catch(()=>false)
  s.tail=work.then(()=>{if(s.revision===rev){s.bytes-=bytes;s.count--;if(interrupt)s.interrupt=false}})
  return work
 }
}
export function useAnsiDisplay(onInput:(s:string)=>Promise<boolean>,onFailure:(s:string)=>void){
 const [controller,SC]=useState<WebViewController|null>(null),[text,ST]=useState(""),[notice,SN]=useState(""),[size,SZ]=useState("")
 const state=useRef({surface:null as AnsiSurface|null,shadow:new TextTerminal(),generation:0,activation:0,initial:"",active:false,timer:null as any,text:"",raw:"",rawTruncated:false})
 const handlers=useRef({onInput,onFailure});handlers.current={onInput,onFailure}
 function flushShadow(){const s=state.current;clearTimeout(s.timer);s.timer=null;ST(s.text)}
 function discard(){const s=state.current;s.generation++;s.active=false;s.initial="";clearTimeout(s.timer);s.timer=null;s.surface?.dispose();s.surface=null}
 useEffect(()=>{const off=uiVisibility.subscribe(hidden=>state.current.surface?.setSuspended(hidden));return ()=>{off();discard()}},[])
 async function prepare(preferAnsi:boolean){
  discard();const s=state.current,g=s.generation;s.shadow.clear();s.text="";s.raw="";s.rawTruncated=false;ST("");SC(null);SN("");SZ("")
  if(!preferAnsi)return null
  let surface:AnsiSurface|undefined
  try{
  surface=new AnsiSurface(async data=>s.generation===g&&s.active?handlers.current.onInput(data):false,message=>{
   if(s.generation!==g||s.surface!==surface)return
   s.active=false;s.initial="";SC(null);SZ("");SN("ANSI 渲染异常，文本后备仅保留最近输出");recoverShadow();handlers.current.onFailure(message)
  })
  s.surface=surface;surface.setSuspended(uiVisibility.hidden)
   const w=await surface.prepare()
   if(s.generation!==g){surface.dispose();return null}
   SC(w)
   const geometry=await surface.configure()
   if(s.generation!==g){surface.dispose();return null}
   SZ(geometry.cols+"×"+geometry.rows)
   return geometry
  }catch{
   surface?.dispose()
   if(s.generation===g){s.surface=null;SC(null);SZ("");SN("ANSI 渲染器未能初始化，已使用文本模式")}
   return null
  }
 }
 function recoverShadow(){const s=state.current;s.shadow.clear();s.text=s.shadow.append(s.raw);if(s.rawTruncated)s.text="（较早输出已省略）\n"+s.text;flushShadow()}
 function receive(data:string){
  const s=state.current;if(!data)return
  if(!s.surface){s.text=s.shadow.append(data);if(!s.timer)s.timer=setTimeout(flushShadow,50);return}
  const combined=s.raw+data;s.rawTruncated=s.rawTruncated||combined.length>60000;s.raw=combined.slice(-60000);if(s.raw.length&&s.raw.charCodeAt(0)>=0xdc00&&s.raw.charCodeAt(0)<=0xdfff)s.raw=s.raw.slice(1)
  if(!s.surface.available)return
  if(s.active)s.surface.append(data)
  else if(s.initial.length+data.length<=512*1024)s.initial+=data
  else{SN("ANSI 初始化输出超限");s.surface.dispose();SC(null);SZ("");recoverShadow();handlers.current.onFailure("ANSI 初始化输出超限")}
 }
 async function activate(){
  const s=state.current,g=s.generation,a=++s.activation,surface=s.surface
  if(!surface?.available)return
  try{
   await surface.enable(true)
   if(s.generation!==g||s.activation!==a||s.surface!==surface)return
   s.active=true;const b=s.initial;s.initial="";surface.append(b)
  }catch(e){if(s.generation===g&&s.activation===a){SC(null);SZ("");SN("ANSI 输入桥接失败，请切换文本模式重连");recoverShadow();surface.dispose();handlers.current.onFailure(String(e).slice(0,150))}}
 }
 function deactivate(){
  const s=state.current;s.activation++;s.active=false;const pending=s.initial;s.initial=""
  if(pending)s.surface?.append(pending)
  void s.surface?.enable(false).catch(()=>{})
  flushShadow()
 }
 function cancelPrepare(){
  const s=state.current;s.active=false;s.initial="";s.surface?.dispose();s.surface=null;s.generation++;SC(null);SZ("");if(s.raw)recoverShadow();else flushShadow()
 }
 async function copy(){
  const s=state.current,surface=s.surface
  try{const value=surface?.available?await surface.capture():s.text;await Pasteboard.setString(value)}
  catch(e){SN(e instanceof Error?e.message:"复制 ANSI 内容失败，可切换文本模式")}
 }
 async function clear(){
  const s=state.current;s.initial="";s.raw="";s.rawTruncated=false;s.shadow.clear();s.text="";flushShadow()
  try{await s.surface?.clear()}catch{SN("ANSI 清屏失败")}
 }
 async function arrow(key:string){const s=state.current,g=s.generation,a=s.activation;try{const value=s.surface?.available?await s.surface.arrow(key):"\x1b["+key;if(s.generation!==g||s.activation!==a||!await handlers.current.onInput(value))SN("方向键未发送")}catch{SN("方向键未发送")}}
 return {controller,text,notice,size,prepare,receive,activate,deactivate,cancelPrepare,copy,clear,arrow}
}
export function TerminalDisplay({controller,text,placeholder}:{controller:WebViewController|null,text:string,placeholder:string}){
 return controller?<WebView controller={controller} frame={{maxWidth:"infinity",maxHeight:"infinity"}} background="#101114"/>:<ScrollView defaultScrollAnchor="bottom" frame={{maxWidth:"infinity",maxHeight:"infinity"}} background="#101114"><VStack alignment="leading" spacing={6} padding={12} frame={{maxWidth:"infinity",alignment:"leading"}}><Text font={13} fontDesign="monospaced" foregroundStyle="#E5E7EB">{text||placeholder}</Text>{text.length>=60000?<Text font="caption" foregroundStyle="#9CA3AF">仅保留最近 60,000 个字符</Text>:null}</VStack></ScrollView>
}
export function TerminalControls({ready,hasOutput,canPrevious,canNext,lines,write,arrow,paste,copy,clear,history,initialExpanded=false}:{initialExpanded?:boolean,ready:boolean,hasOutput:boolean,canPrevious:boolean,canNext:boolean,lines:number,write:(s:string)=>unknown,arrow:(s:string)=>unknown,paste:()=>unknown,copy:()=>unknown,clear:()=>unknown,history:(d:number)=>void}){
 const [expanded,SE]=useState(initialExpanded)
 return <VStack spacing={5}><HStack spacing={6}><Button title="Ctrl-C" buttonStyle="bordered" disabled={!ready} action={()=>write("\x03")}/><Button title="Tab" buttonStyle="bordered" disabled={!ready} action={()=>write("\t")}/><Button title="Esc" buttonStyle="bordered" disabled={!ready} action={()=>write("\x1b")}/><Spacer/><Button title="粘贴" disabled={!ready} action={paste}/><Button title={expanded?"收起":"更多"} action={()=>SE(v=>!v)}/></HStack>
 {expanded?<VStack spacing={5}><HStack spacing={6}>{["A","B","D","C"].map((k,i)=><Button key={k} title={["↑","↓","←","→"][i]} buttonStyle="bordered" disabled={!ready} action={()=>arrow(k)}/>)}<Spacer/><Button title="Ctrl-D" buttonStyle="bordered" disabled={!ready} action={()=>write("\x04")}/></HStack><HStack spacing={6}><Button title="上一条" disabled={!canPrevious} action={()=>history(1)}/><Button title="下一条" disabled={!canNext} action={()=>history(-1)}/><Spacer/><Button title="复制" disabled={!hasOutput} action={copy}/><Button title="清屏" disabled={!hasOutput} action={clear}/></HStack></VStack>:null}
 {lines>1?<Text font="caption" foregroundStyle="secondaryLabel">{lines+" 行 · 点击发送才执行"}</Text>:null}</VStack>
}
export async function inputQueueSelfTest(){
 const q=new TerminalInputQueue(),order:string[]=[]
 let release:()=>void=()=>{}
 const blocker=new Promise<void>(r=>release=r)
 const a=q.enqueue("A",async v=>{order.push(v);await blocker;return true}),b=q.enqueue("B",async v=>{order.push(v);return true})
 await Promise.resolve();const first=order.join("")==="A";release();const fifo=await a&&await b&&order.join("")==="AB"
 let unblocked:()=>void=()=>{};const wait=new Promise<void>(r=>unblocked=r)
 const c=q.enqueue("C",async v=>{order.push(v);await wait;return true}),d=q.enqueue("D",async v=>{order.push(v);return true})
 await Promise.resolve();q.reset();unblocked();await c;const stale=!await d&&!order.includes("D")
 const limit=!await q.enqueue("x".repeat(32769),async()=>true)
 const bytes=!await q.enqueue("中".repeat(10923),async()=>true)
 let unblock:()=>void=()=>{};const busy=new Promise<void>(r=>unblock=r);let sent:string[]=[]
 const run=async(v:string)=>{sent.push(v);if(v==="first")await busy;return true}
 const running=q.enqueue("first",run),pending=Array.from({length:127},()=>q.enqueue("x",run))
 await Promise.resolve()
 const intr=q.enqueue("\x03",run)
 const duplicate=!await q.enqueue("\x03",run)
 unblock();const started=await running,discarded=(await Promise.all(pending)).every(v=>!v),interrupted=await intr
 const after=await q.enqueue("new",run)
 const checks=[{name:"queue_serial",ok:first&&fifo},{name:"queue_cancel_stale",ok:stale},{name:"queue_limit",ok:limit},{name:"utf8_byte_limit",ok:bytes},{name:"interrupt_reserved",ok:started&&discarded&&interrupted&&sent.join("|")==="first|\x03|new"&&after},{name:"duplicate_interrupt_rejected",ok:duplicate}]
 return {ok:checks.every(x=>x.ok),checks,passed:checks.filter(x=>x.ok).length}
}
