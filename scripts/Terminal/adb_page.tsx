import { Button,List,Section,Text,TextField,Navigation,NavigationStack,useState,useEffect,useRef,VStack,HStack,Spacer,Image,ScrollView,ZStack } from "scripting"
import { AdbSession,validAdbTarget,validAdbInput,removeAdbKey,type AdbTarget } from "./adb"
import { normalizeTerminalInput,terminalInput } from "./text_terminal"
import { useAnsiDisplay,TerminalDisplay,TerminalControls,TerminalCommandBar,TerminalInputQueue } from "./terminal_display"
import { canMinimize,minimizeUI,hideKeyboardSafely } from "./ui_lifecycle"

const STORE="terminal.adb.devices.v1"
function devices():AdbTarget[]{const raw=Storage.get(STORE);if(raw==null)return [];if(!Array.isArray(raw)||raw.some(x=>!validAdbTarget(x))||new Set(raw.map(x=>x.id)).size!==raw.length)throw Error("ADB 设备配置异常");return raw}
function save(rows:AdbTarget[]){if(!Storage.set(STORE,rows)||JSON.stringify(devices())!==JSON.stringify(rows))throw Error("ADB 设备保存失败")}
function nonce(){return Date.now().toString(36)+Math.random().toString(36).slice(2)}
function addr(h:AdbTarget){return (h.host.includes(":")?"["+h.host+"]":h.host)+":"+h.port}
function same(a:AdbTarget,b:AdbTarget){return a.id===b.id&&a.name===b.name&&a.host===b.host&&a.port===b.port}
function Field({label,hint,value,change,numeric=false}:{label:string,hint:string,value:string,change:(s:string)=>void,numeric?:boolean}){return <VStack alignment="leading" spacing={5}><Text font="caption" foregroundStyle="secondaryLabel">{label}</Text><TextField title={hint} value={value} onChanged={change} keyboardType={numeric?"numberPad":"default"} textInputAutocapitalization="never" autocorrectionDisabled={true}/></VStack>}
function EditDevice({initial,onSave,onRemove}:{initial?:AdbTarget,onSave:(h:AdbTarget)=>void,onRemove:()=>void}){
 const dismiss=Navigation.useDismiss(),[name,SN]=useState(initial?.name??""),[host,SH]=useState(initial?.host??""),[port,SP]=useState(String(initial?.port??5555)),[error,SE]=useState(""),[confirm,SC]=useState(false)
 const lock=useRef(false)
 function commit(){if(lock.current)return;lock.current=true;SE("");try{
  const rows=devices(),current=initial?rows.find(x=>x.id===initial.id):undefined
  if(initial&&(!current||!same(current,initial)))throw Error("设备配置已变化，请重新打开")
  const address=host.trim(),n=Number(port)
  const h:AdbTarget={id:current?.id??nonce(),name:name.trim()||address,host:address,port:n}
  if(!validAdbTarget(h)||!/^\d+$/.test(port))throw Error("请输入有效的 IP 地址或主机名及端口")
  if(rows.some(x=>x.id!==initial?.id&&x.host===h.host&&x.port===h.port))throw Error("该设备地址已存在")
  const next=initial?rows.map(x=>x.id===initial.id?h:x):[...rows,h];save(next)
  onSave(h);dismiss()
 }catch(e){SE(e instanceof Error?e.message:"保存未确认")}finally{lock.current=false}}
 function remove(){if(!initial||lock.current)return;if(!confirm){SC(true);return}lock.current=true;SE("");try{const rows=devices(),current=rows.find(x=>x.id===initial.id);if(!current||!same(current,initial))throw Error("设备配置已变化");removeAdbKey(initial.id);save(rows.filter(x=>x.id!==initial.id));onRemove();dismiss()}catch(e){SE(e instanceof Error?e.message:"移除未确认")}finally{lock.current=false}}
 return <NavigationStack><List preferredColorScheme="dark" navigationTitle={initial?"编辑 ADB 设备":"添加 ADB 设备"} navigationBarTitleDisplayMode="inline" toolbar={{cancellationAction:<Button title="取消" action={dismiss}/>,confirmationAction:<Button title={initial?"保存":"保存并连接"} action={commit}/>}}>
 <Section title="连接信息"><Field label="设备名称（可选）" hint="Android TV" value={name} change={SN}/><Field label="设备地址" hint="局域网 IP 地址" value={host} change={SH}/><Field label="ADB TCP 端口" hint="5555" value={port} change={SP} numeric={true}/></Section>
 <Section><Text font="caption" foregroundStyle="secondaryLabel">仅支持已开启网络 ADB 的设备。首次连接需在目标设备上确认 USB 调试授权；RSA 密钥仅保存在本机 Keychain。修改同一设备的地址保留原密钥，移除设备后重新添加则重新配对。</Text><Text font="caption" foregroundStyle="systemOrange">传统 ADB TCP 不加密，也不验证服务器身份；请仅在可信网络中连接自己的设备。不支持 Android 11+ 无线调试配对模式。</Text></Section>
 {error?<Section><Text foregroundStyle="systemOrange">{error}</Text></Section>:null}
 {initial?<Section><Button title={confirm?"确认移除设备":"移除设备"} role="destructive" action={remove}/>{confirm?<><Text font="caption" foregroundStyle="secondaryLabel">删除本机连接及 ADB 私钥，不修改电视的授权列表。</Text><Button title="取消移除" action={()=>SC(false)}/></>:null}</Section>:null}
 </List></NavigationStack>
}
export function AdbTerminal({h,onReturn}:{h:AdbTarget,onReturn:(retained:boolean)=>void}){
 const [state,SS]=useState("未连接"),[active,SA]=useState(false),[cmd,SC]=useState(""),[sending,SB]=useState(false),[error,SE]=useState(""),[hist,SH]=useState<string[]>([]),[idx,SI]=useState(-1)
 const current=useRef<{s:AdbSession|null,epoch:number,busy:boolean,starting:boolean}>({s:null,epoch:0,busy:false,starting:false}),draft=useRef(""),queue=useRef(new TerminalInputQueue()),sendGate=useRef(false),[preferAnsi,SPA]=useState(true)
 const display=useAnsiDisplay(write,message=>{close();SS("ANSI 渲染异常，已断开");SE(message)})
 function close(update=true){const x=current.current;x.epoch++;queue.current.reset();if(update){if(x.starting)display.cancelPrepare();else display.deactivate();}const s=x.s;x.s=null;x.busy=false;x.starting=false;s?.close();if(update){SA(false);SB(false);SS("未连接");SE("")}}
 async function start(){const x=current.current;if(x.s||x.starting)return;const epoch=++x.epoch;x.starting=true;SA(true);SS("连接中");SE("")
  try{await display.prepare(preferAnsi);if(x.epoch!==epoch)return;
   const s=new AdbSession(h,{state:msg=>{if(x.epoch!==epoch)return;if(msg==="已连接"){x.starting=false;void display.activate()}SS(msg)},output:msg=>{if(x.epoch===epoch)display.receive(msg)},closed:reason=>{if(x.epoch!==epoch)return;x.epoch++;display.deactivate();queue.current.reset();x.s=null;x.busy=false;x.starting=false;SA(false);SB(false);SS(reason)}});x.s=s;s.start()
  }catch{if(x.epoch===epoch){close();SS("无法启动 ADB 连接")}}
 }
 useEffect(()=>{start();return()=>close(false)},[])
 async function write(value:string){const x=current.current,epoch=x.epoch;const ok=await queue.current.enqueue(value,v=>x.epoch===epoch?writeRaw(v):Promise.resolve(false));if(!ok&&x.epoch===epoch)SE("输入未确认发送或已被中断，请检查终端后重试");return ok}
 async function writeRaw(value:string){const x=current.current,s=x.s,epoch=x.epoch;if(!s?.ready||x.busy)return false;if(!validAdbInput(value)){SE("命令超过 32 KiB，请缩短后重试");return false}SE("");x.busy=true;SB(true);try{await s.write(value);return x.epoch===epoch&&x.s===s}catch(e){if(x.epoch===epoch&&x.s===s)SE(e instanceof Error?e.message:"发送失败");return false}finally{if(x.epoch===epoch&&x.s===s){x.busy=false;SB(false)}}}
 async function paste(){try{const value=await Pasteboard.getString();if(typeof value!=="string"){SE("剪贴板没有文本");return}SC(normalizeTerminalInput(value));SE("")}catch{SE("无法读取剪贴板")}}
 async function send(){if(sendGate.current)return;sendGate.current=true;try{const value=cmd;let payload:string;try{payload=terminalInput(value)}catch(e){SE(e instanceof Error?e.message:"输入无效");return}if(await write(payload)){if(value.trim())SH(prev=>[value,...prev.filter(x=>x!==value)].slice(0,30));SC(prev=>prev===value?"":prev);SI(-1);draft.current=""}}finally{sendGate.current=false}}
 function history(delta:number){if(!hist.length)return;if(idx<0&&delta>0)draft.current=cmd;const next=Math.max(-1,Math.min(hist.length-1,idx+delta));SI(next);SC(next<0?draft.current:hist[next])}
 const ready=state==="已连接"
 return <NavigationStack><VStack preferredColorScheme="dark" spacing={0} navigationTitle={h.name} navigationBarTitleDisplayMode="inline" toolbar={{topBarLeading:[<Button key="return" title="返回" action={()=>{hideKeyboardSafely();const x=current.current;onReturn(!!(x.s||x.starting))}}/>,...(canMinimize()?[<Button key="minimize" title="后台" action={async()=>{hideKeyboardSafely();if(!await minimizeUI())SE("最小化未执行")}}/>]:[])],confirmationAction:<Button title={ready?"断开":active?"取消":"连接"} action={()=>active?close():start()}/>}}>
 <HStack spacing={8} padding={{horizontal:12,vertical:7}} background="#1C1E24"><Image systemName="circle.fill" font={9} foregroundStyle={ready?"systemGreen":active?"systemOrange":"secondaryLabel"}/><Text font="caption" foregroundStyle="secondaryLabel">{state}</Text><Spacer/><Text font="caption" fontDesign="monospaced" foregroundStyle="secondaryLabel">{"ADB · "+addr(h)}</Text></HStack>
 {error?<HStack padding={{horizontal:12,vertical:6}}><Text font="caption" foregroundStyle="systemOrange">{error}</Text><Spacer/><Button title="关闭" buttonStyle="borderless" action={()=>SE("")}/></HStack>:null}
 <HStack spacing={6} padding={{horizontal:12,vertical:4}} background="#1C1E24"><Text font="caption" foregroundStyle="secondaryLabel">{display.controller?"ANSI · "+display.size:"文本模式"}</Text><Spacer/><Button title={preferAnsi?"改用文本":"改用 ANSI"} disabled={active} action={()=>SPA(v=>!v)}/></HStack>{display.notice?<Text font="caption" foregroundStyle="systemOrange">{display.notice}</Text>:null}
 <TerminalDisplay controller={display.controller} text={display.text} placeholder={active?"等待远端 Shell…":"连接后显示 Android Shell 输出。"}/>
 <VStack spacing={5} padding={{horizontal:10,vertical:8}} background="#1A1C21"><TerminalControls ready={ready} hasOutput={!!display.text||!!display.controller} canPrevious={hist.length>0&&idx<hist.length-1} canNext={idx>=0} lines={normalizeTerminalInput(cmd).split("\n").length} write={write} arrow={display.arrow} copy={display.copy} clear={display.clear} history={history}/><TerminalCommandBar ready={ready} sending={sending} controller={display.controller} cmd={cmd} onChanged={SC} paste={paste} send={send}/></VStack>
 </VStack></NavigationStack>
}

