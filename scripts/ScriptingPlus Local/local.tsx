import { Button, Circle, HStack, Image, Navigation, NavigationStack, RoundedRectangle, ScrollView, Spacer, Text, TextField, VStack, useState, useEffect, Script, Device, fetch, AppEvents } from "scripting"

const VERSION = "1.0.8"
const KEY = "scriptingplus_local_bearer_v1"
const PORT_KEY = "scriptingplus_local_port_v1"
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"]
const READ = new Set(["scripting_status","scripting_projects","scripting_read","scripting_tree","scripting_search","scripting_validate","scripting_hash"])
const TOOLS = new Set([...READ,"scripting_edit","scripting_run","scripting_project_create_preview","scripting_project_clone_preview","scripting_project_delete_preview","scripting_change_preview","scripting_move_preview","scripting_copy_file_preview","scripting_zip_preview","scripting_unzip_preview","scripting_compressed_replace_preview","scripting_change_apply"])
const PREVIEW = new Set([...TOOLS].filter(t=>t.endsWith("_preview")||t==="scripting_edit"))
const MAX_BODY = 5 * 1024 * 1024
type HostCapabilities = { host_app_version: string; host_app_build: string; host_system_version: string; session_call_available: boolean; native_archive_extract_available: boolean }
type Core = { hostCapabilities: () => HostCapabilities; dispatch: (msg: any, headers?: any) => Promise<any>; clear: () => void; preview: (id: string) => any; prune: () => void; inspect: (bytes:Uint8Array) => any; hash: (bytes:Uint8Array) => string }
type Mode = "read" | "manage"
const pause = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const secret = () => Crypto.generateSymmetricKey(256).toHexString()
function validToken(s: unknown): s is string { return typeof s === "string" && /^[a-fA-F0-9]{64}$/.test(s) }
function storedToken(): string {
  const old = Keychain.get(KEY)
  if (validToken(old)) return old
  const next = secret()
  if (!validToken(next) || !Keychain.set(KEY,next)) throw new Error("无法安全保存访问密钥")
  return next
}
function privateIP(s: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s)
  if (!m) return false
  const a = m.slice(1).map(Number)
  return a.every(n => n >= 0 && n <= 255) && (a[0]===10 || a[0]===192 && a[1]===168 || a[0]===172 && a[1]>=16 && a[1]<=31)
}
function addresses(): string[] {
  try {
    const entries = Device.networkInterfaces()
    return Array.from(new Set((entries.en0 ?? []).map((x:any)=>String(x.address)).filter(privateIP)))
  } catch { return [] }
}
function protectedProject(v: unknown): boolean {
  if (typeof v !== "string") return false
  const s = v.normalize("NFKC").trim().toLowerCase()
  return s === "scriptingplus" || s === "scriptingplus local" || s === "scripting tunnel probe" || s.startsWith("__scriptingplus_") || s.startsWith(".")
}
function isObject(x:any): boolean { return !!x && typeof x === "object" && !Array.isArray(x) }
function rpc(id:any, result:any) { return {jsonrpc:"2.0",id,result} }
function err(id:any, code:number, message:string) { return {jsonrpc:"2.0",id:id??null,error:{code,message}} }
function response(status:number, phrase:string, payload?:any, extra:Record<string,string>={}) {
  const headers:Record<string,string> = {"Cache-Control":"no-store", ...extra}
  if (payload === undefined) return HttpResponse.raw(status,phrase,{headers})
  headers["Content-Type"] = "application/json"
  return HttpResponse.raw(status,phrase,{headers,body:Data.fromRawString(JSON.stringify(payload),"utf-8")})
}
function header(req:any,name:string):string {
  const keys = Object.keys(req.headers??{}).filter(k=>k.toLowerCase()===name.toLowerCase())
  return keys.length === 1 ? String(req.headers[keys[0]]) : ""
}
function authenticated(value:string, token:string):boolean {
  const want="Bearer "+token
  if(value.length!==want.length) return false
  let diff=0
  for(let i=0;i<want.length;i++) diff |= value.charCodeAt(i)^want.charCodeAt(i)
  return diff===0
}
function allowedHost(req:any, port:number, test:boolean):boolean {
  const peer=String(req.address??"").replace(/^::ffff:/i,"").replace(/^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/,"$1")
  if(test ? peer!=="127.0.0.1" : !privateIP(peer)) return false
  const host=header(req,"host").toLowerCase()
  const local=addresses()
  if(test) local.splice(0,local.length,"127.0.0.1")
  if(!local.some(ip=>host===ip+":"+port)) return false
  const origin=header(req,"origin")
  return !origin || origin==="http://"+host
}
function safeArgs(name:string,args:any,core:Core):boolean {
  if (!isObject(args)) return false
  if (protectedProject(args.project) || protectedProject(args.source_project)) return false
  if (typeof args.project==="string" && args.project.startsWith("@")) {
    if(name!=="scripting_run" || args.project!=="@github") return false
    // GitHub compatibility calls must use the original string-only route;
    // do not let a typed/session request bypass local_project protection.
    if ((args.mode!==undefined && args.mode!=="run") || args.query_parameters_json!==undefined ||
        args.session_message_json!==undefined || args.session_timeout_ms!==undefined) return false
    const q=args.query_parameters??{}
    if(!isObject(q)) return false
    const action=q.action??"status"
    if(action!=="status" && action!=="push_preview" && action!=="queue_preview") return false
    if(action!=="status" && (typeof q.local_project!=="string" || protectedProject(q.local_project))) return false
  }
  if(name==="scripting_change_apply") {
    const p=core.preview(args.preview_id)
    if(p && (protectedProject(p.project)||protectedProject(p.sourceProject))) return false
  }
  return true
}
class LocalService {
  server:any=null
  token:string
  mode:Mode
  port:number
  busy=false
  stopped=false
  accepting=true
  count=0
  rejected=0
  last="尚无请求"
  networkStatus="正在检测网络"
  networkDetail=""
  lastVerifiedAt=0
  boundNetwork=""
  retryAt=0
  failures=0
  listenerStarts=0
  backgroundStatus:()=>string=()=>"未申请"
  uiStatus:()=>{state:string;resume_count:number}=()=>({state:"selftest",resume_count:0})
  constructor(private core:Core, token:string, mode:Mode, port:number, private test=false) { this.token=token;this.mode=mode;this.port=port }
  start() {
    if(this.stopped||this.server)throw new Error("监听器尚未释放")
    if(!validToken(this.token)) throw new Error("无有效访问密钥")
    if(!this.test && !addresses().length) throw new Error("未检测到私有 Wi-Fi IPv4 地址，请连接可信局域网")
    const s=new HttpServer()
    if(typeof s.registerAsyncHandler!=="function") throw new Error("当前 Scripting 版本不支持异步 HTTP 服务，请升级")
    s.registerAsyncHandler("/mcp", async (req:any)=>this.server===s?this.handle(req):response(503,"Service Unavailable"))
    const error=s.start({port:this.port,forceIPv4:true})
    if(error) {s.stop();throw new Error(String(error))}
    this.server=s
    this.accepting=true
    if(s.port!=null) this.port=s.port
  }
  drain() { this.accepting=false }
  closeListener() {
    this.drain()
    if(this.busy)throw new Error("仍有工具请求执行中")
    const old=this.server
    if(old){old.stop();this.server=null}
    this.boundNetwork=""
    this.lastVerifiedAt=0
  }
  stop() {
    this.closeListener()
    this.stopped=true
    this.core.clear()
    this.networkStatus="未启动"
  }
  async probe(ip:string):Promise<boolean>{
    const id="health-"+Date.now()+"-"+Math.random().toString(36).slice(2)
    try{
      const r=await fetch("http://"+ip+":"+this.port+"/mcp",{
        method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json","Authorization":"Bearer "+this.token},
        body:JSON.stringify({jsonrpc:"2.0",id,method:"ping"}),timeout:3
      })
      if(r.status!==200)return false
      const j=await r.json()
      return j?.jsonrpc==="2.0"&&j.id===id&&isObject(j.result)
    }catch{return false}
  }
  async handle(req:any):Promise<any> {
    if(!this.accepting || this.stopped) return response(503,"Service Unavailable")
    if(!allowedHost(req,this.port,this.test)) {this.rejected++;return response(403,"Forbidden")}
    if(!authenticated(header(req,"authorization"),this.token)) {this.rejected++;return response(401,"Unauthorized",undefined,{"WWW-Authenticate":"Bearer"})}
    if(req.method!=="POST") return response(405,"Method Not Allowed",undefined,{"Allow":"POST"})
    const ct=header(req,"content-type").split(";")[0].trim().toLowerCase()
    if(ct!=="application/json") return response(415,"Unsupported Media Type")
    const rawLength=header(req,"content-length")
    if(rawLength && !/^\d+$/.test(rawLength)) return response(400,"Bad Request")
    if(Number(rawLength)>MAX_BODY) return response(413,"Payload Too Large")
    const version=header(req,"mcp-protocol-version")
    if(version && !PROTOCOLS.includes(version)) return response(400,"Bad Request",err(null,-32600,"Unsupported MCP protocol version"))
    let msg:any
    try {
      const bytes=req.body.toUint8Array()
      if(!bytes || bytes.byteLength>MAX_BODY) return response(413,"Payload Too Large")
      const raw=req.body.toRawString("utf-8")
      if(typeof raw!=="string") throw new Error("invalid body")
      if(raw.length>MAX_BODY) return response(413,"Payload Too Large")
      msg=JSON.parse(raw)
    } catch {return response(400,"Bad Request",err(null,-32700,"Parse error"))}
    if(!isObject(msg)||msg.jsonrpc!=="2.0"||typeof msg.method!=="string") return response(400,"Bad Request",err(null,-32600,"Invalid request"))
    const hasId=Object.prototype.hasOwnProperty.call(msg,"id")
    const id=msg.id
    if(hasId && !(typeof id==="string" || typeof id==="number" && Number.isFinite(id))) return response(400,"Bad Request",err(null,-32600,"Invalid id"))
    if(!hasId) return msg.method.startsWith("notifications/")?response(202,"Accepted"):response(400,"Bad Request",err(null,-32600,"Request id required"))
    if(msg.method==="initialize") {
      const v=msg.params?.protocolVersion
      if(typeof v!=="string") return response(400,"Bad Request",err(id,-32602,"protocolVersion required"))
      return response(200,"OK",rpc(id,{protocolVersion:PROTOCOLS.includes(v)?v:PROTOCOLS[0],capabilities:{tools:{listChanged:false}},serverInfo:{name:"ScriptingPlus Local",version:VERSION}}))
    }
    if(msg.method==="ping") return response(200,"OK",rpc(id,{}))
    if(msg.method!=="tools/list" && msg.method!=="tools/call") return response(200,"OK",err(id,-32601,"Method not found"))
    const name=msg.params?.name
    if(msg.method==="tools/call") {
      const args=msg.params?.arguments??{}
      if(typeof name!=="string" || !TOOLS.has(name) || !safeArgs(name,args,this.core)) return response(200,"OK",err(id,-32602,"Tool or project not allowed"))
      if(this.mode==="read" && !READ.has(name)) return response(200,"OK",err(id,-32602,"Read-only mode"))
      if(name==="scripting_status") {
        if(Object.keys(args).length) return response(200,"OK",err(id,-32602,"No arguments expected"))
        const result={ok:true,version:VERSION,transport:"streamable-http",mode:this.mode,online:true,...this.core.hostCapabilities(),background_keep_alive_status:this.backgroundStatus(),control_page:this.uiStatus(),network:{status:this.networkStatus,last_verified_at:this.lastVerifiedAt?new Date(this.lastVerifiedAt).toISOString():null,restarts:Math.max(0,this.listenerStarts-1)}}
        return response(200,"OK",rpc(id,{content:[{type:"text",text:JSON.stringify(result)}],structuredContent:result}))
      }
    }
    if(this.busy) return response(429,"Too Many Requests",err(id,-32000,"Another tool is running"),{"Retry-After":"1"})
    this.busy=true
    this.count++
    // Log only method / tool, never arguments, bodies, headers, or results.
    this.last=new Date().toLocaleTimeString()+" · "+(msg.method==="tools/list"?"tools/list":name)
    try {
      const clean={jsonrpc:"2.0",id,method:msg.method,params:msg.method==="tools/call"?{name,arguments:msg.params?.arguments??{}}:{}}
      this.core.prune()
      const d=await this.core.dispatch(clean,undefined)
      const result=d.json
      if(!isObject(result)) return response(500,"Internal Server Error",err(id,-32603,"Invalid core response"))
      if(msg.method==="tools/list" && Array.isArray(result.result?.tools)) {
        result.result.tools=result.result.tools.filter((t:any)=>TOOLS.has(t.name)&&(this.mode==="manage"||READ.has(t.name))).map((t:any)=>{
          const {outputSchema,...rest}=t
          return {...rest,...(t.name==="scripting_status"?{description:"Return local MCP service status, host App/OS versions, native capability availability, background keep-alive and control-page lifecycle status without credentials."}:{}),annotations:{readOnlyHint:READ.has(t.name)||PREVIEW.has(t.name),destructiveHint:t.name==="scripting_change_apply"||t.name==="scripting_run",openWorldHint:t.name==="scripting_run"||t.name==="scripting_change_apply"}}
        })
      }
      if(name==="scripting_projects" && result.result?.structuredContent?.projects) {
        const data=result.result.structuredContent
        data.projects=data.projects.filter((p:any)=>!protectedProject(p.name))
        data.count=data.projects.length
        result.result.content=[{type:"text",text:JSON.stringify(data)}]
      }
      return response(200,"OK",result)
    } catch {return response(500,"Internal Server Error",err(id,-32603,"Tool execution failed"))}
    finally {this.busy=false;if(this.stopped)this.core.clear()}
  }
}

// Pure recovery policy; native APIs and UI do not own the service lifecycle.
function hasPrivateWiFi(ips:string[],path:any,observedAt:number,now=Date.now()):boolean{
  if(!ips.length)return false
  if(!path||now-observedAt>=30000)return true
  return path.status==="satisfied"&&Array.isArray(path.interfaces)&&path.interfaces.includes("wifi")
}
function networkPlan(x:{wifi:boolean;listener:boolean;running:boolean;changed:boolean;busy:boolean;retryDue:boolean;probeDue:boolean}){
  if(!x.wifi)return x.listener?(x.busy?"drain":"close"):"wait"
  if(x.listener&&(!x.running||x.changed))return x.busy?"drain":"close"
  if(!x.listener)return x.retryDue?"start":"backoff"
  return x.probeDue?"probe":"keep"
}

const AUDIT_FIXTURE="ScriptingPlus Local Audit Fixture"
const AUDIT_ZIPS={"valid":"UEsDBBQAAAAAAAAAAADV8PootwAAALcAAAALAAAAc2NyaXB0Lmpzb257Im5hbWUiOiJTY3JpcHRpbmdQbHVzIExvY2FsIEF1ZGl0IEZpeHR1cmUiLCJlbnRyeSI6ImluZGV4LnRzeCIsInZlcnNpb24iOiIwLjAuMSIsImxvY2FsaXplZE5hbWVzIjp7ImVuIjoiU2NyaXB0aW5nUGx1cyBMb2NhbCBBdWRpdCBGaXh0dXJlIiwiemgiOiJTY3JpcHRpbmdQbHVzIExvY2FsIEF1ZGl0IEZpeHR1cmUifX1QSwMEFAAAAAAAAAAAAMLtbEM/AAAAPwAAAAkAAABpbmRleC50c3hpbXBvcnQgeyBTY3JpcHQgfSBmcm9tICJzY3JpcHRpbmciClNjcmlwdC5leGl0KCJ6aXAtYXVkaXQtb2siKQpQSwMEFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAYAAABlbXB0eS9QSwECFAAUAAAAAAAAAAAA1fD6KLcAAAC3AAAACwAAAAAAAAAAAAAAAAAAAAAAc2NyaXB0Lmpzb25QSwECFAAUAAAAAAAAAAAAwu1sQz8AAAA/AAAACQAAAAAAAAAAAAAAAADgAAAAaW5kZXgudHN4UEsBAhQAFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAYAAAAAAAAAAAAAAAAARgEAAGVtcHR5L1BLBQYAAAAAAwADAKQAAABqAQAAAAA=","mismatch":"UEsDBBQAAAAAAAAAAADV8PootwAAALcAAAALAAAAeGNyaXB0Lmpzb257Im5hbWUiOiJTY3JpcHRpbmdQbHVzIExvY2FsIEF1ZGl0IEZpeHR1cmUiLCJlbnRyeSI6ImluZGV4LnRzeCIsInZlcnNpb24iOiIwLjAuMSIsImxvY2FsaXplZE5hbWVzIjp7ImVuIjoiU2NyaXB0aW5nUGx1cyBMb2NhbCBBdWRpdCBGaXh0dXJlIiwiemgiOiJTY3JpcHRpbmdQbHVzIExvY2FsIEF1ZGl0IEZpeHR1cmUifX1QSwMEFAAAAAAAAAAAAMLtbEM/AAAAPwAAAAkAAABpbmRleC50c3hpbXBvcnQgeyBTY3JpcHQgfSBmcm9tICJzY3JpcHRpbmciClNjcmlwdC5leGl0KCJ6aXAtYXVkaXQtb2siKQpQSwMEFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAYAAABlbXB0eS9QSwECFAAUAAAAAAAAAAAA1fD6KLcAAAC3AAAACwAAAAAAAAAAAAAAAAAAAAAAc2NyaXB0Lmpzb25QSwECFAAUAAAAAAAAAAAAwu1sQz8AAAA/AAAACQAAAAAAAAAAAAAAAADgAAAAaW5kZXgudHN4UEsBAhQAFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAYAAAAAAAAAAAAAAAAARgEAAGVtcHR5L1BLBQYAAAAAAwADAKQAAABqAQAAAAA=","traversal":"UEsDBBQAAAAAAAAAAACDFtyMAQAAAAEAAAAJAAAALi4vZXNjYXBleFBLAQIUABQAAAAAAAAAAACDFtyMAQAAAAEAAAAJAAAAAAAAAAAAAAAAAAAAAAAuLi9lc2NhcGVQSwUGAAAAAAEAAQA3AAAAKAAAAAAA","clash":"UEsDBBQAAAAAAAAAAACDFtyMAQAAAAEAAAAEAAAAZmlsZXhQSwMEFAAAAAAAAAAAABUm2/sBAAAAAQAAAAgAAABmaWxlL3N1YnlQSwECFAAUAAAAAAAAAAAAgxbcjAEAAAABAAAABAAAAAAAAAAAAAAAAAAAAAAAZmlsZVBLAQIUABQAAAAAAAAAAAAVJtv7AQAAAAEAAAAIAAAAAAAAAAAAAAAAACMAAABmaWxlL3N1YlBLBQYAAAAAAgACAGgAAABKAAAAAAA=","caseClash":"UEsDBBQAAAAAAAAAAACDFtyMAQAAAAEAAAABAAAAYXhQSwMEFAAAAAAAAAAAABUm2/sBAAAAAQAAAAEAAABBeVBLAQIUABQAAAAAAAAAAACDFtyMAQAAAAEAAAABAAAAAAAAAAAAAAAAAAAAAABhUEsBAhQAFAAAAAAAAAAAABUm2/sBAAAAAQAAAAEAAAAAAAAAAAAAAAAAIAAAAEFQSwUGAAAAAAIAAgBeAAAAQAAAAAAA","noDir":"UEsDBBQAAAAAAAAAAADV8PootwAAALcAAAALAAAAc2NyaXB0Lmpzb257Im5hbWUiOiJTY3JpcHRpbmdQbHVzIExvY2FsIEF1ZGl0IEZpeHR1cmUiLCJlbnRyeSI6ImluZGV4LnRzeCIsInZlcnNpb24iOiIwLjAuMSIsImxvY2FsaXplZE5hbWVzIjp7ImVuIjoiU2NyaXB0aW5nUGx1cyBMb2NhbCBBdWRpdCBGaXh0dXJlIiwiemgiOiJTY3JpcHRpbmdQbHVzIExvY2FsIEF1ZGl0IEZpeHR1cmUifX1QSwMEFAAAAAAAAAAAAMLtbEM/AAAAPwAAAAkAAABpbmRleC50c3hpbXBvcnQgeyBTY3JpcHQgfSBmcm9tICJzY3JpcHRpbmciClNjcmlwdC5leGl0KCJ6aXAtYXVkaXQtb2siKQpQSwECFAAUAAAAAAAAAAAA1fD6KLcAAAC3AAAACwAAAAAAAAAAAAAAAAAAAAAAc2NyaXB0Lmpzb25QSwECFAAUAAAAAAAAAAAAwu1sQz8AAAA/AAAACQAAAAAAAAAAAAAAAADgAAAAaW5kZXgudHN4UEsFBgAAAAACAAIAcAAAAEYBAAAAAA=="}
function zipBytes(encoded:string):Uint8Array{
  const data=Data.fromBase64String(encoded)
  const bytes=data?.toUint8Array()
  if(!bytes)throw new Error("Invalid self-test ZIP")
  return bytes
}
async function selfTest(core:Core) {
  const checks:Record<string,boolean>={}
  const token=secret()
  const s=new LocalService(core,token,"read",0,true)
  let stage="start"
  try {
    s.start()
    for(let i=0;i<30 && s.server?.state!=="running";i++) await pause(100)
    if(s.server?.port) s.port=s.server.port
    const url="http://127.0.0.1:"+s.port+"/mcp"
    const call=async (method:string,msg?:any,auth=true,extra:Record<string,string>={})=>{
      const r=await fetch(url,{method,headers:{"Content-Type":"application/json","Accept":"application/json, text/event-stream",...(auth?{"Authorization":"Bearer "+token}:{}),...extra},...(msg?{body:JSON.stringify(msg)}:{}),timeout:8})
      const t=await r.text()
      return {status:r.status,json:t?JSON.parse(t):null}
    }
    const req=(id:number,method:string,params:any={})=>({jsonrpc:"2.0",id,method,params})
    stage="auth";checks.unauthorized=(await call("POST",req(1,"ping"),false)).status===401
    stage="origin";checks.origin=(await call("POST",req(1,"ping"),true,{"Origin":"https://invalid.example"})).status===403
    stage="initialize";const init=await call("POST",req(1,"initialize",{protocolVersion:"2025-03-26",capabilities:{},clientInfo:{name:"selftest",version:"1"}}))
    checks.initialize=init.status===200&&init.json?.result?.protocolVersion==="2025-03-26"
    stage="notify";checks.notification=(await call("POST",{jsonrpc:"2.0",method:"notifications/initialized"})).status===202
    stage="list";const list=await call("POST",req(2,"tools/list"))
    checks.readonlyList=list.json?.result?.tools?.length===7
    stage="call";const st=await call("POST",req(3,"tools/call",{name:"scripting_status",arguments:{}}))
    checks.status=st.json?.result?.structuredContent?.transport==="streamable-http"
    const host=st.json?.result?.structuredContent
    checks.hostCapabilities=typeof host?.host_app_version==="string"&&typeof host?.host_app_build==="string"&&typeof host?.host_system_version==="string"&&typeof host?.session_call_available==="boolean"&&typeof host?.native_archive_extract_available==="boolean"
    stage="projects";const projects=await call("POST",req(4,"tools/call",{name:"scripting_projects",arguments:{}}))
    checks.projects=projects.json?.result?.structuredContent?.count>0
    checks.controlHidden=checks.projects&&!projects.json?.result?.structuredContent?.projects?.some((p:any)=>protectedProject(p.name))
    stage="denied";checks.writeDenied=!!(await call("POST",req(5,"tools/call",{name:"scripting_project_create_preview",arguments:{project:"LocalTest"}}))).json?.error
    checks.sessionReadDenied=!!(await call("POST",req(5,"tools/call",{name:"scripting_run",arguments:{project:"LocalTest",mode:"session",session_message_json:"null"}}))).json?.error
    checks.controlDenied=!!(await call("POST",req(6,"tools/call",{name:"scripting_read",arguments:{project:"ScriptingPlus",path:"index.tsx"}}))).json?.error
    stage="get";checks.get405=(await call("GET")).status===405
    stage="manage";s.mode="manage";const management=await call("POST",req(7,"tools/list"));checks.managementList=management.json?.result?.tools?.length===19
    const runSchema=management.json?.result?.tools?.find((t:any)=>t.name==="scripting_run")?.inputSchema?.properties
    checks.runSchemaAligned=runSchema?.query_parameters_json?.type==="string"&&runSchema?.mode?.enum?.includes("session")===true&&runSchema?.session_message_json?.type==="string"
    checks.sessionControlDenied=!!(await call("POST",req(8,"tools/call",{name:"scripting_run",arguments:{project:"ScriptingPlus Local",mode:"session",session_message_json:"null"}}))).json?.error
    checks.githubTypedDenied=!!(await call("POST",req(8,"tools/call",{name:"scripting_run",arguments:{project:"@github",query_parameters_json:'{"action":"status"}'}}))).json?.error
    checks.manageControlDenied=!!(await call("POST",req(8,"tools/call",{name:"scripting_project_delete_preview",arguments:{project:"ScriptingPlus",confirm_project:"ScriptingPlus"}}))).json?.error
    checks.cloneControlDenied=!!(await call("POST",req(9,"tools/call",{name:"scripting_project_clone_preview",arguments:{source_project:"ScriptingPlus Local",project:"LocalTest"}}))).json?.error
    checks.wrongToken=(await call("POST",req(10,"ping"),true,{Authorization:"Bearer "+"0".repeat(64)})).status===401
    checks.invalidVersion=(await call("POST",req(11,"ping"),true,{"MCP-Protocol-Version":"1900-01-01"})).status===400
    stage="archive-validation"
    checks.validArchive=core.inspect(zipBytes(AUDIT_ZIPS.valid)).entries.length===3
    for(const key of ["mismatch","traversal","clash","caseClash"] as const){
      try{core.inspect(zipBytes(AUDIT_ZIPS[key]));checks["archiveReject_"+key]=false}catch{checks["archiveReject_"+key]=true}
    }
    // Run filesystem-changing tests only after successful enumeration and only in our new fixture.
    // Never reuse or delete a pre-existing project with this name.
    let fixtureOwned=false
    if(checks.projects){
      const toolsCall=async(name:string,args:any)=>{
        const result=await call("POST",req(99,"tools/call",{name,arguments:args}))
        if(result.status!==200 || result.json?.error || result.json?.result?.isError)throw new Error(String(result.json?.error?.message??result.json?.result?.content?.[0]?.text??"Tool failed"))
        return result.json?.result?.structuredContent
      }
      const apply=async(preview:any)=>{if(!preview?.preview_id)throw new Error("Missing preview id");return toolsCall("scripting_change_apply",{preview_id:preview.preview_id})}
      const deploy=async(encoded:string)=>toolsCall("scripting_compressed_replace_preview",{project:AUDIT_FIXTURE,path:"@project",archive_base64:encoded,archive_sha256:core.hash(zipBytes(encoded))})
      try{
        stage="fixture-absence"
        const before=await toolsCall("scripting_projects",{})
        if(before.projects.some((p:any)=>p.name===AUDIT_FIXTURE))throw new Error("Self-test fixture already exists; no changes made")
        stage="fixture-create"
        const initial=await deploy(AUDIT_ZIPS.valid)
        const created=await apply(initial)
        fixtureOwned=created?.created===true
        checks.deployCreate=fixtureOwned
        if(!fixtureOwned)throw new Error("Fixture creation not verified")
        stage="fixture-validate"
        const validated=await toolsCall("scripting_validate",{project:AUDIT_FIXTURE})
        checks.deployValidate=validated.valid===true&&validated.validation_scope==="structure_only"
        const tree=await toolsCall("scripting_tree",{project:AUDIT_FIXTURE})
        checks.deployEmptyDirectory=tree.entries.some((e:any)=>e.path==="empty"&&e.type==="directory")
        stage="fixture-no-op"
        checks.deployNoop=(await deploy(AUDIT_ZIPS.valid)).preview_id===""
        stage="fixture-replace"
        const change=await deploy(AUDIT_ZIPS.noDir)
        checks.directoryOnlyChange=!!change.preview_id
        checks.deployReplace=(await apply(change)).replaced===true
        const after=await toolsCall("scripting_tree",{project:AUDIT_FIXTURE})
        checks.deployDirectoryRemoval=!after.entries.some((e:any)=>e.path==="empty")
        stage="fixture-read"
        const read=await toolsCall("scripting_read",{project:AUDIT_FIXTURE,path:"index.tsx"})
        checks.deployRead=read.content.includes("zip-audit-ok")
      }catch(e){checks.fixtureWorkflow=false;checks.fixtureCleanup=!fixtureOwned;throw e}
      finally{
        if(fixtureOwned){
          try{const del=await toolsCall("scripting_project_delete_preview",{project:AUDIT_FIXTURE,confirm_project:AUDIT_FIXTURE});checks.fixtureCleanup=(await apply(del)).deleted===true}catch{checks.fixtureCleanup=false}
        }
      }
    }
    stage="unknown";checks.unknownToolDenied=!!(await call("POST",req(12,"tools/call",{name:"scripting_not_registered",arguments:{}}))).json?.error
    checks.deployDiscoverable=management.json?.result?.tools?.some((t:any)=>t.name==="scripting_compressed_replace_preview"&&t.description.includes("@project"))===true
    checks.previewAnnotation=management.json?.result?.tools?.some((t:any)=>t.name==="scripting_edit"&&t.annotations?.readOnlyHint===true&&t.annotations?.destructiveHint===false)===true
    stage="drain";s.drain();checks.drainRejects=(await call("POST",req(13,"ping"))).status===503
    stage="rebind";const oldPort=s.port,oldCount=s.count;s.closeListener();await pause(500);s.start();for(let i=0;i<30&&s.server?.state!=="running";i++)await pause(100)
    checks.rebindSamePort=s.port===oldPort;checks.rebindPreservesCounters=s.count===oldCount;checks.rebindAuthenticatedPing=await s.probe("127.0.0.1")
    return {ok:Object.values(checks).every(Boolean),checks,appVersion:Device.appVersion,lanUrl:addresses()[0]?"http://"+addresses()[0]+":8766/mcp":null,...(!checks.projects?{projectStatus:projects.status,projectError:projects.json?.error?.message??(projects.json?.result?.isError?projects.json.result.content?.[0]?.text:"missing or empty project data")}: {})}
  } catch(e) {return {ok:false,stage,checks,error:String(e).slice(0,300),appVersion:Device.appVersion}}
  finally {s.stop()}
}
// Native adaptive UI. No credentials are rendered in the view.
const adaptive=(light:string,dark:string):any=>({light,dark})
const UI={
  bg:adaptive("#F2F5F7","#101316"),
  card:adaptive("#FFFFFF","#1C2227"),
  inset:adaptive("#F1F5F6","#262E34"),
  text:adaptive("#162329","#F0F5F6"),
  muted:adaptive("#586B73","#A0B0B7"),
  line:adaptive("#E0E8EB","#303B42"),
  teal:adaptive("#007D73","#62D8C5"),
  tealSoft:adaptive("#E1F3EF","#193E3A"),
  green:adaptive("#08764E","#71DCA4"),
  greenSoft:adaptive("#E6F5EC","#18392B"),
  amber:adaptive("#935B13","#F3BC6C"),
  amberSoft:adaptive("#FFF2DD","#40321D"),
  red:adaptive("#B52C3F","#FF9AA5"),
  redSoft:adaptive("#FBE9EC","#41262D"),
  white:"#FFFFFF",
  button:"#087E73",
  stop:"#B33546",
}
function Panel({children}:{children?:any}){
  return <VStack alignment="leading" spacing={13} padding={16} frame={{maxWidth:"infinity",alignment:"leading"}} background={<RoundedRectangle cornerRadius={20} fill={UI.card}/>}>{children}</VStack>
}
function PanelHeader({icon,title,detail}:{icon:string;title:string;detail?:string}){
  return <HStack spacing={10} frame={{maxWidth:"infinity",alignment:"leading"}}>
    <Image systemName={icon} foregroundStyle={UI.teal} frame={{width:20,height:20}}/>
    <Text font={17} bold foregroundStyle={UI.text}>{title}</Text><Spacer/>
    {detail?<Text font={12} foregroundStyle={UI.muted}>{detail}</Text>:null}
  </HStack>
}
function Rule(){return <RoundedRectangle cornerRadius={1} fill={UI.line} frame={{maxWidth:"infinity",height:1}}/>}
function Badge({title,tone="neutral"}:{title:string;tone?:"neutral"|"green"|"amber"|"red"}){
  const colors=tone==="green"?[UI.green,UI.greenSoft]:tone==="amber"?[UI.amber,UI.amberSoft]:tone==="red"?[UI.red,UI.redSoft]:[UI.muted,UI.inset]
  return <HStack spacing={6} padding={{top:6,bottom:6,leading:10,trailing:10}} background={<RoundedRectangle cornerRadius={12} fill={colors[1]}/>}>
    <Circle fill={colors[0]} frame={{width:7,height:7}}/>
    <Text font={12} bold foregroundStyle={colors[0]}>{title}</Text>
  </HStack>
}
function MainAction({title,icon,action,danger=false,disabled=false}:{title:string;icon:string;action:()=>void;danger?:boolean;disabled?:boolean}){
  return <Button buttonStyle="plain" disabled={disabled} action={action}>
    <HStack spacing={9} padding={13} frame={{maxWidth:"infinity",minHeight:49}}
      background={<RoundedRectangle cornerRadius={15} fill={disabled?UI.inset:danger?UI.stop:UI.button}/>}>
      <Image systemName={icon} foregroundStyle={disabled?UI.muted:UI.white} frame={{width:18,height:18}}/>
      <Text font={16} bold foregroundStyle={disabled?UI.muted:UI.white}>{title}</Text>
    </HStack>
  </Button>
}
function Metric({label,value,tone}:{label:string;value:string;tone?:any}){
  return <VStack alignment="leading" spacing={5} padding={12} frame={{maxWidth:"infinity",alignment:"leading"}}
    background={<RoundedRectangle cornerRadius={13} fill={UI.inset}/>}>
    <Text font={23} bold monospacedDigit foregroundStyle={tone??UI.text}>{value}</Text>
    <Text font={12} foregroundStyle={UI.muted}>{label}</Text>
  </VStack>
}
function InfoRow({title,value}:{title:string;value:string}){
  return <HStack spacing={12}><Text font={13} foregroundStyle={UI.muted}>{title}</Text><Spacer/><Text font={13} fontWeight="semibold" foregroundStyle={UI.text}>{value}</Text></HStack>
}
function CopyRow({title,value,action,enabled=true}:{title:string;value:string;action:()=>void;enabled?:boolean}){
  return <HStack spacing={10} padding={12} frame={{maxWidth:"infinity",alignment:"leading"}} background={<RoundedRectangle cornerRadius={13} fill={UI.inset}/>}>
    <VStack alignment="leading" spacing={5} frame={{maxWidth:"infinity",alignment:"leading"}}>
      <Text font={12} foregroundStyle={UI.muted}>{title}</Text>
      <Text font={14} fontWeight="medium" foregroundStyle={UI.text}>{value}</Text>
    </VStack>
    <Button buttonStyle="plain" disabled={!enabled} action={action}>
      <VStack spacing={3} frame={{width:44,height:44}}>
        <Image systemName="doc.on.doc" foregroundStyle={enabled?UI.teal:UI.muted}/>
        <Text font={10} foregroundStyle={enabled?UI.teal:UI.muted}>复制</Text>
      </VStack>
    </Button>
  </HStack>
}
function ModeOption({selected,title,detail,icon,disabled,action}:{selected:boolean;title:string;detail:string;icon:string;disabled:boolean;action:()=>void}){
  return <Button buttonStyle="plain" disabled={disabled} action={action}>
    <HStack spacing={12} padding={12} frame={{maxWidth:"infinity",minHeight:60,alignment:"leading"}} background={<RoundedRectangle cornerRadius={14} fill={selected?UI.tealSoft:UI.inset}/>}>
      <Image systemName={icon} foregroundStyle={selected?UI.teal:UI.muted} frame={{width:24,height:24}}/>
      <VStack alignment="leading" spacing={4} frame={{maxWidth:"infinity",alignment:"leading"}}>
        <Text font={15} bold foregroundStyle={selected?UI.teal:UI.text}>{title}</Text>
        <Text font={12} foregroundStyle={UI.muted}>{detail}</Text>
      </VStack>
      <Image systemName={selected?"checkmark.circle.fill":"circle"} foregroundStyle={selected?UI.teal:UI.muted} frame={{width:22,height:22}}/>
    </HStack>
  </Button>
}
function SettingAction({icon,title,detail,action,danger=false,disabled=false}:{icon:string;title:string;detail?:string;action:()=>void;danger?:boolean;disabled?:boolean}){
  return <Button buttonStyle="plain" disabled={disabled} action={action}>
    <HStack spacing={12} frame={{maxWidth:"infinity",minHeight:46,alignment:"leading"}}>
      <Image systemName={icon} foregroundStyle={disabled?UI.muted:danger?UI.red:UI.teal} frame={{width:23,height:23}}/>
      <VStack alignment="leading" spacing={4} frame={{maxWidth:"infinity",alignment:"leading"}}>
        <Text font={14} fontWeight="medium" foregroundStyle={disabled?UI.muted:danger?UI.red:UI.text}>{title}</Text>
        {detail?<Text font={11} foregroundStyle={UI.muted}>{detail}</Text>:null}
      </VStack>
      <Image systemName="chevron.right" foregroundStyle={UI.muted}/>
    </HStack>
  </Button>
}