export function AdbDevices({onReturn}:{onReturn:()=>void}){
 const [rows,SR]=useState<AdbTarget[]>([]),[error,SE]=useState(""),lock=useRef(false)
 const [screen,setScreen]=useState(""),[retained,setRetained]=useState<AdbTarget[]>([])
 function returnTerminal(h:AdbTarget,keep:boolean){setScreen("");if(!keep)setRetained(prev=>prev.filter(x=>x.id!==h.id));refresh(false)}
 function refresh(clearError=true){try{SR(devices());if(clearError)SE("")}catch{SE("ADB 设备配置无法读取")}}
 useEffect(()=>{refresh()},[])
 async function open(h:AdbTarget){if(lock.current)return;lock.current=true;SE("");try{const latest=devices().find(x=>x.id===h.id);if(!latest)throw Error("设备不存在");setRetained(prev=>prev.some(x=>x.id===latest.id)?prev:[...prev,latest]);setScreen(latest.id)}catch{SE("ADB 终端未能打开")}finally{lock.current=false;refresh(false)}}
 async function edit(h?:AdbTarget){if(lock.current)return;if(h&&retained.some(x=>x.id===h.id)){SE("请先进入该终端并断开会话，再编辑设备。");return}lock.current=true;SE("");let saved:AdbTarget|undefined;try{await Navigation.present({element:<EditDevice initial={h} onSave={v=>{saved=v}} onRemove={()=>{}}/>})}catch{SE("编辑设备失败")}finally{lock.current=false;refresh(false)}if(saved&&!h)await open(saved)}
 return <ZStack><VStack spacing={0} frame={{maxWidth:"infinity",maxHeight:"infinity"}} opacity={screen===""?1:0} disabled={screen!==""} accessibilityHidden={screen!==""} zIndex={screen===""?1:0}><NavigationStack><List preferredColorScheme="dark" navigationTitle="ADB 设备" navigationBarTitleDisplayMode="inline" onAppear={()=>refresh(false)} toolbar={{cancellationAction:<Button title="返回" action={()=>{hideKeyboardSafely();onReturn()}}/>,confirmationAction:<Button title="添加" systemImage="plus" action={()=>edit()}/>}}>
 {error?<Section><Text foregroundStyle="systemOrange">{error}</Text></Section>:null}
 <Section title={"设备 · "+rows.length}>{rows.length?rows.map(h=><HStack key={h.id} spacing={12}><Button buttonStyle="plain" action={()=>open(h)}><HStack spacing={12}><Image systemName="tv" font={24} foregroundStyle="systemBlue" frame={{width:42,height:42}} background="secondarySystemBackground" clipShape={{type:"rect",cornerRadius:10}}/><VStack alignment="leading" spacing={3}><Text font="headline" foregroundStyle="label">{h.name}</Text><Text font="caption" fontDesign="monospaced" foregroundStyle="secondaryLabel">{addr(h)}</Text></VStack><Spacer/><Image systemName="chevron.right" font="caption" foregroundStyle="secondaryLabel"/></HStack></Button><Button title="编辑" systemImage="gearshape" buttonStyle="borderless" action={()=>edit(h)}/></HStack>):<VStack alignment="center" spacing={8} padding={16}><Image systemName="tv" font={32} foregroundStyle="secondaryLabel"/><Text font="headline">添加 Android 设备</Text><Text font="caption" foregroundStyle="secondaryLabel">通过当前网络直连 ADB，无需 SSH 主机。</Text><Button title="添加设备" buttonStyle="borderedProminent" action={()=>edit()}/></VStack>}</Section>
 <Section><Text font="caption" foregroundStyle="secondaryLabel">返回设备列表保留当前会话；主动断开或关闭脚本才清理连接。后台网络状态仍受 iOS 限制；未将 ADB 设备加入远程 MCP 授权范围。</Text></Section>
 </List></NavigationStack></VStack>
 {retained.map(h=><VStack key={h.id} spacing={0} frame={{maxWidth:"infinity",maxHeight:"infinity"}} opacity={screen===h.id?1:0} disabled={screen!==h.id} accessibilityHidden={screen!==h.id} zIndex={screen===h.id?1:0}><AdbTerminal h={h} onReturn={keep=>returnTerminal(h,keep)}/></VStack>)}
 </ZStack>
}