export async function localMain(core:Core) {
  if(Script.queryParameters?.selftest==="1") {const result=await selfTest(core);Script.exit({...result,backgroundApi:{environment:Script.env,keepAlive:typeof BackgroundKeeper!=="undefined"&&typeof BackgroundKeeper.keepAlive==="function",getState:typeof BackgroundKeeper!=="undefined"&&typeof (BackgroundKeeper as any).getState==="function",minimize:typeof Script.minimize==="function",enableMinimize:typeof Script.enableMinimize==="function",onResume:typeof Script.onResume==="function",dismiss:typeof Navigation.useDismiss==="function"}});return}
  let service:LocalService|null=null
  let keep=false
  let keepDesired=false
  let keepStatus="未申请"
  let keepFailure=""
  let keepTransition:Promise<void>|null=null
  let closing=false
  let transition=false
  let stopIntent=false
  let lastKeepCheck=0
  let lastKeepRetry=0
  let keepCheckPending=false
  let networkBusy=false
  let networkEpoch=0
  let networkPath:any=null
  let networkObservedAt=0
  let networkKey=""
  let listenerRegistered=false
  let pathQueryPending=0
  let pathQuerySequence=0
  let lastPathQuery=0
  let pathRevision=0
  let lastMonitor=0
  const canResume=typeof Script.onResume==="function"
  let pageState:"opening"|"visible"|"hiding"|"hidden"|"closing"="opening"
  let resumeCount=0
  let reopenRequested=false
  let pageFailure=""
  // Avoid relying on native minimize preserving a pending presentation.
  try{if(typeof Script.enableMinimize==="function")Script.enableMinimize(false)}catch{}
  const refreshKeep=async()=>{
    if(!keepDesired||!service||closing)return
    const current=service
    try{
      const keeper=BackgroundKeeper as any
      if(typeof keeper.getState==="function"){
        const state=await keeper.getState()
        if(!keepDesired||service!==current||closing)return
        keep=state.requested===true
        keepStatus=keep&&state.isActive===true?"已激活":state.status==="interrupted"?"已中断":keep?"未激活":"未获保活"
        keepFailure=typeof state.lastFailure==="string"?state.lastFailure:keep?"":keepFailure
      }else if(keep){
        const actual=await BackgroundKeeper.isActive
        if(keepDesired&&service===current&&!closing)keepStatus=actual?"已申请 · 已激活":"已申请 · 未激活"
      }
    }catch{if(keepDesired&&service===current&&!closing)keepStatus="状态读取失败"}
  }
  const acquire=():Promise<void>=>{
    if(keepTransition)return keepTransition
    if(!keepDesired||!service||closing)return Promise.resolve()
    keepStatus="申请中";keepFailure=""
    keepTransition=(async()=>{
      try{
        if(Script.env!=="index"){keepStatus="当前环境不支持";return}
        const granted=await BackgroundKeeper.keepAlive()
        if(granted===true)keep=true
        keepStatus=granted===true?"已激活":"系统拒绝"
        if(!granted)keepFailure="保活未获批准"
        await refreshKeep()
      }catch(e){keepStatus="申请失败";keepFailure=String(e).slice(0,180)}
    })().finally(()=>{keepTransition=null})
    return keepTransition
  }
  const release=async()=>{
    keepDesired=false
    if(keepTransition)await keepTransition
    if(keep){
      try{await BackgroundKeeper.stopKeepAlive();keep=false}
      catch(e){keepStatus="释放失败";keepFailure=String(e).slice(0,180);return}
    }
    keepStatus="未申请";keepFailure=""
  }
  const scene=async(phase:string)=>{
    if(!service||!keepDesired||closing||transition||stopIntent)return
    if(phase==="active"||phase==="background"){
      if(phase==="active"&&service){service.lastVerifiedAt=0;service.networkStatus="正在验证监听";lastPathQuery=0}
      if(keepTransition)await keepTransition
      await refreshKeep()
      if(keepStatus!=="已激活"&&keepStatus!=="已申请 · 已激活"&&service&&keepDesired&&!closing)await acquire()
    }
  }
  AppEvents.scenePhase.addListener(scene)
  const recordNetwork=(state:any)=>{
    if(closing||!state||typeof state.status!=="string")return
    const key=String(state?.status??"unknown")+":"+([...new Set<string>(Array.isArray(state?.interfaces)?state.interfaces:[])].sort().join(","))
    if(networkKey&&key!==networkKey){
      networkEpoch++
      if(service){service.drain();service.lastVerifiedAt=0;service.retryAt=0;service.failures=0;service.networkStatus="网络切换中"}
    }
    networkKey=key;networkPath=state;networkObservedAt=Date.now()
  }
  const onNetworkChange=(state:any)=>{pathRevision++;recordNetwork(state)}
  try{if(typeof Device.addNetworkChangeListener==="function"){Device.addNetworkChangeListener(onNetworkChange);listenerRegistered=true}}catch{}
  const queryNetwork=()=>{
    if(closing||pathQueryPending>=2||pathQueryPending>0&&Date.now()-lastPathQuery<10000||typeof Device.getNetworkState!=="function")return
    const revision=pathRevision,sequence=++pathQuerySequence
    lastPathQuery=Date.now();pathQueryPending++
    void(async()=>{
      try{const state=await Device.getNetworkState();if(!closing&&revision===pathRevision&&sequence===pathQuerySequence)recordNetwork(state)}
      catch{ /* a stale path is not a permanent gate; private en0 and ping remain required */ }
      finally{pathQueryPending=Math.max(0,pathQueryPending-1)}
    })()
  }
  const currentNetwork=()=>{
    const ips=addresses().sort()
    const wifi=hasPrivateWiFi(ips,networkPath,networkObservedAt)
    return {wifi,ip:ips[0]??"",key:ips.join(",")+"|"+networkEpoch}
  }
  const recover=async(current:LocalService)=>{
    const valid=()=>service===current&&!transition&&!closing&&!current.stopped
    const n=currentNetwork(),now=Date.now()
    const changed=current.boundNetwork!==n.key||!current.accepting
    const running=current.server?.state==="running"
    const starting=current.server?.state==="starting"&&now<current.retryAt
    const action=networkPlan({wifi:n.wifi,listener:!!current.server,running:running||starting,changed,busy:current.busy,retryDue:now>=current.retryAt,probeDue:!current.lastVerifiedAt||now-current.lastVerifiedAt>=10000})
    if(action==="wait"){current.networkStatus="等待 Wi-Fi";current.networkDetail="连接 Wi-Fi 后自动恢复";return}
    if(action==="drain"||action==="close"){
      current.drain();current.lastVerifiedAt=0
      current.networkStatus=n.wifi?"正在恢复监听":"等待 Wi-Fi"
      current.networkDetail=current.busy?"等待正在执行的工具完成":n.wifi?"重新建立 HTTP 监听":"已离开 Wi-Fi"
      if(action==="close"&&now>=current.retryAt){current.closeListener();current.retryAt=now+500}
      return
    }
    if(action==="backoff"){current.networkStatus="等待重试";return}
    if(action==="start"){
      current.networkStatus="正在恢复监听";current.networkDetail="正在建立 HTTP 服务"
      try{
        current.start();current.boundNetwork=n.key;current.lastVerifiedAt=0;current.retryAt=now+3000
        current.listenerStarts++
      }catch(e){
        current.failures++;current.networkStatus="等待重试";current.networkDetail=String(e).slice(0,160)
        current.retryAt=Date.now()+Math.min(15000,1000*Math.pow(2,Math.min(current.failures,4)))
      }
      return
    }
    if(action==="probe"&&running){
      const listener=current.server
      current.networkStatus=current.lastVerifiedAt?"运行中":"正在验证监听"
      const ok=await current.probe(n.ip)
      if(!valid()||current.server!==listener)return
      const after=currentNetwork()
      if(after.key!==n.key||!after.wifi){current.drain();current.boundNetwork="";current.lastVerifiedAt=0;current.networkStatus="网络切换中";return}
      if(ok){current.lastVerifiedAt=Date.now();current.failures=0;current.retryAt=0;current.networkStatus="运行中";current.networkDetail="本机 HTTP 检测通过"}
      else{
        current.drain();current.lastVerifiedAt=0;current.failures++
        current.networkStatus="正在恢复监听";current.networkDetail="HTTP 健康检查失败"
        if(!current.busy){current.closeListener();current.retryAt=Date.now()+Math.min(15000,1000*Math.pow(2,Math.min(current.failures,4)))}
        else{current.boundNetwork="";current.retryAt=0}
      }
    }
  }
  const monitor=async()=>{
    while(!closing){
      const current=service
      if(current&&!transition&&!stopIntent){
        networkBusy=true
        try{
          if(lastMonitor&&Date.now()-lastMonitor>5000){current.lastVerifiedAt=0;current.networkStatus="正在验证监听";lastPathQuery=0}
          if(Date.now()-lastPathQuery>=10000)queryNetwork()
          core.prune()
          if(Date.now()-lastKeepCheck>=5000&&!keepTransition&&!keepCheckPending){
            lastKeepCheck=Date.now();keepCheckPending=true
            void refreshKeep().then(()=>{
              if(service===current&&keepDesired&&!closing&&!transition&&!keepTransition&&keepStatus!=="已激活"&&keepStatus!=="已申请 · 已激活"&&Date.now()-lastKeepRetry>=15000){
                lastKeepRetry=Date.now();void acquire()
              }
            }).finally(()=>{keepCheckPending=false})
          }
          await recover(current)
        }catch(e){
          if(service===current&&!closing&&!transition){current.lastVerifiedAt=0;current.networkStatus="等待重试";current.networkDetail=String(e).slice(0,160);current.retryAt=Date.now()+3000}
        }finally{networkBusy=false}
      }
      lastMonitor=Date.now()
      await pause(1000)
    }
  }
  const monitorTask=monitor()
  const displayStatus=()=>service?(stopIntent?"停止待完成":service.networkStatus==="运行中"&&(!service.lastVerifiedAt||Date.now()-service.lastVerifiedAt>15000)?"正在验证监听":service.networkStatus):"未启动"
  function View(){
    const dismiss=Navigation.useDismiss()
    const [port,setPort]=useState(String(service?.port??Storage.get<number>(PORT_KEY)??8766))
    const [mode,setMode]=useState<Mode>(service?.mode??"read")
    const [token,setToken]=useState("")
    const [status,setStatus]=useState(displayStatus())
    const [networkDetail,setNetworkDetail]=useState(service?.networkDetail??"")
    const [recoveries,setRecoveries]=useState(Math.max(0,(service?.listenerStarts??0)-1))
    const [message,setMessage]=useState(pageFailure)
    const [active,setActive]=useState(!!service)
    const [pending,setPending]=useState(false)
    const [stats,setStats]=useState(service?{count:service.count,rejected:service.rejected,last:service.last}:{count:0,rejected:0,last:"尚无请求"})
    const [background,setBackground]=useState({status:keepStatus,failure:keepFailure})
    const [advanced,setAdvanced]=useState(false)
    const [rotateConfirm,setRotateConfirm]=useState(false)
    const [ips,setIps]=useState(addresses())
    useEffect(()=>{
      try{setToken(storedToken())}catch(e){setMessage(String(e))}
      let cancelled=false
      void(async()=>{while(!cancelled){setIps(addresses());setStats(service?{count:service.count,rejected:service.rejected,last:service.last}:{count:0,rejected:0,last:"尚无请求"});if(service){setStatus(transition&&!service.accepting?"正在停止":displayStatus());setNetworkDetail(service.networkDetail);setRecoveries(Math.max(0,service.listenerStarts-1))}setBackground({status:keepStatus,failure:keepFailure});await pause(1000)}})()
      return ()=>{cancelled=true}
    },[])
    const requireFiles=async()=>{
      await Script.requestAccess(["fileSystem"])
      const r=await core.dispatch({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"scripting_projects",arguments:{}}},undefined)
      if(r.json?.result?.isError || !Array.isArray(r.json?.result?.structuredContent?.projects))throw new Error("文件系统访问未授权；请在 Scripting 脚本权限中允许文件系统访问")
    }
    const start=async()=>{
      if(service||transition||closing)return
      stopIntent=false;transition=true;setPending(true)
      try{
        await requireFiles()
        if(closing)return
        const n=Number(port)
        if(!Number.isInteger(n)||n<1024||n>65535)throw new Error("端口应为 1024–65535")
        const t=storedToken()
        const s=new LocalService(core,t,mode,n)
        s.backgroundStatus=()=>keepStatus
        s.uiStatus=()=>({state:pageState,resume_count:resumeCount})
        Storage.set(PORT_KEY,n);service=s;lastMonitor=Date.now();lastPathQuery=0;setToken(t);setActive(true);setStatus("正在检测网络");setMessage("");keepDesired=true;lastKeepRetry=Date.now();void acquire();setBackground({status:keepStatus,failure:keepFailure})
      }catch(e){setMessage(String(e))}finally{transition=false;setPending(false)}
    }
    const test=async()=>{
      if(service||transition||closing)return
      transition=true;setPending(true);setMessage("正在执行本机 HTTP 自检…")
      try{await requireFiles();if(closing)return;const r=await selfTest(core);const entries=Object.entries(r.checks);setMessage((r.ok?"自检通过":"自检未通过")+" · "+entries.filter(([,v])=>v).length+"/"+entries.length+"\n"+entries.filter(([,v])=>!v).map(([k])=>k).join(", ")+(r.error?"\n"+r.error:""))}catch(e){setMessage(String(e))}finally{transition=false;setPending(false)}
    }
    const stop=async()=>{
      if(!service||transition)return
      stopIntent=true;transition=true;setPending(true)
      const current=service
      current.drain();setStatus("正在停止");setMessage("已拒绝新请求，等待当前工具完成")
      try{
        while(current.busy||networkBusy)await pause(100)
        current.stop();service=null;setActive(false);setStatus("未启动");setMessage("");await release();setBackground({status:keepStatus,failure:keepFailure})
      }catch(e){setStatus("停止失败");setMessage("停止失败，请重试："+String(e))}finally{transition=false;setPending(false)}
    }
    const rotate=()=>{if(service||transition||closing)return;try{const t=secret();if(!validToken(t)||!Keychain.set(KEY,t))throw new Error("密钥保存失败");setToken(t);setRotateConfirm(false);setMessage("密钥已更新，请重新配置客户端")}catch(e){setMessage(String(e))}}
    const portNumber=Number(port)
    const validPort=Number.isInteger(portNumber)&&portNumber>=1024&&portNumber<=65535
    const url=ips[0]&&validPort?"http://"+ips[0]+":"+portNumber+"/mcp":""
    const copy=async(s:string)=>{try{await Script.requestAccess(["clipboard"]);await Pasteboard.setString(s);setMessage("已复制")}catch{setMessage("复制失败，请允许剪贴板权限")}}
    const locked=active||pending
    const live=active&&status==="运行中"
    const stateLabel=pending?(active?(status==="正在停止"?"正在停止":"启动中"):"处理中"):active?status:"未启动"
    const stateTone=live?"green":pending||active?"amber":"neutral"
    const switchMode=(m:Mode)=>{if(!service&&!transition&&!closing){setMode(m);setRotateConfirm(false)}}
    const showAdvanced=()=>{setAdvanced(!advanced);setRotateConfirm(false)}
    const hide=()=>{if(!service||!canResume||transition||pageState!=="visible")return;pageState="hiding";try{dismiss("hide")}catch(e){pageState="visible";reopenRequested=false;setMessage(String(e))}}
    return <NavigationStack>
      <ScrollView scrollIndicator="never" background={UI.bg} foregroundStyle={UI.text}>
        <VStack alignment="leading" spacing={14} padding={16} frame={{maxWidth:"infinity",alignment:"leading"}}>
          <HStack spacing={12}>
            <VStack padding={12} background={<RoundedRectangle cornerRadius={17} fill={UI.tealSoft}/>}>
              <Image systemName="network" foregroundStyle={UI.teal} frame={{width:27,height:27}}/>
            </VStack>
            <VStack alignment="leading" spacing={4}>
              <Text font={21} bold foregroundStyle={UI.text}>ScriptingPlus Local</Text>
              <Text font={12} foregroundStyle={UI.muted}>本地 MCP 服务 · v{VERSION}</Text>
            </VStack><Spacer/>
          </HStack>

          <Panel>
            <HStack spacing={10}>
              <Text font={14} bold foregroundStyle={UI.muted}>服务状态</Text><Spacer/>
              <Badge title={stateLabel} tone={stateTone}/>
            </HStack>
            <Text font={29} bold foregroundStyle={UI.text}>{live?"服务已启动":pending?"正在处理":active?status:"服务未启动"}</Text>
            <Text font={13} foregroundStyle={UI.muted}>{live?(mode==="read"?"当前模式：只读模式":"当前模式：管理模式"):pending?"请等待当前操作完成":active?(networkDetail||"等待网络恢复"):"选择权限后启动 MCP 服务"}</Text>
            <HStack spacing={8}>
              <Metric label="开放工具" value={mode==="read"?"7":"19"} tone={UI.teal}/>
              <Metric label="工具请求" value={String(stats.count)}/>
              <Metric label="访问拒绝" value={String(stats.rejected)} tone={stats.rejected?UI.amber:UI.text}/>
            </HStack>
            <Rule/>
            <PanelHeader icon="lock.shield" title="访问权限" detail={locked?"已锁定":"启动前可选"}/>
            <VStack spacing={8} frame={{maxWidth:"infinity"}}>
              <ModeOption selected={mode==="read"} title="只读模式" detail="7 项 · 查看与分析" icon="eye" disabled={locked} action={()=>switchMode("read")}/>
              <ModeOption selected={mode==="manage"} title="管理模式" detail="19 项 · 开发与执行" icon="wrench.and.screwdriver" disabled={locked} action={()=>switchMode("manage")}/>
            </VStack>
            <Text font={12} foregroundStyle={mode==="manage"?UI.amber:UI.muted}>{mode==="manage"?"允许远程创建、修改、删除项目及运行脚本。仅授权可信客户端。":"仅允许读取、搜索及校验项目，不允许写入或执行。"}</Text>
            {locked?<Text font={11} foregroundStyle={UI.muted}>停止服务后可调整权限。</Text>:null}
            <MainAction title={pending?"正在处理…":active?"停止服务":"启动服务"} icon={pending?"hourglass":active?"stop.fill":"play.fill"} danger={active} disabled={pending} action={()=>{if(active)void stop();else void start()}}/>
            {active?<VStack alignment="leading" spacing={8} frame={{maxWidth:"infinity",alignment:"leading"}}>
              <InfoRow title="后台保活" value={background.status}/>
              <InfoRow title="HTTP 健康检查" value={live?"已通过":status}/>
              <InfoRow title="监听恢复次数" value={String(recoveries)}/>
              {background.failure?<Text font={11} foregroundStyle={UI.amber}>{background.failure}</Text>:null}
              {!pending&&background.status!=="已激活"&&background.status!=="已申请 · 已激活"?<Button title="重试后台保活" action={()=>{void acquire().then(()=>setBackground({status:keepStatus,failure:keepFailure}))}}/>:null}
              {!pending&&canResume?<Button title="收起控制页 · 保持服务运行" systemImage="chevron.down" action={hide}/>:null}
              {canResume?<Text font={11} foregroundStyle={UI.muted}>再次运行本脚本或点击运行中的脚本入口即可返回控制页。</Text>:null}
              <Text font={11} foregroundStyle={UI.muted}>{stats.last}</Text>
            </VStack>:null}
            {message?<VStack alignment="leading" spacing={5} padding={10} frame={{maxWidth:"infinity",alignment:"leading"}} background={<RoundedRectangle cornerRadius={11} fill={UI.inset}/>}>
              <Text font={12} bold foregroundStyle={UI.muted}>操作反馈</Text>
              <Text font={13} foregroundStyle={UI.text}>{message}</Text>
            </VStack>:null}
          </Panel>

          <Panel>
            <PanelHeader icon="link" title="连接配置" detail="HTTP MCP"/>
            <CopyRow title="服务器 URL" value={url||(!validPort?"请输入有效端口":"未检测到局域网 IPv4 地址")} enabled={!!url} action={()=>copy(url)}/>
            <CopyRow title="Authorization" value={token?"Bearer ················":"密钥尚未就绪"} enabled={!!token} action={()=>copy("Bearer "+token)}/>
            <Rule/>
            <InfoRow title="传输类型" value="Streamable HTTP"/>
            <InfoRow title="连接认证" value={token?"独立 Bearer Token":"未配置"}/>
            <InfoRow title="网络" value={ips.length?"局域网 Wi-Fi":"不可用"}/>
          </Panel>

          <Panel>
            <Button buttonStyle="plain" action={showAdvanced}>
              <HStack spacing={10} frame={{maxWidth:"infinity",minHeight:36,alignment:"leading"}}>
                <Image systemName="gearshape" foregroundStyle={UI.teal} frame={{width:20,height:20}}/>
                <Text font={17} bold foregroundStyle={UI.text}>高级设置</Text><Spacer/>
                <Image systemName={advanced?"chevron.up":"chevron.down"} foregroundStyle={UI.muted}/>
              </HStack>
            </Button>
            {advanced?<VStack alignment="leading" spacing={12}>
              <Rule/>
              {locked?<InfoRow title="监听端口" value={port}/>:<VStack alignment="leading" spacing={6}>
                <Text font={12} foregroundStyle={UI.muted}>监听端口</Text>
                <HStack padding={10} background={<RoundedRectangle cornerRadius={11} fill={UI.inset}/>}>
                  <TextField title="端口" value={port} onChanged={setPort}/>
                  {!validPort?<Text font={11} foregroundStyle={UI.red}>1024–65535</Text>:null}
                </HStack>
              </VStack>}
              <Rule/>
              <SettingAction icon="checkmark.shield" title="运行本机自检" detail="HTTP、权限与 ZIP 项目部署" disabled={locked} action={()=>{void test()}}/>
              <Rule/>
              <SettingAction icon="key.horizontal" title="重新生成访问密钥" detail="旧密钥将失效，需更新客户端" danger disabled={locked||!token} action={()=>setRotateConfirm(true)}/>
              {rotateConfirm&&!locked?<VStack alignment="leading" spacing={8} padding={10} background={<RoundedRectangle cornerRadius={11} fill={UI.redSoft}/>}>
                <Text font={12} foregroundStyle={UI.red}>确认更新密钥？现有客户端需要重新配置。</Text>
                <HStack spacing={12}>
                  <Button title="取消" action={()=>setRotateConfirm(false)} buttonStyle="borderless" tint={UI.muted}/>
                  <Spacer/>
                  <Button title="确认更新" role="destructive" action={rotate} buttonStyle="borderless"/>
                </HStack>
              </VStack>:null}
            </VStack>:null}
          </Panel>

          <HStack alignment="top" spacing={9} padding={{leading:4,trailing:4,top:2,bottom:8}}>
            <Image systemName="shield.lefthalf.filled" foregroundStyle={UI.muted} frame={{width:16,height:16}}/>
            <VStack alignment="leading" spacing={5} frame={{maxWidth:"infinity",alignment:"leading"}}>
              <Text font={12} bold foregroundStyle={UI.muted}>仅在可信局域网使用</Text>
              <Text font={11} foregroundStyle={UI.muted}>HTTP 未加密，请勿映射公网。离开 Wi-Fi 暂停监听，恢复后自动重连。iOS 暂停脚本期间无法保证自动恢复；重新打开后会检查。</Text>
            </VStack>
          </HStack>
        </VStack>
      </ScrollView>
    </NavigationStack>
  }
  // A single presenter owns the UI. Resuming a hidden instance requests a fresh
  // page on the same HTTP service; never present a second page while one is active.
  const removeResume=canResume?Script.onResume(()=>{
    if(closing)return
    resumeCount++
    if(pageState==="hidden"||pageState==="hiding")reopenRequested=true
    if(service&&keepDesired&&!transition)void scene("active")
  }):null
  try{
    while(!closing){
      pageState="opening"
      try{
        pageState="visible"
        await Navigation.present({element:<View/>,modalPresentationStyle:"pageSheet"})
        pageFailure=""
      }catch(e){pageFailure="控制页恢复失败："+String(e).slice(0,180)}
      // If dismissal overlaps a start/stop, wait for that operation to settle
      // before deciding whether a live service can remain hidden.
      pageState="hiding"
      while(transition)await pause(100)
      if(!service||!canResume)break
      pageState="hidden"
      while(service&&!closing&&!reopenRequested){
        await pause(250)
      }
      if(!service||closing)break
      reopenRequested=false
    }
  }finally{
    closing=true;pageState="closing";service?.drain()
    removeResume?.();AppEvents.scenePhase.removeListener(scene)
    if(listenerRegistered)try{Device.removeNetworkChangeListener(onNetworkChange)}catch{}
    await monitorTask
    while(transition||service?.busy||networkBusy)await pause(100)
    try{service?.stop()}finally{service=null;await release();Script.exit()}
  }
}
