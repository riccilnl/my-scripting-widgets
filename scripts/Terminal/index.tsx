import { PTY_SOURCE } from "./pty_source"
import { normalizeTerminalInput, terminalInput, textTerminalSelfTest } from "./text_terminal"
import { useAnsiDisplay, TerminalDisplay, TerminalControls, TerminalCommandBar, TerminalInputQueue, inputQueueSelfTest } from "./terminal_display"
import { canMinimize, minimizeUI, installUILifecycle, lifecycleSelfTest, uiVisibility, hideKeyboardSafely } from "./ui_lifecycle"
import { JOB_SOURCE, JOB_SOURCE_SHA256 } from "./job_source"
import { UPLOAD_SOURCE, UPLOAD_SOURCE_SHA256 } from "./upload_source"
import { Button, List, Section, Text, TextField, SecureField, Navigation, NavigationStack, useState, useEffect, useRef, VStack, HStack, Spacer, Image, Picker, ProgressView, ImageRenderer, ScrollView, Script, ZStack } from "scripting"

type Host={id:string,name:string,host:string,port:number,user:string,key:string,auth:"password"|"ed25519",mode:"off"|"diagnostic"|"approve",credentialVersion?:string,grantVersion?:string}
const STORE="terminal.hosts.v1", LOG="terminal.audit.v1"
const keyFor=(id:string)=>"terminal.credential."+id
const credentialKey=(h:Host)=>keyFor(h.id)+(h.credentialVersion?"."+h.credentialVersion:"")
const load=():Host[]=>{const x=Storage.get(STORE);return Array.isArray(x)?x.filter(isStoredHost):[]}
const save=(h:Host[])=>{if(!Storage.set(STORE,h))throw Error("配置写入失败");const actual=load();if(actual.length!==h.length||h.some((v,i)=>!actual[i]||!sameHost(actual[i],v)))throw Error("配置保存校验失败")}
function isStoredHost(h:any):h is Host{return !!h&&typeof h.id==="string"&&/^[A-Za-z0-9_-]+$/.test(h.id)&&typeof h.name==="string"&&typeof h.host==="string"&&typeof h.user==="string"&&typeof h.key==="string"&&Number.isInteger(h.port)&&["off","diagnostic","approve"].includes(h.mode)&&["password","ed25519"].includes(h.auth)&&(h.credentialVersion===undefined||typeof h.credentialVersion==="string"&&/^[A-Za-z0-9_-]+$/.test(h.credentialVersion))&&(h.grantVersion===undefined||typeof h.grantVersion==="string"&&/^[A-Za-z0-9_-]+$/.test(h.grantVersion))&&valid(h)}
function nonce(){return Date.now().toString(36)+Math.random().toString(36).slice(2)}
const diagnostics:Record<string,string>={identity:"uname -a; id",uptime:"uptime",disk:"df -h",memory:"if command -v free >/dev/null 2>&1; then free -m; else vm_stat; fi",network:"if command -v ip >/dev/null 2>&1; then ip -brief addr; else ifconfig; fi"}
const allowed=(k:string)=>Object.prototype.hasOwnProperty.call(diagnostics,k)
function audit(host:string,kind:string,ok:boolean,exitCode?:number|null){try{const old=Storage.get(LOG);const a=Array.isArray(old)?old:[];return Storage.set(LOG,[{time:new Date().toISOString(),host,kind,ok,exitCode:exitCode??null},...a].slice(0,50))}catch{return false}}
function sameConnection(a:Host,b:Host){return a.host===b.host&&a.port===b.port&&a.user===b.user&&a.key===b.key&&a.auth===b.auth}
function sameHost(a:Host,b:Host){return a.id===b.id&&a.name===b.name&&a.mode===b.mode&&a.credentialVersion===b.credentialVersion&&a.grantVersion===b.grantVersion&&sameConnection(a,b)}
function editedMode(initial:Host|undefined,next:Host,secret:string):Host["mode"]{return initial&&sameConnection(initial,next)&&!secret?initial.mode:"off"}
function validKey(key:string){return key===""||/^(?:ssh-(?:ed25519|rsa)|ecdsa-sha2-nistp(?:256|384|521)) [A-Za-z0-9+/=]+$/.test(key)}
function valid(h:Host){return !!h.name.trim()&&/^[A-Za-z0-9.:%_-]+$/.test(h.host)&&Number.isInteger(h.port)&&h.port>0&&h.port<65536&&!!h.user.trim()&&validKey(h.key)}
async function connectHost(h:Host){
 if(!valid(h))throw new Error("主机配置无效")
 const secret=Keychain.get(credentialKey(h));if(!secret)throw new Error("未配置本机凭据")
 const auth=h.auth==="ed25519"?SSHAuthenticationMethod.ed25519(h.user,Data.fromString(secret)!):SSHAuthenticationMethod.passwordBased(h.user,secret)
 if(!auth)throw new Error("私钥格式无效")
 return SSHClient.connect({host:h.host,port:h.port,authenticationMethod:auth,...(h.key?{trustedHostKeys:[h.key]}:{}),reconnect:"never"})
}
async function closeBounded(c:SSHClient){let t:any;try{await Promise.race([c.close(),new Promise<void>(r=>{t=setTimeout(r,1500)})])}catch{}finally{clearTimeout(t)}}
function quote(s:string){return "'"+s.replace(/'/g,"'\\''")+"'"}
async function execute(h:Host,cmd:string,kind:string){
 let client:SSHClient|null=null,expired=false,dispatched=false,timer:any
 const work=async()=>{
  if(!valid(h))throw new Error("主机配置或可信公钥无效")
  if(!cmd.trim()||cmd.length>8192||cmd.includes("\0"))throw new Error("命令无效或过长")
  const c=await connectHost(h)
  if(expired){await closeBounded(c);throw new Error("连接已超时")}
  client=c
  const tag="__TERMINAL_RC_"+Date.now()+"_"+Math.random().toString(36).slice(2)+"__"
  const wrapped="sh -c "+quote(cmd)+"; rc=$?; printf '\\n"+tag+"%s\\n' \"$rc\""
  dispatched=true;const raw=await c.executeCommand(wrapped,{includeStderr:true,maxResponseSize:65536})
  const m=raw.match(new RegExp("\\n"+tag+"(\\d+)\\r?\\n?$"))
  return {ok:!!m&&Number(m[1])===0,host:h.name,exit_code:m?Number(m[1]):null,output:m?raw.slice(0,m.index):raw,complete:!!m,remote_state_unknown:!m}
 }
 try{
  const result=await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(new Error("执行超时；远端进程是否终止未知"))},25000)})])
  return {...result,audit_recorded:audit(h.id,kind,result.ok,result.exit_code)}
 }catch(e){return {ok:false,host:h.name,error:dispatched?"远程执行异常，结果未知，请勿盲目重试":expired?"连接超时，命令未提交":"连接或命令准备失败",exit_code:null,complete:false,remote_state_unknown:dispatched,audit_recorded:audit(h.id,kind,false)}}
 finally{clearTimeout(timer);if(client)await closeBounded(client as SSHClient)}
}
const STREAM_LIMIT=60000
type StreamControl={cancel?:()=>void}
function streamBuffer(tag:string){
 let stdout="",stderr="",outTail:number[]=[],errTail:number[]=[],truncated=false
 const push=(bytes:number[],isErr:boolean)=>{
  const decoded=decodePTY(isErr?errTail:outTail,bytes)
  if(isErr){errTail=decoded.tail;stderr+=decoded.text;if(stderr.length>STREAM_LIMIT){truncated=true;stderr=stderr.slice(-STREAM_LIMIT)}}
  else{outTail=decoded.tail;stdout+=decoded.text;if(stdout.length>STREAM_LIMIT){truncated=true;stdout=stdout.slice(-STREAM_LIMIT)}}
 }
 function snapshot(final=false){
  const m=stdout.match(new RegExp("\\n"+tag+"(\\d+)\\r?\\n?$"))
  let visible=m?stdout.slice(0,m.index):stdout
  if(!final&&!m){const partial=visible.lastIndexOf("\n");if(partial>=0&&tag.startsWith(visible.slice(partial+1)))visible=visible.slice(0,partial)}
  return {output:visible+(stderr?(visible?"\n":"")+"[stderr]\n"+stderr:""),stdout:visible,stderr,truncated,exit_code:final&&m?Number(m[1]):null,complete:final&&!!m}
 }
 return {push,snapshot}
}
async function executeStream(h:Host,cmd:string,timeoutMs:number,control:StreamControl,onProgress:(value:string)=>void=()=>{},connect:typeof connectHost=connectHost,writeAudit=true){
 let c:SSHClient|null=null,stopped=false,dispatched=false,reason="",timer:any,lastUpdate=0
 const tag="__TERMINAL_STREAM_"+nonce()+"__",buf=streamBuffer(tag)
 const finish=(result:any)=>({...result,host:h.name,audit_recorded:writeAudit?audit(h.id,"stream",result.ok,result.exit_code):null})
 try{
  if(!cmd.trim()||cmd.length>8192||cmd.includes("\0"))return finish({ok:false,error:"命令无效或过长",complete:false,exit_code:null,remote_state_unknown:false})
  const work=async()=>{
   const client=await connect(h);if(stopped){await closeBounded(client);return}c=client
   const wrapped="sh -c "+quote(cmd)+"; rc=$?; printf '\\n"+tag+"%s\\n' \"$rc\""
   dispatched=true
   await client.executeCommandStream(wrapped,(data,isErr)=>{
    if(stopped)return false
    buf.push(data.toIntArray(),isErr)
    const now=Date.now();if(now-lastUpdate>=120){lastUpdate=now;try{onProgress(buf.snapshot().output)}catch{}}
    return !stopped
   })
  }
  const interrupt=new Promise<never>((_,reject)=>{
   const stop=(why:string)=>{if(stopped)return;stopped=true;reason=why;reject(Error(why))}
   control.cancel=()=>stop("cancelled");timer=setTimeout(()=>stop("timeout"),timeoutMs)
  })
  await Promise.race([work(),interrupt])
  const result=buf.snapshot(true);return finish({...result,ok:result.complete&&result.exit_code===0,remote_state_unknown:!result.complete})
 }catch{
  stopped=true;const result=buf.snapshot(true)
  return finish({...result,ok:false,complete:false,exit_code:null,cancelled:reason==="cancelled",timed_out:reason==="timeout",remote_state_unknown:dispatched,error:reason==="cancelled"?"已停止接收；远端进程状态未知（若已提交）":reason==="timeout"?"执行超时；远端进程状态未知（若已提交）":"流式执行失败"})
 }finally{stopped=true;clearTimeout(timer);control.cancel=undefined;await boundedClose(c)}
}
const FILE_LIMIT=24576, DIR_LIMIT=200
function validPath(p:unknown):p is string{return typeof p==="string"&&p.startsWith("/")&&p.length<=2048&&!/[\x00-\x1f\x7f]/.test(p)}
function intParam(s:string|undefined,def:number,min:number,max:number){if(s===undefined)return def;if(!/^\d+$/.test(s))return null;const n=Number(s);return Number.isSafeInteger(n)&&n>=min&&n<=max?n:null}
function writablePath(p:string){return validPath(p)&&p!=="/"&&!p.endsWith("/")&&!p.split("/").some(x=>x==="."||x==="..")}
function fileRequest(q:Record<string,string>){
 if(!validPath(q.path))return null
 if(q.op==="sftp_list"){const offset=intParam(q.offset,0,0,Number.MAX_SAFE_INTEGER);return offset===null?null:{op:q.op,path:q.path,offset,length:0,data:null}}
 if(q.op==="sftp_read"){const offset=intParam(q.offset,0,0,Number.MAX_SAFE_INTEGER),length=intParam(q.length,FILE_LIMIT,1,FILE_LIMIT);return offset===null||length===null?null:{op:q.op,path:q.path,offset,length,data:null}}
 if(q.op==="sftp_write"){if(!writablePath(q.path)||!["yes","no"].includes(q.overwrite)||typeof q.base64!=="string"||q.base64.length>32768||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(q.base64))return null;const data=Data.fromBase64String(q.base64);return !data||data.size>FILE_LIMIT?null:{op:q.op,path:q.path,offset:0,length:data.size,data,overwrite:q.overwrite}}
 return null
}
type FileRequest=NonNullable<ReturnType<typeof fileRequest>>
function fileVersion(attrs:any){const m=attrs.modificationTime;if(m==null)return null;const ms=new Date(m).getTime();return Number.isFinite(ms)?String(attrs.size)+":"+String(ms):null}
async function boundedClose(obj:{close:()=>Promise<void>}|null){if(!obj)return;let t:any;try{await Promise.race([obj.close(),new Promise<void>(r=>{t=setTimeout(r,1000)})])}catch{}finally{clearTimeout(t)}}
async function fileOperation(h:Host,req:FileRequest){
 let c:SSHClient|null=null,sftp:SFTPClient|null=null,f:SFTPFile|null=null,t:any,expired=false,mutationStarted=false,stage="",stageRequested=false,committed=false
 const guard=()=>{if(expired)throw Error("timeout")}
 const work=async()=>{
  const connection=await connectHost(h);if(expired){await boundedClose(connection);guard()}c=connection
  const channel=await connection.openSFTP();if(expired){await boundedClose(channel);guard()}sftp=channel
  if(req.op==="sftp_list"){const entries=(await channel.readDirectory(req.path)).filter(x=>x.filename!=="."&&x.filename!=="..").sort((a,b)=>a.filename<b.filename?-1:a.filename>b.filename?1:0);guard();const batch=entries.slice(req.offset,req.offset+DIR_LIMIT);return {ok:true,host:h.name,path:req.path,total:entries.length,offset:req.offset,next_offset:req.offset+batch.length,truncated:req.offset+batch.length<entries.length,entries:batch.map(x=>({name:x.filename,size:x.attributes?.size??null,permissions:x.attributes?.permissions??null}))}}
  if(req.op==="sftp_read"){
   const attrs=await channel.getAttributes(req.path);guard();if(typeof attrs.permissions==="number"&&(attrs.permissions&0xf000)!==0x8000)throw Error("not regular")
   const file=await channel.openFile(req.path,"read");if(expired){await boundedClose(file);guard()}f=file
   const actual=await file.readAttributes();guard();if(typeof actual.size!=="number"||!Number.isSafeInteger(actual.size)||actual.size<0)throw Error("unknown size");if(typeof actual.permissions==="number"&&(actual.permissions&0xf000)!==0x8000)throw Error("not regular")
   const count=Math.max(0,Math.min(req.length,actual.size-req.offset));const bytes=count?await file.read({from:req.offset,length:count}):Data.fromIntArray([]);guard()
   if(bytes.size>count||count>0&&bytes.size===0)throw Error("incomplete read")
   const after=await file.readAttributes();guard();const version=fileVersion(actual),afterVersion=fileVersion(after);if(actual.size!==after.size||version!==afterVersion)throw Error("file changed while reading")
   return {ok:true,host:h.name,path:req.path,offset:req.offset,next_offset:req.offset+bytes.size,bytes:bytes.size,file_size:actual.size,file_version:version,eof:req.offset+bytes.size>=actual.size,base64:bytes.toBase64String()}
  }
  if(!writablePath(req.path)||!req.data)throw Error("invalid upload")
  // GNU/Linux replacement contract: exclusive temporary file in the same directory, no delete/truncate of destination.
  const overwrite="overwrite" in req&&req.overwrite==="no"?"no":"yes"
  const cap=(await connection.executeCommand("if command -v python3 >/dev/null 2>&1; then printf PYTHON; elif mv --version >/dev/null 2>&1 && cp --version >/dev/null 2>&1 && stat --version >/dev/null 2>&1; then printf GNU; else printf CREATE_ONLY; fi",{includeStderr:false,maxResponseSize:128})).trim()
  guard()
  if(cap==="PYTHON"){
   stageRequested=true;mutationStarted=true
   const raw=await connection.executeCommand("python3 -c "+quote(UPLOAD_SOURCE)+" "+[req.path,req.data.toBase64String(),overwrite].map(quote).join(" "),{includeStderr:false,maxResponseSize:4096});guard()
   const result=JSON.parse(raw.trim())
   if(!result||typeof result.ok!=="boolean"||result.ok&&(result.bytes!==req.length||result.remote_size!==req.length||result.verified!=="readback_equal"))throw Error("invalid upload response")
   committed=result.ok||result.published===true
   return {...result,host:h.name,path:req.path,method:"python3",staging_may_remain:!result.ok}
  }
  if(cap!=="GNU"&&cap!=="CREATE_ONLY")throw Error("upload capability unknown")
  const gnu=cap==="GNU"
  const target=quote(req.path),prefix=parentPath(req.path).replace(/\/$/,"")+"/.terminal-upload.",template=prefix+"XXXXXXXXXX"
  stageRequested=true
  const prepared=(await connection.executeCommand("umask 077 && mktemp -- "+quote(template),{includeStderr:false,maxResponseSize:4096})).trim()
  if(prepared.startsWith(prefix)&&/^[A-Za-z0-9]{10}$/.test(prepared.slice(prefix.length)))stage=prepared
  guard();if(!stage)throw Error("safe upload unsupported or staging failed")
  const file=await channel.openFile(stage,"write");if(expired){await boundedClose(file);guard()}f=file
  if(req.data.size)await file.write(req.data,0);guard();await file.close();f=null;guard()
  const vf=await channel.openFile(stage,"read");if(expired){await boundedClose(vf);guard()}f=vf
  const attrs=await vf.readAttributes();guard();const readback=req.length?await vf.read({from:0,length:req.length}):Data.fromIntArray([]);guard()
  if(attrs.size!==req.length||readback.size!==req.length||readback.toBase64String()!==req.data.toBase64String())throw Error("staging verification failed")
  await vf.close();f=null;guard()
  const tmp=quote(stage)
  // Refuse symlinks, nonregular files and hard-linked destinations; do not replace files if metadata cannot be copied.
  const commit="t="+target+"; s="+tmp+"; "+(gnu&&overwrite==="yes"?"if [ -L \"$t\" ]; then exit 1; fi; if [ -e \"$t\" ]; then [ -f \"$t\" ] && [ \"$(stat -c %h -- \"$t\")\" = 1 ] || exit 1; before=$(stat -c '%d:%i:%s:%y:%z' -- \"$t\") || exit 1; mode=$(stat -c '%a' -- \"$t\") || exit 1; case \"$mode\" in [0-7]|[0-7][0-7]|[0-7][0-7][0-7]) ;; *) exit 1;; esac; meta=$(stat -c '%a:%u:%g' -- \"$t\") || exit 1; cp --attributes-only --preserve=mode,ownership,xattr -- \"$t\" \"$s\" || exit 1; [ \"$(stat -c '%a:%u:%g' -- \"$s\")\" = \"$meta\" ] || exit 1; [ ! -L \"$t\" ] && [ \"$(stat -c '%d:%i:%s:%y:%z' -- \"$t\")\" = \"$before\" ] || exit 1; mv -fT -- \"$s\" \"$t\"; else ln -T -- \"$s\" \"$t\" && rm -- \"$s\"; fi":"ln -T -- \"$s\" \"$t\" && rm -- \"$s\"")+" && printf '__TERMINAL_COMMIT_OK__\\n'"
  mutationStarted=true
  const response=await connection.executeCommand("sh -c "+quote(commit),{includeStderr:true,maxResponseSize:4096});guard()
  if(!response.trim().endsWith("__TERMINAL_COMMIT_OK__"))throw Error("commit not confirmed")
  committed=true
  const finalAttrs=await channel.getAttributes(req.path);guard();const finalFile=await channel.openFile(req.path,"read");if(expired){await boundedClose(finalFile);guard()}f=finalFile
  const finalData=req.length?await finalFile.read({from:0,length:req.length}):Data.fromIntArray([]);guard()
  const match=finalAttrs.size===req.length&&finalData.size===req.length&&finalData.toBase64String()===req.data.toBase64String()
  return {ok:match,host:h.name,path:req.path,bytes:req.length,remote_size:finalAttrs.size??null,verified:match?"readback_equal":"readback_mismatch",atomic_replace:true,method:gnu?"gnu":"create_only",replacement_supported:gnu,remote_state_unknown:!match}

 }
 try{const result=await Promise.race([work(),new Promise<never>((_,reject)=>{t=setTimeout(()=>{expired=true;reject(Error("timeout"))},25000)})]);return {...result,audit_recorded:audit(h.id,req.op,result.ok)}}
 catch(e){return {ok:false,host:h.name,error:expired?"SFTP 超时":req.op==="sftp_write"?"安全上传未确认完成":String(e).includes("file changed")?"文件在读取期间发生变化":"SFTP 操作失败",remote_state_unknown:mutationStarted,staging_path:stage||null,staging_may_remain:stageRequested&&!committed,audit_recorded:audit(h.id,req.op,false)}}
 finally{clearTimeout(t);await boundedClose(f);if(stage&&!committed&&!expired&&sftp){try{let cleanupTimer:any;try{await Promise.race([(sftp as SFTPClient).remove(stage),new Promise<void>(r=>{cleanupTimer=setTimeout(r,1000)})])}finally{clearTimeout(cleanupTimer)}}catch{}}await boundedClose(sftp);await boundedClose(c)}
}
async function transportProbe(h:Host){
 const normal=await execute(h,"printf 'terminal-probe\\n'; exit 7","probe:exit")
 const sftp=await fileOperation(h,{op:"sftp_read",path:"/etc/hostname",offset:0,length:256,data:null})
 return {ok:normal.exit_code===7&&normal.complete===true&&normal.output?.includes("terminal-probe")&&sftp.ok,exit_code:normal.exit_code,complete:normal.complete,sftp_ok:sftp.ok,sftp_bytes:"bytes" in sftp?sftp.bytes:null}
}
async function approveAction(h:Host,description:string,run:()=>Promise<any>){
 let phase:"ready"|"running"|"done"="ready"
 let result:any={ok:false,error:"授权页面已关闭，未执行操作"}
 const begin=()=>{phase="running"}
 const finish=(value:any)=>{result=value;phase="done"}
 try{await Navigation.present({element:<Approve host={h} cmd={description} run={run} onStart={begin} onResult={finish}/>,modalPresentationStyle:"fullScreen"})}
 catch{return (phase as string)==="done"?result:(phase as string)==="running"?{ok:false,error:"授权界面中断，远端执行结果未知",remote_state_unknown:true}:{ok:false,error:"授权窗口未能正常显示，未取得授权"}}
 return (phase as string)==="running"?{ok:false,error:"授权界面在执行期间关闭，远端结果未知",remote_state_unknown:true}:result
}

const BUILD="0.6.8", REQUEST_PROTOCOL=3, LEGACY_REQUEST_PREFIX="terminal.request.v1.", V2_REQUEST_PREFIX="terminal.request.v2.", REQUEST_PREFIX="terminal.request.v3.", REQUEST_TTL=15*60*1000, RESULT_TTL=24*60*60*1000, REQUEST_LIMIT=20
type RequestKind="exec"|"exec_stream"|"sftp_list"|"sftp_read"|"sftp_write"|"job_start"|"acceptance"|"pty_start"|"pty_input"|"pty_start_v2"|"pty_input_v2"
type RequestState="pending"|"running"|"done"|"denied"|"expired"|"invalid"
type TerminalRequest={id:string,host:Host,kind:RequestKind,params:Record<string,string>,state:RequestState,created:number,expires:number,updated:number,approvedAt?:number,result?:any,jobCleaned?:boolean,cleanupEvidence?:{creation_fenced:boolean,process_state_unknown:boolean},progress?:AcceptanceProgress,protocol?:2|3,executorVersion?:string,approvedScope?:"full"|"cancel"}
const requestKinds:RequestKind[]=["exec","exec_stream","sftp_list","sftp_read","sftp_write","job_start","acceptance","pty_start","pty_input","pty_start_v2","pty_input_v2"]
function isPtyStart(kind:unknown){return kind==="pty_start"||kind==="pty_start_v2"}
function isPtyInput(kind:unknown){return kind==="pty_input"||kind==="pty_input_v2"}
function validRequestId(id:unknown):id is string{return typeof id==="string"&&/^[a-z0-9]{12,80}$/.test(id)}
function validRequest(x:any):x is TerminalRequest{return !!x&&validRequestId(x.id)&&isStoredHost(x.host)&&x.host.mode==="approve"&&requestKinds.includes(x.kind)&&["pending","running","done","denied","expired","invalid"].includes(x.state)&&Number.isFinite(x.created)&&Number.isFinite(x.expires)&&Number.isFinite(x.updated)&&x.params&&typeof x.params==="object"}
const REQUEST_NAMESPACES=[{prefix:REQUEST_PREFIX,protocol:3},{prefix:V2_REQUEST_PREFIX,protocol:2},{prefix:LEGACY_REQUEST_PREFIX,protocol:undefined}] as const
function requestKey(r:TerminalRequest){const ns=REQUEST_NAMESPACES.find(n=>n.protocol===r.protocol);if(!ns)throw Error("未知审批协议");return ns.prefix+r.id}
function getRequest(id:unknown):TerminalRequest|null{
 if(!validRequestId(id))return null
 const found=REQUEST_NAMESPACES.map(n=>({n,value:Storage.get(n.prefix+id)})).filter(x=>x.value!=null)
 if(found.length!==1)return null
 const {n,value}=found[0]
 return validRequest(value)&&value.id===id&&value.protocol===n.protocol?value:null
}
function removeRequest(r:TerminalRequest){Storage.remove(requestKey(r));return getRequest(r.id)===null}
function putRequest(x:TerminalRequest){
 const key=requestKey(x)
 if(REQUEST_NAMESPACES.some(n=>n.prefix+x.id!==key&&Storage.get(n.prefix+x.id)!=null))throw Error("审批协议冲突")
 if(!Storage.set(key,x))throw Error("审批记录保存失败")
 const check=getRequest(x.id)
 if(!check||check.protocol!==x.protocol||check.state!==x.state||check.updated!==x.updated||check.approvedAt!==x.approvedAt||check.executorVersion!==x.executorVersion||check.approvedScope!==x.approvedScope||!!check.jobCleaned!==!!x.jobCleaned||JSON.stringify(check.cleanupEvidence??null)!==JSON.stringify(x.cleanupEvidence??null)||JSON.stringify(check.progress?.jobs??[])!==JSON.stringify(x.progress?.jobs??[])||check.progress?.phase!==x.progress?.phase||check.progress?.directory!==x.progress?.directory||check.progress?.directory_unknown!==x.progress?.directory_unknown||check.progress?.updated!==x.progress?.updated||JSON.stringify(check.progress?.checks??[])!==JSON.stringify(x.progress?.checks??[]))throw Error("审批记录校验失败")
}
function samePendingRequest(a:TerminalRequest,b:TerminalRequest){return a.id===b.id&&a.protocol===b.protocol&&a.kind===b.kind&&a.state==="pending"&&b.state==="pending"&&a.created===b.created&&a.expires===b.expires&&a.updated===b.updated&&sameHost(a.host,b.host)&&Object.keys(a.params).length===Object.keys(b.params).length&&Object.keys(a.params).every(k=>Object.prototype.hasOwnProperty.call(b.params,k)&&a.params[k]===b.params[k])}
function currentGrant(r:TerminalRequest){const h=load().find(x=>x.id===r.host.id);return h?.mode==="approve"&&sameHost(h,r.host)?h:null}
const PTY_KEYS=["Enter","C-c","C-d","C-z","C-l","Tab","Escape","Up","Down","Left","Right","Home","End","BSpace","DC"]
function ptyParams(q:Record<string,string>){
 if(!validRequestId(q.session_id)||!["text","line","key"].includes(q.mode)||typeof q.text!=="string")return null
 if(q.mode==="key"){if(!PTY_KEYS.includes(q.text))return null}
 else if(!q.text||/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(q.text)||!Data.fromString(q.text)||Data.fromString(q.text)!.size>4096)return null
 return {session_id:q.session_id,mode:q.mode,text:q.text}
}
function requestParams(kind:RequestKind,q:Record<string,string>):Record<string,string>|null{
 if(isPtyStart(kind)){
  const scope=q.scope??"session"
  if(scope==="idle_test")return kind==="pty_start_v2"?{scope}:null
  if(scope==="test")return {scope}
  if(scope!=="session")return null
  const idle=intParam(q.idle_seconds,0,0,86400)
  return idle!==null&&(idle===0||idle>=300)&&(kind==="pty_start_v2"||idle===0)?{scope,idle_seconds:String(idle)}:null
 }
 if(isPtyInput(kind))return ptyParams(q)
 if(kind==="acceptance")return q.scope===undefined||q.scope==="full"?{scope:"full"}:q.scope==="cancel"?{scope:"cancel"}:null
 if(kind==="exec"||kind==="exec_stream"||kind==="job_start"){
  if(typeof q.command!=="string"||!q.command.trim()||q.command.length>8192||q.command.includes("\0"))return null
  if(kind==="exec")return {command:q.command}
  const timeout=intParam(q.timeout,kind==="job_start"?300:25,5,kind==="job_start"?3600:120)
  return timeout===null?null:{command:q.command,timeout:String(timeout)}
 }
 const args={...q,op:kind};const f=fileRequest(args);if(!f)return null
 return kind==="sftp_list"?{path:f.path,offset:String(f.offset)}:kind==="sftp_read"?{path:f.path,offset:String(f.offset),length:String(f.length)}:{path:f.path,base64:q.base64,overwrite:q.overwrite}
}
function expireRequest(r:TerminalRequest){if(r.state==="pending"&&Date.now()>=r.expires){const next={...r,state:"expired" as const,params:{},updated:Date.now()};putRequest(next);return next}return r}
function allRequests(prune=false){
 const result:TerminalRequest[]=[]
 for(const k of Storage.keys()){
  const prefix=REQUEST_NAMESPACES.find(n=>k.startsWith(n.prefix))?.prefix;if(!prefix)continue
  let r=getRequest(k.slice(prefix.length));if(!r||requestKey(r)!==k)continue
  if(prune){try{r=expireRequest(r)}catch{}}
  if(prune&&recordCanClear(r)&&Date.now()-r.updated>RESULT_TTL){try{if(forgetRequest(r))continue}catch{}}
  result.push(r)
 }
 return result.sort((a,b)=>b.created-a.created)
}
function requestDescription(r:TerminalRequest){
 const q=r.params
 if(isPtyStart(r.kind)&&q.scope==="idle_test")return "固定闲置回收与防重放验收：创建本次专属测试终端，发送固定 printf 输入并以同一请求 ID 重试验证防重复执行，随后停止访问，确认 5 秒无访问后专属 tmux 端点由回收进程主动关闭。仅操作本测试会话，不修改现有文件。"
 if(isPtyStart(r.kind)&&q.scope==="test")return "固定 PTY 联合验收：创建本次专属 tmux Shell；输入 cd /tmp 与专用测试变量，断开 SSH 后读取变量及工作目录，测试文字与回车分离、Ctrl-C 停止短时 sleep，最终关闭并确认专属会话端点不可用。仅执行固定测试，不修改现有服务器文件，不接管其他会话。"
 if(isPtyStart(r.kind))return "创建独立 tmux Shell 会话。断开 SSH 后继续保持；批准后允许读取该会话屏幕快照及关闭该会话。每次输入均需另行批准。不接管其他 tmux 会话。"+(Number(q.idle_seconds)>0?"\n无读写访问 "+q.idle_seconds+" 秒后自动关闭（即使仍有命令运行）；读取或输入会续期。":"\n不自动关闭，须显式关闭或退出 Shell。")+"\n关闭会话不保证终止主动脱离终端的进程。"
 if(isPtyInput(r.kind))return "会话："+q.session_id+"\n输入方式："+(q.mode==="key"?"控制键":q.mode==="line"?"文字并回车":"仅文字")+"\n"+JSON.stringify(q.text)+"\n仅发送所示输入，不自动重试。"
 if(r.kind==="acceptance"&&q.scope==="cancel")return "补充验收：仅创建一个独立短时测试任务，提交停止请求，核对退出及进程组停止状态，清理该测试任务日志；不重复 SSH 或文件上传测试，不操作其他任务。"
 if(r.kind==="acceptance")return "固定联合验收：测试 SSH 与非零退出码、流式输出、临时目录内文件创建/拒绝覆盖/替换/读回/列表、两项短时后台任务及取消、最后清理本次临时文件和任务日志。不执行调用方提供的其他命令。故障可能留下本次专属临时资源，结果将报告路径或任务 ID。"
 if(r.kind==="exec")return q.command??"Shell 命令"
 if(r.kind==="exec_stream")return "流式命令（最长 "+q.timeout+" 秒）：\n"+q.command
 if(r.kind==="job_start")return "远端后台任务（最长 "+q.timeout+" 秒）：\n"+q.command+"\n\n批准后允许调用方按本任务 ID 读取输出、请求停止及任务结束后清理日志。不会授权其他命令。"
 if(r.kind==="sftp_list")return "列出目录："+JSON.stringify(q.path)+"，偏移 "+q.offset
 if(r.kind==="sftp_read")return "读取文件："+JSON.stringify(q.path)+"，偏移 "+q.offset+"，最多 "+q.length+" 字节"
 return (q.overwrite==="no"?"仅创建文件：":"创建或替换文件：")+JSON.stringify(q.path)+"，"+(fileRequest({...q,op:"sftp_write"})?.length??0)+" 字节（暂存验证；能力不足时拒绝替换）"
}
function enqueue(h:Host,kind:RequestKind,q:Record<string,string>){
 if(h.mode!=="approve"||!requestKinds.includes(kind))return {ok:false,error:"未启用逐次授权或请求类型无效"}
 const params=requestParams(kind,q);if(!params)return {ok:false,error:"请求参数无效"}
 if(isPtyInput(kind)&&!ptyRecord(params.session_id,h.id,true))return {ok:false,error:"会话不存在、未获授权或尚未确认开启"}
 if(allRequests(true).length>=REQUEST_LIMIT)return {ok:false,error:"审批记录已达上限，请在手机清理已结束记录"}
 let id=nonce()+nonce();if(!validRequestId(id)||getRequest(id))return {ok:false,error:"无法创建唯一请求"}
 const now=Date.now(),r:TerminalRequest={id,host:h,kind,params,state:"pending",created:now,expires:now+REQUEST_TTL,updated:now,protocol:3}
 putRequest(r)
 return {ok:true,request_id:id,state:"pending",expires_at:new Date(r.expires).toISOString(),requires_phone_approval:true,protocol:REQUEST_PROTOCOL,required_version:BUILD}
}
async function remoteJob(h:Host,operation:"start"|"poll"|"cancel"|"cleanup",jobId:string,args:string[]=[]){
 if(!validRequestId(jobId))return {ok:false,error:"任务 ID 无效"}
 let c:SSHClient|null=null,timer:any,expired=false,dispatched=false
 const work=async()=>{
  const source=JOB_SOURCE;if(typeof source!=="string"||!source.includes("def worker(")||source.length>20000)throw Error("runner unavailable")
  const client=await connectHost(h);if(expired){await closeBounded(client);throw Error("timeout")}c=client
  const command=(operation==="start"?"TERMINAL_JOB_SOURCE="+quote(source)+" ":"")+"python3 -c "+quote(source)+" "+[operation,jobId,...args].map(quote).join(" ")
  dispatched=true
  const raw=await client.executeCommand(command,{includeStderr:false,maxResponseSize:32768})
  const result=JSON.parse(raw.trim())
  if(!result||typeof result.ok!=="boolean"||result.ok&&result.job_id!==jobId)throw Error("invalid response")
  return {...result,job_id:jobId}
 }
 try{const result=await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Error("timeout"))},20000)})]);return {...result,audit_recorded:audit(h.id,"job:"+operation,result.ok)}}
 catch{return {ok:false,job_id:jobId,error:expired?"任务控制连接超时":"任务控制失败；需要远端 Python 3 和 POSIX 环境",dispatched,remote_state_unknown:dispatched&&operation!=="poll",audit_recorded:audit(h.id,"job:"+operation,false)}}
 finally{clearTimeout(timer);await boundedClose(c)}
}
function ptyRecord(id:unknown,hostId:string,requireOpen=false,local=false){
 const r=getRequest(id);if(!r||!isPtyStart(r.kind)||r.host.id!==hostId||!r.approvedAt||r.jobCleaned||!(local?localJobHost(r):currentGrant(r)))return null
 if(r.state!=="done"&&requestStatus(r).state!=="unknown")return null
 if(requireOpen&&(r.state!=="done"||r.result?.ok!==true||r.result?.state!=="open"))return null
 return r
}
function snapshotTag(value:unknown):string|null{return typeof value==="string"&&/^[a-f0-9]{64}$/.test(value)?value:null}
function ptyFailureReason(e:unknown,phase:string,expired:boolean){
 if(expired)return "timeout"
 const m=String(e).toLowerCase()
 if(phase==="connect"){
  if(m.includes("未配置本机凭据"))return "credential_unavailable"
  if(m.includes("私钥格式无效"))return "invalid_private_key"
  if(/host key|fingerprint|trustedhost/.test(m))return "host_key_verification"
  if(/authentication|permission denied|auth fail/.test(m))return "authentication"
  if(/timed?\s*out|timeout/.test(m))return "connect_timeout"
  if(/refused/.test(m))return "connection_refused"
  if(/unreachable|no route|network is down|not connected|network connection/.test(m))return "network_unreachable"
  return "ssh_connect_failed"
 }
 return phase==="response"?"invalid_response":"ssh_execute_failed"
}
async function remotePty(h:Host,op:"start"|"read"|"inspect"|"input"|"close",sid:string,args:string[]=[]){
 if(!validRequestId(sid))return {ok:false,error:"会话 ID 无效"}
 let c:SSHClient|null=null,timer:any,expired=false,dispatched=false,phase="connect"
 const work=async()=>{
  const client=await connectHost(h);if(expired){await closeBounded(client);throw Error("timeout")}c=client;phase="execute"
  const command=(op==="start"?"TERMINAL_PTY_SOURCE="+quote(PTY_SOURCE)+" ":"")+"python3 -c "+quote(PTY_SOURCE)+" "+[op,sid,...args].map(quote).join(" ")
  dispatched=true
  const raw=await client.executeCommand(command,{includeStderr:false,maxResponseSize:32768});phase="response"
  const result=JSON.parse(raw.trim())
  if(!result||typeof result.ok!=="boolean"||result.session_id!==sid)throw Error("invalid response")
  if(op==="read"&&result.ok&&result.state==="open"&&(!result.snapshot||!snapshotTag(result.etag)||typeof result.unchanged!=="boolean"||!Number.isSafeInteger(result.snapshot_bytes)||result.snapshot_bytes<0||result.snapshot_bytes>16384||(result.unchanged?result.etag!==args[0]||result.base64!==undefined:typeof result.base64!=="string"||Data.fromBase64String(result.base64)?.size!==result.snapshot_bytes)))throw Error("invalid snapshot")
  return result
 }
 try{const result=await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Error("timeout"))},22000)})]);return {...result,audit_recorded:audit(h.id,"pty:"+op,result.ok)}}
 catch(e){const reason=ptyFailureReason(e,phase,expired);return {ok:false,session_id:sid,error:expired?"会话控制超时":phase==="connect"?"SSH 连接失败，未提交远端命令":phase==="response"?"远端返回格式无效":"SSH 执行异常，远端结果未确认",phase,reason,dispatched,remote_state_unknown:dispatched&&op!=="inspect",audit_recorded:audit(h.id,"pty:"+op,false)}}
 finally{clearTimeout(timer);await boundedClose(c)}
}
async function ptyAction(r:TerminalRequest,op:"read"|"inspect"|"close",local=false,etag?:string){
 if(etag!==undefined&&(op!=="read"||!snapshotTag(etag)))return {ok:false,error:"快照标识无效"}
 const record=ptyRecord(r.id,r.host.id,false,local)
 const h=record&&(local?localJobHost(record):currentGrant(record))
 if(!record||!h)return {ok:false,error:"会话不存在或授权失效"}
 const result=await remotePty(h,op,record.id,etag?[etag]:[])
 if(result.ok&&result.state==="closed"&&result.endpoint_absent===true&&result.creation_fenced===true){try{const actual=getRequest(record.id);if(!actual||actual.approvedAt!==record.approvedAt)throw Error("request changed");putRequest(cleanedRecord(actual,false))}catch{return {...result,local_record_update_failed:true}}}
 return result
}
async function ptyAcceptance(h:Host,id:string,transport:(h:Host,op:"start"|"read"|"input"|"close",sid:string,args?:string[])=>Promise<any>=remotePty,delay:(ms:number)=>Promise<void>=ms=>new Promise(r=>setTimeout(r,ms))){
 const checks:{name:string,ok:boolean}[]=[]
 let error="",closed=false
 const check=(name:string,ok:boolean)=>{checks.push({name,ok:!!ok});if(!ok)throw Error(name)}
 const call=(op:"start"|"read"|"input"|"close",args:string[]=[])=>transport(h,op,id,args)
 const send=(mode:string,text:string)=>call("input",[nonce()+nonce(),mode,Data.fromString(text)!.toBase64String()])
 async function awaitScreen(predicate:(s:string)=>boolean,attempts=12){
  for(let i=0;i<attempts;i++){const res=await call("read");if(!res.ok||res.state!=="open"||!res.snapshot)throw Error("快照读取失败");const data=Data.fromBase64String(res.base64);if(!data)throw Error("快照解码失败");const text=data.toDecodedString("utf8")??"";if(predicate(text))return true;if(i+1<attempts)await delay(250)}
  return false
 }
 try{
  const started=await call("start")
  check("独立 PTY 创建",started.ok&&started.state==="open")
  check("输入文字与回车", (await send("text","cd /tmp; TERMINAL_PTY_TEST=ok_"+id+"; export TERMINAL_PTY_TEST")).input_delivered===true&&(await send("key","Enter")).input_delivered===true)
  check("跨连接执行后续命令",(await send("line","printf '\\nPERSIST_%s\\n' \"$TERMINAL_PTY_TEST\"; pwd")).input_delivered===true)
  const marker="PERSIST_ok_"+id
  check("Shell 工作目录与环境变量保持",await awaitScreen(t=>t.split(/\r?\n/).some((l,i,a)=>l.trim()===marker&&a[i+1]?.trim()==="/tmp")))
  const interruptStarted=Date.now();check("交互式命令启动",(await send("line","sleep 20")).input_delivered===true)
  await delay(500)
  check("发送 Ctrl-C",(await send("key","C-c")).input_delivered===true)
  check("停止后 Shell 继续可用",(await send("line","printf '\\nAFTER_%s\\n' \"$TERMINAL_PTY_TEST\"")).input_delivered===true&&await awaitScreen(t=>t.split(/\r?\n/).some(l=>l.trim()==="AFTER_ok_"+id))&&Date.now()-interruptStarted<15000)
 }catch(e){error=String(e).slice(0,200)}
 finally{
  try{const r=await call("close");closed=r.ok===true&&r.state==="closed"&&r.endpoint_absent===true;checks.push({name:"关闭专属会话",ok:closed});if(closed){const r=await call("read");const gone=r.ok===true&&r.state==="closed";checks.push({name:"关闭后端点不可用",ok:gone});if(!gone)closed=false}}catch{closed=false;checks.push({name:"清理确认",ok:false})}
 }
 return {ok:!error&&closed&&checks.every(c=>c.ok),state:closed?"closed":"unknown",session_id:id,session_closed:closed,remote_state_unknown:!closed,checks,passed:checks.filter(c=>c.ok).length,total:checks.length,...(error?{error}:{}),output:checks.map(c=>(c.ok?"PASS ":"FAIL ")+c.name).join("\n")+(closed?"":"\n未确认关闭的会话："+id)}
}

async function ptyIdleAcceptance(h:Host,id:string,transport:(h:Host,op:"start"|"read"|"inspect"|"input"|"close",sid:string,args?:string[])=>Promise<any>=remotePty,delay:(ms:number)=>Promise<void>=ms=>new Promise(r=>setTimeout(r,ms))){
 const checks:{name:string,ok:boolean}[]=[];let error="",closed=false
 const check=(name:string,ok:boolean)=>{checks.push({name,ok:!!ok});if(!ok)throw Error(name)}
 const call=(op:"start"|"read"|"inspect"|"input"|"close",args:string[]=[])=>transport(h,op,id,args)
 try{
  const started=await call("start",["5"])
  check("启用 5 秒闲置回收",started.ok===true&&started.state==="open"&&started.idle_seconds===5)
  const rid=nonce()+nonce(),marker="IDLE_OK_"+id
  const args=[rid,"line",Data.fromString("printf '\\n%s\\n' '"+marker+"'")!.toBase64String()]
  const sent=await call("input",args)
  check("独立输入请求已送达",sent.ok===true&&sent.input_delivered===true)
  const repeat=await call("input",args)
  check("相同请求 ID 拒绝重放",repeat.ok===false&&repeat.duplicate===true)
  let once=false
  for(let i=0;i<5;i++){
   const screen=await call("read");if(!screen.ok||screen.state!=="open"||!screen.snapshot)throw Error("读取失败")
   const data=Data.fromBase64String(screen.base64)?.toDecodedString("utf8")??""
   const n=data.split(/\r?\n/).filter(x=>x.trim()===marker).length
   if(n>1)throw Error("检测到重复执行")
   if(n===1){once=true;break}
   await delay(150)
  }
  check("测试命令实际只出现一次",once)
  await delay(7500)
  const state=await call("inspect")
  closed=state.ok===true&&state.state==="closed"&&state.endpoint_absent===true
  check("无访问后主动回收端点及目录",closed)
 }catch(e){error=String(e).slice(0,200)}
 finally{
  if(!closed)try{const r=await call("close");closed=r.ok===true&&r.state==="closed"&&r.endpoint_absent===true}catch{}
 }
 return {ok:!error&&closed&&checks.every(c=>c.ok),state:closed?"closed":"unknown",session_id:id,session_closed:closed,remote_state_unknown:!closed,checks,passed:checks.filter(c=>c.ok).length,total:checks.length,...(error?{error}:{}),output:checks.map(c=>(c.ok?"PASS ":"FAIL ")+c.name).join("\n")+(closed?"":"\n未确认关闭的会话："+id)}
}

type AcceptanceProgress={phase:string,checks:{name:string,ok:boolean}[],directory:string|null,directory_unknown:boolean,jobs:string[],updated:number}
type AcceptanceOps={
 exec:(cmd:string)=>Promise<any>, stream:(cmd:string)=>Promise<any>,
 file:(req:FileRequest)=>Promise<any>,
 job:(op:"start"|"poll"|"cancel"|"cleanup",id:string,args?:string[])=>Promise<any>,
 delay:(ms:number)=>Promise<void>
}
async function acceptance(h:Host,provided?:AcceptanceOps,onCheckpoint?:(p:AcceptanceProgress)=>void,scope:"full"|"cancel"="full"){
 const ops=provided??{
  exec:(cmd:string)=>execute(h,cmd,"acceptance"),
  stream:(cmd:string)=>executeStream(h,cmd,25000,{}),
  file:(req:FileRequest)=>fileOperation(h,req),
  job:(op:"start"|"poll"|"cancel"|"cleanup",id:string,args?:string[])=>remoteJob(h,op,id,args),
  delay:(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))
 }
 const checks:{name:string,ok:boolean}[]=[],jobs=new Set<string>(),residualJobs:string[]=[]
 let dir="",dirUnknown=false,cleanupOK=true,failure=""
 function checkpoint(phase:string,required=true){try{onCheckpoint?.({phase,checks:checks.map(x=>({...x})),directory:dir||null,directory_unknown:dirUnknown,jobs:Array.from(jobs),updated:Date.now()})}catch(e){if(required)throw e}}
 const check=(name:string,ok:boolean)=>{checks.push({name,ok:!!ok});checkpoint(name);if(!ok)throw Error(name)}
 const finished=(v:any)=>["exited","cancelled","timed_out","failed"].includes(v?.state)
 const enc=(v:string)=>Data.fromString(v)!.toBase64String()
 async function file(op:string,params:Record<string,string>){const req=fileRequest({op,...params});if(!req)throw Error("fixture file parameters");return ops.file(req)}
 async function poll(id:string,until:(r:any,output:string)=>boolean,maxAttempts=22){
  let offset=0,output="",result:any
  for(let i=0;i<maxAttempts;i++){
   result=await ops.job("poll",id,[String(offset)]);checkpoint("后台任务轮询",false)
   if(!result?.ok||!Number.isSafeInteger(result.next_offset)||result.next_offset<offset)throw Error("任务轮询失败")
   const bytes=Data.fromBase64String(result.base64??"");if(!bytes||result.next_offset-offset!==bytes.size)throw Error("任务输出偏移不一致")
   output+=bytes.toDecodedString("utf8");offset=result.next_offset
   if(until(result,output))return {result,output}
   if(i+1<maxAttempts)await ops.delay(300)
  }
  throw Error("任务未在验收窗口内完成")
 }
 async function startJob(command:string,seconds:number){
  const id=nonce()+nonce();jobs.add(id);checkpoint("后台任务启动前")
  const result=await ops.job("start",id,[String(seconds),enc(command)])
  if(!result?.ok)throw Error("任务启动未确认："+id)
  return id
 }
 async function cleanJob(id:string){
  const r=await ops.job("cleanup",id,[])
  if(r?.ok){jobs.delete(id);checkpoint("任务日志已清理",false);return true}return false
 }
 try{
  checkpoint("验收开始")
  if(scope==="full"){
  const cmd=await ops.exec("printf 'terminal-exec-ok\\n'; exit 7")
  check("SSH 命令及退出码",cmd.complete===true&&cmd.exit_code===7&&cmd.output?.includes("terminal-exec-ok"))
  const stream=await ops.stream("printf 'terminal-stream-ok\\n'; printf 'terminal-stderr-ok\\n' >&2; exit 7")
  check("流式 stdout/stderr 与退出码",stream.complete===true&&stream.exit_code===7&&stream.stdout?.includes("terminal-stream-ok")&&stream.stderr?.includes("terminal-stderr-ok"))
  dirUnknown=true;checkpoint("创建临时目录前")
  const setup=await ops.exec("umask 077; mktemp -d /tmp/terminal-acceptance.XXXXXXXXXX")
  const path=typeof setup.output==="string"?setup.output.trim():""
  if(/^\/tmp\/terminal-acceptance\.[A-Za-z0-9]{10}$/.test(path))dir=path
  dirUnknown=!dir&&(!!setup.remote_state_unknown||setup.ok===true)
  check("独立临时目录",setup.ok===true&&!!dir)
  const target=dir+"/probe.txt",first=enc("terminal-v1\n"),second=enc("terminal-v2\n")
  const created=await file("sftp_write",{path:target,base64:first,overwrite:"no"})
  check("安全创建",created.ok===true&&created.verified==="readback_equal")
  const denied=await file("sftp_write",{path:target,base64:second,overwrite:"no"})
  const unchanged=await file("sftp_read",{path:target,offset:"0",length:"64"})
  check("禁止覆盖时保留原内容",!denied.ok&&unchanged.ok&&unchanged.base64===first)
  const replaced=await file("sftp_write",{path:target,base64:second,overwrite:"yes"})
  check("安全替换",replaced.ok===true&&replaced.verified==="readback_equal")
  const read=await file("sftp_read",{path:target,offset:"0",length:"64"})
  check("SFTP 读回",read.ok===true&&read.base64===second&&read.eof===true)
  const listing=await file("sftp_list",{path:dir,offset:"0"})
  check("SFTP 目录",listing.ok===true&&listing.entries?.some((x:any)=>x.name==="probe.txt"))
  const normal=await startJob("printf 'terminal-job-first\\n'; sleep 1; printf 'terminal-job-last\\n'; exit 7",10)
  const completion=await poll(normal,(r)=>finished(r)&&r.eof)
  check("后台任务及增量输出",completion.result.state==="exited"&&completion.result.exit_code===7&&completion.output.includes("terminal-job-first")&&completion.output.includes("terminal-job-last"))
  check("已完成任务清理",await cleanJob(normal))
  }
  const cancelling=await startJob("printf 'terminal-cancel-ready\\n'; sleep 25",30)
  await poll(cancelling,(r,output)=>r.state==="running"&&output.includes("terminal-cancel-ready"))
  checkpoint("提交停止请求前");const cancel=await ops.job("cancel",cancelling,[])
  check("提交取消请求",cancel.ok===true&&cancel.cancel_requested===true)
  const stopped=await poll(cancelling,(r)=>finished(r)&&r.eof)
  check("取消结果确认",stopped.result.state==="cancelled"&&stopped.result.group_stop_escalated===true&&!stopped.result.process_state_unknown)
  check("取消任务清理",await cleanJob(cancelling))
 }catch(e){failure=String(e).slice(0,160);checkpoint("验收中止："+failure,false)}
 finally{
  checkpoint("清理本次资源",false)
  for(const id of jobs){
   try{
    const state=await ops.job("poll",id,["0"])
    if(state?.ok&&!finished(state)){await ops.job("cancel",id,[]);await poll(id,r=>finished(r),12)}
    if(!await cleanJob(id))throw Error("cleanup failed")
   }catch{cleanupOK=false;residualJobs.push(id)}
  }
  if(dir){
   try{
    // Only the exact generated directory and its single known fixture are eligible.
    const cleanup=await ops.exec("rm -f -- "+quote(dir+"/probe.txt")+" && rmdir -- "+quote(dir))
    if(!cleanup.ok)throw Error("fixture cleanup failed")
    dir="";checkpoint("临时目录已清理",false)
   }catch{cleanupOK=false}
  }
 }
 if(dirUnknown)cleanupOK=false
 checks.push({name:"本次资源清理",ok:cleanupOK});checkpoint("验收结束",false)
 return {ok:!failure&&checks.every(x=>x.ok),checks,passed:checks.filter(x=>x.ok).length,total:checks.length,...(failure?{error:failure}:{}),output:checks.map(x=>(x.ok?"PASS ":"FAIL ")+x.name).join("\n")+(dir?"\n残留目录："+dir:"")+(dirUnknown?"\n临时目录路径未知":"")+(residualJobs.length?"\n残留任务："+residualJobs.join(", "):""),residual_directory:dir||null,temporary_directory_unknown:dirUnknown,residual_jobs:residualJobs,remote_state_unknown:!cleanupOK}
}

async function acceptanceTest(){
 const h:Host={id:"fixture",name:"fixture",host:"localhost",port:22,user:"u",key:"",auth:"password",mode:"off"}
 const dir="/tmp/terminal-acceptance.A1b2C3d4E5",target=dir+"/probe.txt"
 const encode=(s:string)=>Data.fromString(s)!.toBase64String()
 function fixture(failure:"none"|"write"|"cleanup"|"cancel_cleanup"){
  let value:string|null=null,dirExists=false,cleanupCalls=0,unknown=false
  const jobs=new Map<string,{kind:"normal"|"cancel",step:number,stopped:boolean}>()
  const ops:AcceptanceOps={
   exec:async(cmd)=>{if(cmd==="printf 'terminal-exec-ok\\n'; exit 7")return {ok:false,complete:true,exit_code:7,output:"terminal-exec-ok\n"}
    if(cmd==="umask 077; mktemp -d /tmp/terminal-acceptance.XXXXXXXXXX"){dirExists=true;return {ok:true,output:dir+"\n"}}
    if(cmd==="rm -f -- "+quote(target)+" && rmdir -- "+quote(dir)){cleanupCalls++;if(failure==="cleanup")return {ok:false};dirExists=false;value=null;return {ok:true}}
    unknown=true;return {ok:false}},
   stream:async(cmd)=>{if(cmd!=="printf 'terminal-stream-ok\\n'; printf 'terminal-stderr-ok\\n' >&2; exit 7"){unknown=true;return {ok:false}}return {ok:false,complete:true,exit_code:7,stdout:"terminal-stream-ok\n",stderr:"terminal-stderr-ok\n"}},
   file:async(req)=>{if(!dirExists||req.path!==(req.op==="sftp_list"?dir:target)){unknown=true;return {ok:false}}
    if(req.op==="sftp_list")return {ok:true,entries:value===null?[]:[{name:"probe.txt"}]}
    if(req.op==="sftp_read")return {ok:value!==null,base64:value,eof:true}
    if(failure==="write")return {ok:false}
    if(value!==null&&"overwrite" in req&&req.overwrite==="no")return {ok:false}
    value=req.data?.toBase64String()??null;return {ok:true,verified:"readback_equal"}},
   job:async(op,id,args=[])=>{
    if(op==="start"){if(jobs.has(id)){unknown=true;return {ok:false}}const cmd=Data.fromBase64String(args[1])?.toDecodedString("utf8")
     const kind=cmd==="printf 'terminal-job-first\\n'; sleep 1; printf 'terminal-job-last\\n'; exit 7"?"normal":cmd==="printf 'terminal-cancel-ready\\n'; sleep 25"?"cancel":null
     if(!kind){unknown=true;return {ok:false}}jobs.set(id,{kind,step:0,stopped:false});return {ok:true}}
    const j=jobs.get(id);if(!j){unknown=true;return {ok:false}}
    if(op==="cancel"){j.stopped=true;return {ok:true,cancel_requested:true}}
    if(op==="cleanup"){if(failure==="cancel_cleanup"&&j.kind==="cancel")return {ok:false};if(j.kind==="normal"&&j.step<2||j.kind==="cancel"&&!j.stopped){unknown=true;return {ok:false}}jobs.delete(id);return {ok:true}}
    const offset=Number(args[0]);let data="",state="running",exit_code:null|number=null
    if(j.kind==="normal"){const a="terminal-job-first\n",b="terminal-job-last\n";if(offset===0){data=a;j.step=Math.max(j.step,1)}else if(offset===a.length){data=b;j.step=2;state="exited";exit_code=7}else if(offset===a.length+b.length){state="exited";exit_code=7}else unknown=true}
    else {const a="terminal-cancel-ready\n";if(offset===0)data=a;else if(offset!==a.length)unknown=true;if(j.stopped){state="cancelled";exit_code=-15}}
    return {ok:!unknown,state,base64:encode(data),next_offset:offset+data.length,eof:state!=="running",exit_code,group_stop_escalated:j.stopped}
   },
   delay:async()=>{}
  }
  return {ops,inspect:()=>({dirExists,cleanupCalls,remaining:jobs.size,unknown})}
 }
 const checks:any[]=[]
 for(const f of ["none","write","cleanup","cancel_cleanup"] as const){const x=fixture(f);const r=await acceptance(h,x.ops);const a=x.inspect();checks.push({name:f,ok:!a.unknown&&(f==="none"?r.ok&&r.passed===14&&!a.dirExists&&a.remaining===0:f==="write"?!r.ok&&!a.dirExists&&a.cleanupCalls===1&&a.remaining===0:f==="cleanup"?!r.ok&&r.residual_directory===dir&&r.remote_state_unknown&&a.remaining===0:!r.ok&&r.residual_jobs.length===1&&r.remote_state_unknown&&!a.dirExists),passed:r.passed,total:r.total})}
 const x=fixture("none");const checkpoints:AcceptanceProgress[]=[];const r=await acceptance(h,x.ops,v=>checkpoints.push(v),"cancel");const z=x.inspect();checks.push({name:"cancel_only",ok:r.ok&&r.passed===4&&z.cleanupCalls===0&&!z.dirExists&&z.remaining===0&&!z.unknown&&checkpoints.some(c=>c.phase==="后台任务启动前"&&c.jobs.length===1)&&checkpoints[checkpoints.length-1]?.jobs.length===0,passed:r.passed,total:r.total});return {ok:checks.every(c=>c.ok),checks}
}

async function runQueued(id:string,approve:boolean,displayed?:TerminalRequest){
 let r=getRequest(id);if(!r)return {ok:false,error:"请求不存在"}
 r=expireRequest(r);if(r.state!=="pending")return {ok:false,error:"请求已处理或过期",state:r.state}
 if(displayed&&!samePendingRequest(displayed,r))return {ok:false,error:"请求内容已变化，请重新核对后批准"}
 if(!approve){putRequest({...r,state:"denied",params:{},updated:Date.now()});return {ok:true,state:"denied"}}
 if(r.protocol!==REQUEST_PROTOCOL)return {ok:false,error:"旧版审批请求不可在新版执行，请拒绝后重新提交"}
 const h=currentGrant(r);if(!h){putRequest({...r,state:"invalid",params:{},updated:Date.now()});return {ok:false,error:"主机权限或配置已变化"}
 }
 const params=requestParams(r.kind,r.params);if(!params){putRequest({...r,state:"invalid",params:{},updated:Date.now()});return {ok:false,error:"请求参数无效"}}
 const claimed:TerminalRequest={...r,state:"running",params:{},approvedAt:Date.now(),updated:Date.now(),executorVersion:BUILD,...(r.kind==="acceptance"?{approvedScope:params.scope==="cancel"?"cancel" as const:"full" as const}:{})}
 putRequest(claimed)
 let result:any
 try{
  if(r.kind==="exec")result=await execute(h,params.command,"approved")
  else if(r.kind==="exec_stream")result=await executeStream(h,params.command,Number(params.timeout)*1000,{})
  else if(isPtyStart(r.kind))result=params.scope==="idle_test"?await ptyIdleAcceptance(h,r.id):params.scope==="test"?await ptyAcceptance(h,r.id):await remotePty(h,"start",r.id,[params.idle_seconds??"0"])
  else if(isPtyInput(r.kind)){const session=ptyRecord(params.session_id,h.id,true);const data=Data.fromString(params.text);if(!session||!data)result={ok:false,error:"会话授权失效"};else result=await remotePty(h,"input",session.id,[r.id,params.mode,data.toBase64String()])}
  else if(r.kind==="acceptance")result=await acceptance(h,undefined,progress=>{const actual=getRequest(r.id);if(!actual||actual.state!=="running"||actual.approvedAt!==claimed.approvedAt)throw Error("验收记录已改变");putRequest({...actual,progress,updated:Date.now()})},params.scope==="cancel"?"cancel":"full")
  else if(r.kind==="job_start"){const bytes=Data.fromString(params.command);if(!bytes)throw Error("invalid command");result=await remoteJob(h,"start",r.id,[params.timeout,bytes.toBase64String()])}
  else{const f=fileRequest({...params,op:r.kind});if(!f)throw Error("invalid request");result=await fileOperation(h,f)}
 }catch{result={ok:false,error:"执行结果未确认",remote_state_unknown:true}}
 try{const actual=getRequest(r.id);if(!actual||actual.approvedAt!==claimed.approvedAt)throw Error("request changed");putRequest({...actual,state:"done",result,...((isPtyStart(r.kind)&&result.session_closed===true)||((r.kind==="job_start"||isPtyStart(r.kind))&&!result.ok&&result.dispatched===false)?{jobCleaned:true}:{}),updated:Date.now()})}catch{return {ok:false,error:"操作已提交，审批结果保存失败",remote_state_unknown:true,request_id:r.id}}
 return result
}
function cleanedRecord(r:TerminalRequest,processUnknown:boolean):TerminalRequest{const now=Date.now();return {...r,jobCleaned:true,cleanupEvidence:{creation_fenced:true,process_state_unknown:processUnknown},updated:r.state==="running"?r.updated:now}}
function requestStatus(r:TerminalRequest){
 const expired=r.state==="pending"&&Date.now()>=r.expires
 const stale=r.state==="running"&&Date.now()-r.updated>180000
 return {ok:true,request_id:r.id,kind:r.kind,state:expired?"expired":stale?"unknown":r.state,created_at:new Date(r.created).toISOString(),expires_at:new Date(r.expires).toISOString(),approved:!!r.approvedAt,job_id:r.kind==="job_start"&&r.approvedAt?r.id:null,session_id:isPtyStart(r.kind)&&r.approvedAt?r.id:null,job_cleaned:!!r.jobCleaned,cleanup_evidence:r.cleanupEvidence??null,result:r.result??null,progress:r.progress??null,protocol:r.protocol??1,executor_version:r.executorVersion??null,approved_scope:r.approvedScope??null,remote_state_unknown:stale||!!r.result?.remote_state_unknown||!!r.cleanupEvidence?.process_state_unknown}
}
function resourceRetained(r:TerminalRequest){return (r.kind==="job_start"||isPtyStart(r.kind))&&!!r.approvedAt&&!r.jobCleaned}
function evidenceUncertain(r:TerminalRequest){
 const status=requestStatus(r),p=r.progress,v=r.result
 return status.remote_state_unknown||!!v?.staging_may_remain||!!v?.local_record_update_failed||!!v?.residual_directory||!!v?.temporary_directory_unknown||!!v?.residual_jobs?.length||!!p?.directory||!!p?.directory_unknown||!!p?.jobs?.length
}
function recordCanClear(r:TerminalRequest){return ["done","denied","expired","invalid"].includes(r.state)&&!resourceRetained(r)&&!evidenceUncertain(r)}
function canForgetUncertain(r:TerminalRequest){return !resourceRetained(r)&&evidenceUncertain(r)&&(r.state==="done"||requestStatus(r).state==="unknown")}
function forgetUncertain(r:TerminalRequest){const actual=getRequest(r.id);if(!actual||actual.updated!==r.updated||actual.state!==r.state||!canForgetUncertain(actual))return false;return removeRequest(actual)}
function hostResourceBlockers(hostId:string,records:TerminalRequest[]=allRequests(false)){return records.filter(r=>r.host.id===hostId&&resourceRetained(r))}
function localJobHost(r:TerminalRequest){const h=load().find(x=>x.id===r.host.id);return h&&sameConnection(h,r.host)&&h.credentialVersion===r.host.credentialVersion?h:null}
async function jobAction(r:TerminalRequest,op:"poll"|"cancel"|"cleanup",offset=0,local=false){
 const h=local?localJobHost(r):currentGrant(r)
 if(r.kind!=="job_start"||!r.approvedAt||r.jobCleaned||!h||(r.state!=="done"&&requestStatus(r).state!=="unknown"))return {ok:false,error:"任务未获批准、启动尚未确认、已清理或连接配置已变化"};const result=await remoteJob(h,op,r.id,op==="poll"?[String(offset)]:[])
 if(op==="cleanup"&&result.ok&&result.state==="cleaned"&&result.creation_fenced===true){try{const actual=getRequest(r.id);if(!actual||actual.approvedAt!==r.approvedAt)throw Error("request changed");putRequest(cleanedRecord(actual,!!result.process_state_unknown))}catch{return {...result,local_record_update_failed:true}}}
 return result
}
function forgetRequest(r:TerminalRequest){
 const stored=getRequest(r.id);if(!stored)return false;const actual=expireRequest(stored);if(!recordCanClear(actual))return false
 return removeRequest(actual)
}

function normalizeHost(value:string){return value.trim().replace(/^(?:https?|ssh)\s*:\s*\/\//i,"").replace(/\/$/,"").trim()}
const modeLabel:Record<Host["mode"],string>={off:"关闭",diagnostic:"固定诊断",approve:"逐次确认"}
const modeDetail:Record<Host["mode"],string>={off:"仅允许手机手动连接。",diagnostic:"允许预设的只读诊断，无需弹窗。",approve:"任意命令及文件操作需要逐次确认。"}
function ModeText({mode}:{mode:Host["mode"]}){return <HStack spacing={5}><Image systemName={mode==="off"?"lock.fill":mode==="diagnostic"?"eye":"checkmark.shield"} foregroundStyle={mode==="off"?"secondaryLabel":"systemBlue"} font="caption"/><Text font="caption" foregroundStyle="secondaryLabel">{modeLabel[mode]}</Text></HStack>}
function HostSummary({h}:{h:Host}){return <HStack spacing={12}><Image systemName="server.rack" font={24} foregroundStyle="systemBlue" frame={{width:42,height:42}} background="secondarySystemBackground" clipShape={{type:"rect",cornerRadius:10}}/><VStack alignment="leading" spacing={4}><Text font="headline" foregroundStyle="label">{h.name}</Text><Text font="caption" fontDesign="monospaced" foregroundStyle="secondaryLabel">{h.user+"@"+h.host+":"+h.port}</Text></VStack><Spacer/><ModeText mode={h.mode}/></HStack>}
function Field({label,value,onChanged,hint,secure=false,multi=false,numeric=false,onSubmit}:{label:string,value:string,onChanged:(s:string)=>void,hint:string,secure?:boolean,multi?:boolean,numeric?:boolean,onSubmit?:()=>void}){
 return <VStack alignment="leading" spacing={5}><Text font="caption" foregroundStyle="secondaryLabel">{label}</Text>{secure?<SecureField title={hint} value={value} onChanged={onChanged}/>:<TextField title={hint} value={value} onChanged={onChanged} axis={multi?"vertical":"horizontal"} onSubmit={onSubmit} keyboardType={numeric?"numberPad":"default"} textInputAutocapitalization="never" autocorrectionDisabled={true}/>}</VStack>
}
function OutputText({value}:{value:string}){return <Text font={13} fontDesign="monospaced" foregroundStyle="label" frame={{maxWidth:"infinity",alignment:"leading"}}>{value||"（无输出）"}</Text>}
function auditLabel(kind:string){if(kind.startsWith("diagnostic:"))return ({identity:"系统信息",uptime:"运行时间",disk:"磁盘",memory:"内存",network:"网络"} as Record<string,string>)[kind.slice(11)]??"诊断";return ({manual:"手动命令",approved:"远程命令",sftp_read:"文件读取",sftp_write:"文件上传",sftp_list:"目录列表","probe:exit":"退出码测试",stream:"流式命令",credential_cleanup:"旧凭据清理","job:start":"启动任务","job:poll":"查询任务","job:cancel":"停止任务","job:cleanup":"清理任务","pty:start":"创建终端","pty:read":"读取终端","pty:inspect":"检查终端","pty:input":"终端输入","pty:close":"关闭终端",acceptance:"联合验收",pty_start:"持久终端",pty_input:"终端输入",pty_start_v2:"持久终端",pty_input_v2:"终端输入"} as Record<string,string>)[kind]??kind}
function auditTime(value:string){const d=new Date(value);return Number.isNaN(d.getTime())?value:d.toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false})}
function AuditRows({hosts,limit=10,hostId}:{hosts:Host[],limit?:number,hostId?:string}){const raw=Storage.get(LOG);const rows=(Array.isArray(raw)?raw:[]).filter(x=>!hostId||x.host===hostId).slice(0,limit);return <>{rows.length===0?<Text foregroundStyle="secondaryLabel" font="subheadline">暂无执行记录</Text>:rows.map((a:any,i:number)=><HStack key={String(a.time)+i} spacing={10}><Image systemName={a.ok?"checkmark.circle.fill":"exclamationmark.circle"} foregroundStyle={a.ok?"systemGreen":"systemOrange"} font="body"/><VStack alignment="leading" spacing={3}><Text font="subheadline">{auditLabel(a.kind)}</Text><Text font="caption" foregroundStyle="secondaryLabel">{hosts.find(h=>h.id===a.host)?.name??"未知主机"}</Text></VStack><Spacer/><VStack alignment="trailing" spacing={3}><Text font="caption" foregroundStyle="secondaryLabel">{auditTime(a.time)}</Text><Text font="caption" foregroundStyle="secondaryLabel">{a.ok?"成功":typeof a.exitCode==="number"?"退出码 "+a.exitCode:"失败或旧记录"}</Text></VStack></HStack>)}</>}
function EditHost({initial,onSave}:{initial?:Host,onSave:(h:Host)=>void}){
 const dismiss=Navigation.useDismiss()
 const [name,SN]=useState(initial?.name??"");const [host,SH]=useState(initial?.host??"");const [port,SP]=useState(String(initial?.port??22));const [user,SU]=useState(initial?.user??"");const [key,SK]=useState(initial?.key??"");const [secret,SS]=useState("");const [auth,SA]=useState<"password"|"ed25519">(initial?.auth??"password");const [err,SE]=useState("")
 const [advanced,SAE]=useState(!!initial?.key)
 const saving=useRef(false)
 function commit(){
  if(saving.current)return;saving.current=true;SE("")
  let staged:Host|undefined
  try{
   const latest=initial?load().find(x=>x.id===initial.id):undefined
   if(initial&&(!latest||!sameConnection(latest,initial)||latest.credentialVersion!==initial.credentialVersion)){SE("主机配置已变化，请重新打开编辑");return}
   const addr=normalizeHost(host)
   const h:Host={id:initial?.id??nonce(),name:name.trim()||addr,host:addr,port:Number(port),user:user.trim(),key:key.trim().split(/\s+/).slice(0,2).join(" "),auth,mode:"off",...(latest?.credentialVersion?{credentialVersion:latest.credentialVersion}:{})}
   if(!/^[A-Za-z0-9.:%_-]+$/.test(h.host)){SE("请输入有效的 SSH 地址");return}
   if(!Number.isInteger(h.port)||h.port<1||h.port>65535){SE("SSH 端口须为 1–65535");return}
   if(!h.user){SE("请输入 SSH 登录用户名");return}
   if(!valid(h)){SE("服务器公钥格式错误");return}
   if(latest&&(!sameConnection(latest,h)||!!secret)&&hostResourceBlockers(latest.id).length){SE("请先在「审批与任务」关闭终端并清理后台任务，再修改连接或凭据");return}
   if(!secret&&(!latest||!sameConnection(latest,h)||!Keychain.get(credentialKey(latest)))){SE("请输入 SSH 登录密码或客户端私钥");return}
   h.mode=editedMode(latest,h,secret);if(latest&&h.mode===latest.mode&&sameConnection(latest,h)&&!secret){if(latest.grantVersion)h.grantVersion=latest.grantVersion}else h.grantVersion=nonce()
   if(secret){
    // Commit a new credential reference instead of changing the secret used by the old configuration.
    h.credentialVersion=nonce();staged=h
    if(!Keychain.set(credentialKey(h),secret,{accessibility:"unlocked_this_device",synchronizable:false})||Keychain.get(credentialKey(h))!==secret)throw Error("credential staging failed")
   }
   onSave(h)
   if(latest&&!sameConnection(latest,h)){try{Storage.set(directoryKey(h.id),"/")}catch{}}
   if(staged&&latest&&credentialKey(latest)!==credentialKey(h)){try{if(Keychain.get(credentialKey(latest))!=null&&!Keychain.remove(credentialKey(latest)))audit(h.id,"credential_cleanup",false)}catch{audit(h.id,"credential_cleanup",false)}}
   dismiss()
  }catch{
   // Never remove a credential that may already have been committed.
   if(staged){try{const actual=load().find(x=>x.id===staged!.id);if(!actual||credentialKey(actual)!==credentialKey(staged))Keychain.remove(credentialKey(staged))}catch{}}
   SE("保存未确认完成，请重新核对主机配置")
  }finally{saving.current=false}
 }

 return <NavigationStack><List preferredColorScheme="dark" navigationTitle={initial?"编辑主机":"添加主机"} navigationBarTitleDisplayMode="inline" toolbar={{cancellationAction:<Button title="取消" action={dismiss}/>,confirmationAction:<Button title={initial?"保存":"保存并连接"} action={commit}/>}}>
 {err?<Section><HStack spacing={8}><Image systemName="exclamationmark.circle.fill" foregroundStyle="systemRed"/><Text foregroundStyle="systemRed" font="subheadline">{err}</Text></HStack></Section>:null}
 <Section title="连接信息"><Field label="名称（可选）" hint="默认使用主机地址" value={name} onChanged={SN}/><Field label="主机地址" hint="IP 地址或主机名" value={host} onChanged={SH}/><Field label="端口" hint="22" value={port} onChanged={SP} numeric={true}/><Field label="用户名" hint="SSH 登录用户" value={user} onChanged={SU}/></Section>
 <Section title="身份认证"><Picker title="认证方式" pickerStyle="segmented" value={auth==="password"?0:1} onChanged={(v:number)=>{const next=v===0?"password":v===1?"ed25519":null;if(next&&next!==auth){SA(next);SS("")}}}><Text tag={0}>密码</Text><Text tag={1}>Ed25519</Text></Picker>{auth==="password"?<Field label="密码" hint={initial?"留空保留原密码":"输入 SSH 密码"} value={secret} onChanged={SS} secure={true}/>:<Field label="客户端私钥" hint={initial?"留空保留原私钥":"粘贴未加密 OpenSSH 私钥"} value={secret} onChanged={SS} multi={true}/>}<Text font="caption" foregroundStyle="secondaryLabel">凭据仅保存在本机 Keychain。</Text></Section>
 <Section title="服务器身份"><Button buttonStyle="plain" action={()=>SAE(!advanced)}><HStack><Text foregroundStyle="label">主机公钥（可选）</Text><Spacer/><Text font="caption" foregroundStyle="secondaryLabel">{key?"已配置":"未配置"}</Text><Image systemName={advanced?"chevron.up":"chevron.down"} foregroundStyle="secondaryLabel"/></HStack></Button>{advanced?<><Field label="可信主机公钥" hint="ssh-ed25519 AAAA..." value={key} onChanged={SK} multi={true}/><Button title="复制公钥查询命令" systemImage="doc.on.doc" action={()=>Pasteboard.setString("cat /etc/ssh/ssh_host_ed25519_key.pub")}/><Text font="caption" foregroundStyle="secondaryLabel">从已信任的服务器获取公钥，不是客户端私钥。</Text></>:null}{!key?<Text font="caption" foregroundStyle="systemOrange">留空不验证服务器身份，存在中间人攻击风险。</Text>:null}</Section>
 </List></NavigationStack>
}
function decodePTY(tail:number[],chunk:number[]){const bytes=tail.concat(chunk);let end=bytes.length;let i=end-1;while(i>=0&&end-i<=3&&(bytes[i]&0xc0)===0x80)i--;if(i>=0){const b=bytes[i];const needed=b>=0xc2&&b<=0xdf?2:b>=0xe0&&b<=0xef?3:b>=0xf0&&b<=0xf4?4:0;if(needed&&end-i<needed)end=i}return {text:end?Data.fromIntArray(bytes.slice(0,end)).toDecodedString("utf8"):"",tail:bytes.slice(end)}}
function PTYPage({h,onReturn,onEdit}:{h:Host,onReturn:(retained:boolean)=>void,onEdit?:(h:Host)=>void}){
 const [state,SS]=useState("未连接");const [cmd,SC]=useState("");const [inputError,SIE]=useState("");const [preferAnsi,SPA]=useState(true);const queue=useRef(new TerminalInputQueue());const sendGate=useRef(false);const [hist,SH]=useState<string[]>([]);const [histIndex,SI]=useState(-1)
 const session=useRef<{c:SSHClient|null,w:TTYStdinWriter|null,epoch:number,starting:boolean,sending:boolean,tail:number[]}>({c:null,w:null,epoch:0,starting:false,sending:false,tail:[]});const draft=useRef("");const editLock=useRef(false)
 const display=useAnsiDisplay(write, message=>{void close();SS("ANSI 渲染异常，已断开");SIE(message)})
 async function close(update=true){const x=session.current;x.epoch++;queue.current.reset();if(update){if(x.starting)display.cancelPrepare();else display.deactivate();}const c=x.c;x.c=null;x.w=null;x.starting=false;x.sending=false;if(c)await closeBounded(c)}
 useEffect(()=>{void start();return ()=>{void close(false)}},[])
 async function start(){
  const x=session.current;if(x.starting||x.w)return
  const old=x.c;x.epoch++;const epoch=x.epoch;x.c=null;x.w=null;x.starting=true;x.tail=[];SS("连接中");SIE("");let timer:any
  const work=async()=>{
   if(old)await closeBounded(old)
   if(x.epoch!==epoch)throw Error("cancelled");const geometry=await display.prepare(preferAnsi)
   if(x.epoch!==epoch)throw Error("cancelled")
   const c=await connectHost(h)
   if(x.epoch!==epoch){await closeBounded(c);throw Error("cancelled")}
   x.c=c
   c.onDisconnect=()=>{if(x.epoch===epoch){x.epoch++;x.c=null;x.w=null;x.starting=false;x.sending=false;queue.current.reset();display.deactivate();SS("连接已断开")}}
   const writer=await c.withPTY({term:geometry?"xterm-256color":"dumb",terminalCharacterWidth:geometry?.cols??80,terminalRowHeight:geometry?.rows??24,onOutput:(d)=>{if(x.epoch!==epoch)return false;const decoded=decodePTY(x.tail,d.toIntArray());x.tail=decoded.tail;display.receive(decoded.text);return true},onError:()=>{if(x.epoch===epoch){SS("终端错误");void close()}}})
   if(x.epoch!==epoch){await closeBounded(c);throw Error("cancelled")}
   x.w=writer;await display.activate();if(x.epoch!==epoch)throw Error("cancelled");return writer
  }
  try{const writer=await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("timeout")),12000)})]);if(x.epoch!==epoch)return;x.w=writer;x.starting=false;SS("已连接")}
  catch{if(x.epoch===epoch){await close();SS("连接失败或超时")}}finally{clearTimeout(timer)}
 }
 async function write(value:string){const x=session.current,epoch=x.epoch;const ok=await queue.current.enqueue(value,v=>x.epoch===epoch?writeRaw(v):Promise.resolve(false));if(!ok&&x.epoch===epoch)SIE("输入未确认发送或已被中断，请检查终端后重试");return ok}
 async function writeRaw(value:string){const x=session.current,w=x.w,epoch=x.epoch;if(!w||x.sending)return false;x.sending=true;let timer:any;try{await Promise.race([w.write(value),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("timeout")),10000)})]);return x.epoch===epoch}catch{if(x.epoch===epoch){await close();SS("写入失败，连接已关闭；远端结果未知")}return false}finally{clearTimeout(timer);if(x.epoch===epoch)x.sending=false}}
 async function paste(){try{const value=await Pasteboard.getString();if(typeof value!=="string"){SIE("剪贴板没有文本");return}SC(normalizeTerminalInput(value));SIE("")}catch{SIE("无法读取剪贴板")}}
 async function send(){if(state!=="已连接"||sendGate.current)return;sendGate.current=true;try{const value=cmd;let payload:string;try{payload=terminalInput(value);SIE("")}catch(e){SIE(e instanceof Error?e.message:"输入无效");return}if(await write(payload)){if(value.trim())SH(prev=>[value,...prev.filter(v=>v!==value)].slice(0,30));SC(prev=>prev===value?"":prev);SI(-1);draft.current=""}}finally{sendGate.current=false}}
 function history(delta:number){if(!hist.length)return;if(histIndex<0&&delta>0)draft.current=cmd;const next=Math.max(-1,Math.min(hist.length-1,histIndex+delta));SI(next);SC(next<0?draft.current:hist[next])}
 return <NavigationStack><VStack preferredColorScheme="dark" spacing={0} navigationTitle={h.name} navigationBarTitleDisplayMode="inline" toolbar={{topBarLeading:[<Button key="return" title="返回" action={()=>{hideKeyboardSafely();const x=session.current;onReturn(!!(x.c||x.w||x.starting))}}/>,...(canMinimize()?[<Button key="minimize" title="后台" action={async()=>{hideKeyboardSafely();if(!await minimizeUI())SIE("最小化未执行")}}/>]:[])],confirmationAction:<Button title={state==="已连接"?"断开":state==="连接中"?"取消":"连接"} action={async()=>{if(state==="已连接"||state==="连接中"){const closing=close();const epoch=session.current.epoch;await closing;if(session.current.epoch===epoch)SS("未连接")}else await start()}}/>}}>
 <HStack spacing={8} padding={{horizontal:12,vertical:7}} background="#1C1E24"><Image systemName="circle.fill" font={9} foregroundStyle={state==="已连接"?"systemGreen":state==="连接中"?"systemOrange":"secondaryLabel"}/><Text font="caption" foregroundStyle="secondaryLabel">{state}</Text><Spacer/><Text font="caption" fontDesign="monospaced" foregroundStyle="secondaryLabel" lineLimit={1}>{h.user+"@"+h.host}</Text></HStack>{onEdit&&state!=="已连接"&&state!=="连接中"&&state!=="未连接"?<HStack padding={10}><Text font="caption" foregroundStyle="secondaryLabel">检查连接配置</Text><Spacer/><Button title="编辑连接" action={async()=>{if(editLock.current)return;editLock.current=true;await close();hideKeyboardSafely();onEdit(h)}}/></HStack>:null}
 <HStack spacing={6} padding={{horizontal:12,vertical:4}} background="#1C1E24"><Text font="caption" foregroundStyle="secondaryLabel">{display.controller?"ANSI · "+display.size:"文本模式 · TERM=dumb"}</Text><Spacer/><Button title={preferAnsi?"改用文本":"改用 ANSI"} disabled={state==="已连接"||state==="连接中"} action={()=>SPA(v=>!v)}/></HStack>{display.notice?<Text font="caption" foregroundStyle="systemOrange">{display.notice}</Text>:null}
 <TerminalDisplay controller={display.controller} text={display.text} placeholder={state==="连接中"?"正在连接…":"连接后在这里显示终端输出。"}/>
 <VStack spacing={5} padding={{horizontal:10,vertical:8}} background="#1A1C21"><TerminalControls ready={state==="已连接"} hasOutput={!!display.text||!!display.controller} canPrevious={hist.length>0&&histIndex<hist.length-1} canNext={histIndex>=0} lines={normalizeTerminalInput(cmd).split("\n").length} write={write} arrow={display.arrow} copy={display.copy} clear={display.clear} history={history}/>{inputError?<Text font="caption" foregroundStyle="systemOrange">{inputError}</Text>:null}<TerminalCommandBar ready={state==="已连接"} controller={display.controller} cmd={cmd} onChanged={SC} paste={paste} send={send}/></VStack>
 </VStack></NavigationStack>
}
function parentPath(path:string){const parts=path.split("/").filter(Boolean);parts.pop();return "/"+parts.join("/")}
function childPath(path:string,name:string){if(!name||name==="."||name===".."||name.includes("/")||/[\x00-\x1f\x7f]/.test(name))return null;const p=path.replace(/\/+$/,"")+"/"+name;return validPath(p)?p:null}
const directoryKey=(id:string)=>"terminal.directory."+id
function rememberedDirectory(id:string){const value=Storage.get(directoryKey(id));return validPath(value)?value:"/"}
function FilePreview({h,path}:{h:Host,path:string}){
 const dismiss=Navigation.useDismiss();const [preview,SV]=useState<any>(null);const [error,SE]=useState("");const [busy,SB]=useState(false);const [copied,CP]=useState(false);const lock=useRef(false);const requested=useRef(0);const baseline=useRef<string|null>(null);const baseSize=useRef<number|null>(null)
 async function read(offset:number){if(lock.current)return;lock.current=true;requested.current=offset;SB(true);SE("");CP(false);try{const r=await fileOperation(h,{op:"sftp_read",path,offset,length:FILE_LIMIT,data:null});if(r.ok&&"base64" in r){if(offset!==0&&(baseSize.current!==r.file_size||baseline.current!==null&&r.file_version!==baseline.current)){SE("文件已变化，请从头读取");return}if(offset===0){baseline.current=r.file_version??null;baseSize.current=r.file_size}const bytes=Data.fromBase64String(r.base64);SV({...r,text:bytes?.toRawString("utf-8")??null})}else SE("error" in r?r.error:"读取失败")}catch{SE("文件读取失败")}finally{lock.current=false;SB(false)}}
 async function copy(value:string){try{await Pasteboard.setString(value);CP(true)}catch{SE("复制失败")}}
 useEffect(()=>{void read(0)},[])
 return <NavigationStack><VStack preferredColorScheme="dark" spacing={0} navigationTitle={path.split("/").pop()||"文件预览"} navigationBarTitleDisplayMode="inline" toolbar={{cancellationAction:<Button title="返回" action={dismiss}/>,confirmationAction:<Button title={copied?"已复制":"复制"} systemImage={copied?"checkmark":"doc.on.doc"} disabled={!preview||busy} action={()=>{if(preview)void copy(preview.text!==null?preview.text:preview.base64)}}/>}}>
 <VStack alignment="leading" spacing={6} padding={12} background="secondarySystemBackground" frame={{maxWidth:"infinity",alignment:"leading"}}><Text font="caption" fontDesign="monospaced" foregroundStyle="secondaryLabel">{path}</Text>{preview?<Text font="caption" foregroundStyle="secondaryLabel">{preview.offset+" – "+preview.next_offset+" / "+preview.file_size+" B"+(preview.eof?" · 文件末尾":"")+(preview.text===null?" · Base64":"")+(preview.file_version==null?" · 无版本校验":"")}</Text>:null}{busy?<HStack><ProgressView/><Text font="caption">正在读取</Text></HStack>:null}{error?<HStack><Text foregroundStyle="systemOrange">{error}</Text><Spacer/><Button title="重试" disabled={busy} action={()=>read(requested.current)}/><Button title="从头读取" disabled={busy} action={()=>read(0)}/></HStack>:null}</VStack>
 <ScrollView frame={{maxWidth:"infinity",maxHeight:"infinity"}}><VStack alignment="leading" padding={12} frame={{maxWidth:"infinity",alignment:"leading"}}>{preview?<OutputText value={preview.text!==null?preview.text:preview.base64}/>:<Text foregroundStyle="secondaryLabel">{busy?"":"暂无内容"}</Text>}</VStack></ScrollView>
 {preview?<VStack spacing={6} padding={12} background="secondarySystemBackground"><HStack><Button title="上一段" disabled={busy||preview.offset===0} action={()=>read(Math.max(0,preview.offset-FILE_LIMIT))}/><Spacer/><Button title="下一段" disabled={busy||preview.eof||preview.bytes===0} action={()=>read(preview.next_offset)}/></HStack>{preview.text!==null?<Button title="复制 Base64" disabled={busy} action={()=>copy(preview.base64)}/>:null}</VStack>:null}
 </VStack></NavigationStack>
}
function FilePage({h}:{h:Host}){
 const dismiss=Navigation.useDismiss();const [path,SP]=useState(rememberedDirectory(h.id));const [current,SC]=useState("");const [data,SD]=useState<any>(null);const [error,SE]=useState("");const [busy,SB]=useState(false);const lock=useRef(false);const previewLock=useRef(false)
 async function list(p:string,offset=0){if(lock.current)return;const target=p;if(!validPath(target)){SE("请输入绝对路径");return}lock.current=true;SB(true);SE("");try{const r=await fileOperation(h,{op:"sftp_list",path:target,offset,length:0,data:null});if(r.ok&&"entries" in r){SC(target);SP(target);SD(r);try{Storage.set(directoryKey(h.id),target)}catch{}}else SE("error" in r?r.error:"读取目录失败")}catch{SE("文件操作失败")}finally{lock.current=false;SB(false)}}
 async function previewFile(path:string){if(previewLock.current||lock.current)return;previewLock.current=true;try{await Navigation.present({element:<FilePreview h={h} path={path}/>,modalPresentationStyle:"fullScreen"})}finally{previewLock.current=false}}
 useEffect(()=>{void list(rememberedDirectory(h.id))},[])
 const entries=(data?.entries??[]).filter((x:any)=>x.name!=="."&&x.name!=="..")
 return <NavigationStack><List preferredColorScheme="dark" navigationTitle="远程文件" navigationBarTitleDisplayMode="inline" toolbar={{cancellationAction:<Button title="返回" action={dismiss}/>,confirmationAction:<Button title="刷新" systemImage="arrow.clockwise" disabled={busy} action={()=>list(current||path)}/>}}>
 <Section title={h.name}><Field label="目录路径" hint="/var/log" value={path} onChanged={SP} onSubmit={()=>list(path)}/><HStack spacing={12}><Button title="根目录" systemImage="house" buttonStyle="borderless" disabled={busy||current==="/"} action={()=>list("/")}/><Button title="上一级" systemImage="arrow.up" buttonStyle="borderless" disabled={busy||!current||current==="/"} action={()=>list(parentPath(current))}/><Spacer/><Button title="前往" buttonStyle="borderless" disabled={busy} action={()=>list(path)}/></HStack>{busy?<HStack><ProgressView/><Text font="caption" foregroundStyle="secondaryLabel">正在读取远程文件</Text></HStack>:null}{error?<Text foregroundStyle="systemOrange">{error}</Text>:null}</Section>
 {data?<Section title={current}><Text font="caption" foregroundStyle="secondaryLabel">{data.total+" 项 · "+(data.total?data.offset+1:0)+"–"+data.next_offset}</Text>{entries.length===0?<Text foregroundStyle="secondaryLabel">空目录</Text>:entries.map((entry:any,i:number)=>{const child=childPath(current,entry.name);const type=typeof entry.permissions==="number"?entry.permissions&0xf000:0;const dir=type===0x4000,file=type===0x8000;return <Button key={entry.name+":"+i} buttonStyle="plain" disabled={busy||!child||(!dir&&!file)} action={()=>{if(child){if(dir)void list(child);else if(file)void previewFile(child)}}}><HStack spacing={10}><Image systemName={dir?"folder.fill":file?"doc":"link"} foregroundStyle={dir?"systemBlue":"secondaryLabel"}/><Text foregroundStyle="label">{entry.name}</Text><Spacer/><Text font="caption" foregroundStyle="secondaryLabel">{dir?"":file?String(entry.size??"?")+" B":"其他"}</Text><Image systemName="chevron.right" font="caption" foregroundStyle="secondaryLabel"/></HStack></Button>})}{data.offset>0||data.truncated?<HStack><Button title="上一页" disabled={busy||data.offset===0} action={()=>list(current,Math.max(0,data.offset-DIR_LIMIT))}/><Spacer/><Button title="下一页" disabled={busy||!data.truncated} action={()=>list(current,data.next_offset)}/></HStack>:null}</Section>:null}
 </List></NavigationStack>
}
function HostPage({initial,onUpdate,onDelete}:{initial:Host,onUpdate:(h:Host)=>void,onDelete:(id:string)=>void}){
 const dismiss=Navigation.useDismiss();const [h,SH]=useState(initial);const [cmd,SC]=useState("");const [result,SR]=useState<any>(null);const [busy,SB]=useState(false);const lock=useRef(false);const [activityRevision,AR]=useState(0);const [deleting,SD]=useState(false);const [deleteError,DE]=useState("");const editLock=useRef(false);const streamControl=useRef<StreamControl>({});const [live,SL]=useState("");const [streaming,ST]=useState(false)
 useEffect(()=>()=>{streamControl.current.cancel?.()},[])
 async function edit(){if(editLock.current||lock.current)return;editLock.current=true;try{await Navigation.present({element:<EditHost initial={h} onSave={x=>{onUpdate(x);SH(x)}}/>})}finally{editLock.current=false;AR(x=>x+1)}}
 const setMode=(mode:Host["mode"])=>{if(!["off","diagnostic","approve"].includes(mode))return;const latest=load().find(x=>x.id===h.id);if(!latest||!sameConnection(latest,h)||latest.credentialVersion!==h.credentialVersion){if(latest)SH(latest);return}if(mode===latest.mode){SH(latest);return}const next={...latest,mode,grantVersion:nonce()};try{onUpdate(next);SH(next)}catch{DE("权限保存失败，请重试")}}
 async function run(command:string,clearInput=false){if(lock.current||!command.trim())return;lock.current=true;SB(true);ST(clearInput);SL("");SR(null);try{const latest=load().find(x=>x.id===h.id);if(!latest){SR({ok:false,error:"主机已移除"});return}const r=clearInput?await executeStream(latest,command,120000,streamControl.current,SL):await execute(latest,command,"manual");SR(r);if(r.ok&&clearInput)SC(prev=>prev===command?"":prev)}finally{lock.current=false;SB(false);ST(false);AR(x=>x+1)}}
 const output=result?(typeof result.output==="string"?result.output:result.error??"无输出"):""
 return <NavigationStack><List preferredColorScheme="dark" navigationTitle={h.name} navigationBarTitleDisplayMode="inline" onAppear={()=>{const latest=load().find(x=>x.id===h.id);if(latest)SH(latest);AR(x=>x+1)}} toolbar={{cancellationAction:<Button title="返回" action={dismiss}/>,confirmationAction:<Button title="编辑" disabled={busy} action={edit}/>}}>
 <Section><HostSummary h={h}/><Text font="caption" foregroundStyle={h.key?"secondaryLabel":"systemOrange"}>{h.key?"已配置主机公钥校验":"未校验服务器身份"}</Text><Button title={busy?"正在执行…":"测试连接"} systemImage="network" disabled={busy} action={()=>run(diagnostics.identity)}/></Section>
 <Section title="远程访问"><Picker title="权限模式" pickerStyle="segmented" value={h.mode==="off"?0:h.mode==="diagnostic"?1:2} onChanged={(v:number)=>{if(v===0)setMode("off");else if(v===1)setMode("diagnostic");else if(v===2)setMode("approve")}}><Text tag={0}>关闭</Text><Text tag={1}>固定诊断</Text><Text tag={2}>逐次确认</Text></Picker><Text font="caption" foregroundStyle="secondaryLabel">{modeDetail[h.mode]}</Text>{deleteError&&!deleting?<Text font="caption" foregroundStyle="systemOrange">{deleteError}</Text>:null}</Section>
 <Section title="执行命令"><TextField title="输入 Shell 命令" value={cmd} onChanged={SC} axis="vertical" textInputAutocapitalization="never" autocorrectionDisabled={true} fontDesign="monospaced"/><Button title={busy?"执行中…":"运行命令"} systemImage="play.fill" disabled={busy||!cmd.trim()} action={()=>run(cmd,true)}/>{streaming?<Button title="停止接收" systemImage="stop.circle" action={()=>streamControl.current.cancel?.()}/>:null}</Section>
 {busy?<Section title={streaming?"实时输出":"连接测试"}><HStack spacing={10}><ProgressView/><Text foregroundStyle="secondaryLabel">{streaming?"正在执行（最长 120 秒）":"正在等待 SSH 响应"}</Text></HStack>{live?<OutputText value={live.slice(-8000)}/>:null}{streaming?<Text font="caption" foregroundStyle="secondaryLabel">停止接收会关闭本次 SSH 连接，不保证终止远端命令。</Text>:null}</Section>:null}
 {result?<Section title="执行结果"><HStack spacing={8}><Image systemName={result.ok?"checkmark.circle.fill":"exclamationmark.circle"} foregroundStyle={result.ok?"systemGreen":"systemOrange"}/><Text font="subheadline">{result.ok?"执行成功":result.remote_state_unknown?"远端结果未知":"操作未成功"}</Text><Spacer/><Text font="caption" fontDesign="monospaced" foregroundStyle="secondaryLabel">{result.exit_code===null||result.exit_code===undefined?"退出码未知":"EXIT "+result.exit_code}</Text></HStack>{result.audit_recorded===false?<Text font="caption" foregroundStyle="systemOrange">执行记录未能保存</Text>:null}{result.truncated?<Text font="caption" foregroundStyle="systemOrange">输出超出保留上限，仅显示末尾</Text>:null}{result.error&&result.output?<Text font="caption" foregroundStyle="systemOrange">{result.error}</Text>:null}<OutputText value={output}/><HStack><Button title="复制输出" systemImage="doc.on.doc" buttonStyle="borderless" action={()=>Pasteboard.setString(output)}/><Spacer/><Button title="清除" buttonStyle="borderless" action={()=>SR(null)}/></HStack></Section>:null}
 <Section title="最近活动"><AuditRows key={String(activityRevision)} hosts={[h]} hostId={h.id} limit={5}/><Button title="刷新记录" systemImage="arrow.clockwise" action={()=>AR(x=>x+1)}/></Section><Section>{deleting?<VStack alignment="leading" spacing={8}><Text font="caption" foregroundStyle="secondaryLabel">移除本机连接配置与保存的凭据，不修改服务器文件。</Text><Button title="确认移除主机" role="destructive" disabled={busy} action={()=>{try{onDelete(h.id);dismiss()}catch(e){DE(String(e).includes("请先在")?"请先在「审批与任务」关闭终端并清理后台任务":"凭据或配置清理失败，请重试")}}}/><Button title="取消" action={()=>SD(false)}/>{deleteError?<Text foregroundStyle="systemRed">{deleteError}</Text>:null}</VStack>:<Button title="移除主机" role="destructive" disabled={busy} action={()=>SD(true)}/>}</Section>
 </List></NavigationStack>
}
function HostQuickRow({h,onOpen}:{h:Host,onOpen:(route:"terminal"|"files"|"settings")=>void}){
 return <VStack spacing={8} alignment="leading"><Button buttonStyle="plain" action={()=>onOpen("terminal")}><HStack spacing={8}><HostSummary h={h}/><Image systemName="chevron.right" font="caption" foregroundStyle="secondaryLabel"/></HStack></Button><HStack spacing={12}><Spacer/><Button title="文件" systemImage="folder" buttonStyle="borderless" action={()=>onOpen("files")}/><Button title="管理" systemImage="gearshape" buttonStyle="borderless" action={()=>onOpen("settings")}/></HStack></VStack>
}

const requestKindLabel:Record<RequestKind,string>={exec:"远程命令",exec_stream:"流式命令",sftp_list:"目录列表",sftp_read:"读取文件",sftp_write:"上传文件",job_start:"后台任务",acceptance:"联合验收",pty_start:"持久终端",pty_input:"终端输入",pty_start_v2:"持久终端",pty_input_v2:"终端输入"}
function requestTitle(kind:unknown){return typeof kind==="string"&&Object.prototype.hasOwnProperty.call(requestKindLabel,kind)?requestKindLabel[kind as RequestKind]:"其他请求"}
const requestStateLabel:Record<string,string>={pending:"待批准",running:"正在提交或执行",done:"已处理",denied:"已拒绝",expired:"已过期",invalid:"授权已失效",unknown:"结果未知",starting:"正在启动",exited:"已退出",cancelled:"已取消",timed_out:"已超时",failed:"失败",absent:"任务目录不存在，进程状态未知",cleaned:"已清理"}
function requestRows(){try{return allRequests(false)}catch{return []}}
function RequestDetail({id}:{id:string}){
 const dismiss=Navigation.useDismiss();const [r,SR]=useState(getRequest(id));const [busy,SB]=useState(false);const [notice,SN]=useState("");const [job,SJ]=useState<any>(null);const [output,SO]=useState("");const [confirm,SC]=useState<""|"clean"|"forget"|"pty_close">("");const lock=useRef(false);const offset=useRef(0);const tail=useRef<number[]>([]);const snapshotETag=useRef<string|undefined>(undefined)
 function refresh(){const x=getRequest(id);if(x){try{SR(expireRequest(x))}catch{SR(x)}}else SR(null)}
 async function perform(action:()=>Promise<void>){if(lock.current)return;lock.current=true;SB(true);SN("");try{await action()}catch{SN("操作未确认完成，请刷新状态")}finally{refresh();lock.current=false;SB(false)}}
 async function readJob(restart=false){const x=getRequest(id);if(!x)return;if(restart){offset.current=0;tail.current=[];SO("")}
  const response=await jobAction(x,"poll",offset.current,true)
  if(!response.ok){SN(response.error??"查询任务失败");return}
  SJ(response)
  const data=Data.fromBase64String(response.base64??"")
  if(data&&Number.isSafeInteger(response.next_offset)&&response.next_offset>=offset.current){const d=decodePTY(tail.current,data.toIntArray());tail.current=d.tail;SO(prev=>(prev+d.text).slice(-60000));offset.current=response.next_offset}
 }
 async function readPty(){const x=getRequest(id);if(!x)return;const res=await ptyAction(x,"read",true,snapshotETag.current);if(!res.ok){SN(res.error??"会话读取失败");return}SJ(res);if(res.state==="open"&&res.snapshot){if(res.unchanged)return;const data=Data.fromBase64String(res.base64);if(!data){SN("快照解码失败");return}SO(data.toDecodedString("utf8")??"");snapshotETag.current=snapshotTag(res.etag)??undefined}else{snapshotETag.current=undefined;SO("")}}
 async function closePty(){await perform(async()=>{const x=getRequest(id);if(!x)return;const res=await ptyAction(x,"close",true);if(!res.ok||res.local_record_update_failed){SN(res.error??"会话关闭或记录更新未确认");return}SJ(res);SO("");SC("");SN("专属会话已关闭")})}
 async function decide(approve:boolean){const displayed=r;if(!displayed)return;await perform(async()=>{const result=await runQueued(id,approve,displayed);if(!result.ok)SN(result.error??"请求未成功");const x=getRequest(id);if(approve&&x?.kind==="job_start"&&x.approvedAt)await readJob();if(approve&&isPtyStart(x?.kind)&&x?.approvedAt&&!x.jobCleaned)await readPty()})}
 async function control(op:"cancel"|"cleanup"){await perform(async()=>{const x=getRequest(id);if(!x)return;const response=await jobAction(x,op,0,true);if(!response.ok||response.local_record_update_failed){SN(response.error??"远端已处理，但本机记录未更新，请再次核对");return}if(op==="cancel"){SN("已提交停止请求，需刷新确认进程状态");await readJob()}else{SJ(response);SN(response.process_state_unknown?"任务目录已清理或不存在；不能确认原进程已停止":"远端任务日志已清理");SO("");offset.current=0;tail.current=[]}SC("")})}
 useEffect(()=>{const x=getRequest(id);if(x?.kind==="job_start"&&x.approvedAt&&!x.jobCleaned)void perform(()=>readJob())},[])
 const state=r?requestStatus(r).state:"invalid";const pending=r?.state==="pending"&&Date.now()<r.expires
 const isJob=r?.kind==="job_start"&&!!r.approvedAt&&!r.jobCleaned
 const isPty=isPtyStart(r?.kind)&&!!r?.approvedAt&&!r.jobCleaned
 const finished=!!job&&["exited","cancelled","timed_out","failed","absent"].includes(job.state)
 const canForget=!!r&&(recordCanClear(r)||state==="expired"&&!evidenceUncertain(r))
 const canAbandon=!!r&&canForgetUncertain(r)
 const result=r?.result
 return <NavigationStack><List preferredColorScheme="dark" navigationTitle={r?requestTitle(r.kind):"审批请求"} navigationBarTitleDisplayMode="inline" toolbar={{cancellationAction:<Button title="返回" action={dismiss}/>,confirmationAction:<Button title="刷新" disabled={busy} action={()=>{refresh();if(isJob)void perform(()=>readJob());else if(isPty)void perform(()=>readPty())}}/>}}>
 {r?<Section><HostSummary h={r.host}/><Text font="subheadline">{requestStateLabel[state]??state}</Text><Text font="caption" foregroundStyle="secondaryLabel">{auditTime(new Date(r.created).toISOString())+" · "+r.id.slice(-10)}</Text>{!currentGrant(r)?<Text font="caption" foregroundStyle="systemOrange">远程授权已失效；已启动任务仍需确认其实际状态。</Text>:null}</Section>:<Section><Text>记录不存在</Text></Section>}
 {pending&&r?<Section title="完整请求"><OutputText value={requestDescription(r)}/><Text font="caption" foregroundStyle={r.protocol===REQUEST_PROTOCOL?"secondaryLabel":"systemOrange"}>{r.protocol===REQUEST_PROTOCOL?"仅在你确认后执行。待批准请求 15 分钟后失效。":"此请求由旧版提交；请拒绝后重新提交，不会在新版执行。"}</Text><HStack spacing={12}><Button title="拒绝" buttonStyle="bordered" disabled={busy} action={()=>decide(false)}/><Spacer/><Button title="批准并执行" buttonStyle="borderedProminent" disabled={busy||r.protocol!==REQUEST_PROTOCOL||!currentGrant(r)} action={()=>decide(true)}/></HStack></Section>:null}
 {r?.progress?<Section title="验收检查点"><Text font="subheadline">{r.progress.phase}</Text><Text font="caption" foregroundStyle="secondaryLabel">{r.progress.checks.filter(c=>c.ok).length+" 项通过 · "+auditTime(new Date(r.progress.updated).toISOString())}</Text>{r.progress.checks.map((c,i)=><HStack key={String(i)}><Image systemName={c.ok?"checkmark.circle":"exclamationmark.circle"} foregroundStyle={c.ok?"systemGreen":"systemOrange"}/><Text font="caption">{c.name}</Text></HStack>)}{r.progress.directory?<Text font="caption" foregroundStyle="secondaryLabel">{r.progress.directory}</Text>:null}{r.progress.directory_unknown?<Text font="caption" foregroundStyle="systemOrange">临时目录路径未知</Text>:null}{r.progress.jobs.length?<Text font="caption" foregroundStyle="secondaryLabel">{"未确认清理任务："+r.progress.jobs.join(", ")}</Text>:null}</Section>:null}
 {busy?<Section><HStack><ProgressView/><Text font="caption">正在处理</Text></HStack></Section>:null}
 {notice?<Section><Text foregroundStyle="systemOrange">{notice}</Text></Section>:null}
 {result?<Section title={isJob?"启动结果":"执行结果"}><Text font="subheadline">{result.ok?"已返回结果":result.remote_state_unknown?"远端状态未知":"操作失败"}</Text>{typeof result.exit_code==="number"?<Text font="caption">{"退出码 "+result.exit_code}</Text>:null}{result.error?<OutputText value={String(result.error)}/>:null}{typeof result.output==="string"?<OutputText value={result.output}/>:null}{typeof result.base64==="string"?<Button title="复制返回的 Base64" action={()=>Pasteboard.setString(result.base64)}/>:null}{Array.isArray(result.entries)?<OutputText value={JSON.stringify(result.entries,null,2)}/>:null}</Section>:null}
 {isJob?<Section title="远端任务"><Text font="headline">{job?requestStateLabel[job.state]??job.state:"等待查询"}</Text>{job?<Text font="caption" foregroundStyle="secondaryLabel">{offset.current+" / "+(job.output_size??0)+" B"+(job.cancel_requested?" · 已请求停止":"")+(job.truncated?" · 输出已达上限":"")+(job.output_incomplete?" · 输出不完整":"")+(job.process_state_unknown?" · 进程状态未知":"")}</Text>:null}{typeof job?.exit_code==="number"?<Text font="caption">{"退出码 "+job.exit_code}</Text>:null}<Button title="读取后续输出" systemImage="arrow.clockwise" disabled={busy} action={()=>perform(()=>readJob())}/><Button title="从头读取" disabled={busy} action={()=>perform(()=>readJob(true))}/>{!finished?<Button title="请求停止" role="destructive" disabled={busy} action={()=>control("cancel")}/>:<Button title={confirm==="clean"?"确认清理远端日志":"清理远端日志"} role="destructive" disabled={busy} action={()=>{if(confirm==="clean")void control("cleanup");else SC("clean")}}/>}{confirm==="clean"?<Text font="caption" foregroundStyle="systemOrange">清理只处理本任务的日志并阻止同一 ID 再次启动。目录不存在不证明原进程已停止。</Text>:null}</Section>:null}
 {isPty?<Section title="持久终端会话"><Text font="caption" foregroundStyle="secondaryLabel">{r!.id}</Text><Text font="headline">{job?.state==="open"?"会话在线":job?.state==="ended"||job?.state==="closed"?"会话已结束":"状态待确认"}</Text><Button title="读取屏幕快照" systemImage="arrow.clockwise" disabled={busy} action={()=>perform(()=>readPty())}/><Button title={confirm==="pty_close"?"确认关闭会话":"关闭会话"} role="destructive" disabled={busy} action={()=>{if(confirm==="pty_close")void closePty();else SC("pty_close")}}/>{confirm==="pty_close"?<Text font="caption" foregroundStyle="systemOrange">仅关闭本会话的专属 tmux 服务；脱离终端的进程可能继续运行。</Text>:null}</Section>:null}
 {output?<Section title={isPty?"屏幕快照":"增量输出"}><OutputText value={output}/><Button title="复制当前输出" action={()=>Pasteboard.setString(output)}/></Section>:null}
 {r&&(canForget||canAbandon)?<Section><Button title={confirm==="forget"?"确认删除本机记录":"删除本机记录"} role="destructive" disabled={busy} action={()=>{if(confirm!=="forget"){SC("forget");return}try{if(canForget){if(!forgetRequest(r))throw Error("forget failed")}else{if(!forgetUncertain(r))throw Error("forget failed")}dismiss()}catch{SN("记录删除失败")}}}/>{confirm==="forget"?<Text font="caption" foregroundStyle="systemOrange">{canAbandon?"仅删除本机证据，不能证明远端操作已完成或资源已清理。请先确认不再需要该记录。":"仅删除本机审批结果。"}</Text>:null}</Section>:null}
 </List></NavigationStack>
}
function RequestPage(){
 const dismiss=Navigation.useDismiss();const [rows,SR]=useState(requestRows());const routeLock=useRef(false);const [selected,SS]=useState<string[]|null>(null);const [notice,SN]=useState("")
 const eligible=rows.filter(r=>recordCanClear(r)||requestStatus(r).state==="expired"&&!evidenceUncertain(r))
 function refresh(){SR(requestRows());SS(null)}
 function clearFinished(){
  if(selected===null){SS(eligible.map(r=>r.id));SN("");return}
  let removed=0,skipped=0
  for(const id of selected){try{const r=getRequest(id);if(r&&forgetRequest(r))removed++;else skipped++}catch{skipped++}}
  refresh();SN("已删除 "+removed+" 条已结束记录"+(skipped?"，跳过 "+skipped+" 条状态已变化或未确认记录":""))
 }
 async function open(id:string){if(routeLock.current)return;routeLock.current=true;try{await Navigation.present({element:<RequestDetail id={id}/>,modalPresentationStyle:"fullScreen"})}finally{routeLock.current=false;refresh()}}
 return <NavigationStack><List preferredColorScheme="dark" navigationTitle="审批与任务" navigationBarTitleDisplayMode="inline" onAppear={refresh} toolbar={{cancellationAction:<Button title="返回" action={dismiss}/>,confirmationAction:<Button title="刷新" systemImage="arrow.clockwise" action={refresh}/>}}>
 <Section><Text font="caption" foregroundStyle="secondaryLabel">{rows.length+" / "+REQUEST_LIMIT+" 条记录 · "+eligible.length+" 条可清理"}</Text>{eligible.length>0?<Button title={selected===null?"清理已结束记录":"确认清理 "+selected.length+" 条记录"} role="destructive" action={clearFinished}/>:null}{selected!==null?<><Text font="caption" foregroundStyle="secondaryLabel">仅删除已确认结束的本机记录；保留待批准、运行中、结果未知及未确认清理的资源。</Text><Button title="取消" action={()=>SS(null)}/></>:null}{notice?<Text font="caption" foregroundStyle="secondaryLabel">{notice}</Text>:null}</Section>
 <Section title="请求记录">{rows.length===0?<Text foregroundStyle="secondaryLabel">暂无审批请求或任务</Text>:rows.map(r=><Button key={r.id} buttonStyle="plain" action={()=>open(r.id)}><HStack spacing={10}><Image systemName={r.kind==="job_start"?"clock.arrow.circlepath":r.state==="pending"?"lock.shield":"checkmark.circle"} foregroundStyle={r.state==="pending"?"systemOrange":"secondaryLabel"}/><VStack alignment="leading" spacing={4}><Text font="headline">{requestTitle(r.kind)+" · "+r.host.name}</Text><Text font="caption" foregroundStyle="secondaryLabel">{evidenceUncertain(r)?"结果或清理状态待确认":requestStateLabel[requestStatus(r).state]??r.state}{r.jobCleaned?(isPtyStart(r.kind)?" · 会话已关闭":" · 日志已清理"):""}</Text></VStack><Spacer/><Text font="caption" foregroundStyle="secondaryLabel">{auditTime(new Date(r.created).toISOString())}</Text><Image systemName="chevron.right" font="caption" foregroundStyle="secondaryLabel"/></HStack></Button>)}</Section>
 <Section><Text font="caption" foregroundStyle="secondaryLabel">{"运行版本 "+BUILD+" · 审批协议 v"+REQUEST_PROTOCOL}</Text><Text font="caption" foregroundStyle="secondaryLabel">请求不会自动执行。批准后台任务后，调用方只能管理该任务；撤销主机授权会撤销远程查询与控制权限。</Text></Section>
 </List></NavigationStack>
}

function Main(){
 const dismiss=Navigation.useDismiss();const [hosts,SH]=useState(load());const [refresh,RF]=useState(0);const [adbError,SAE]=useState("")
 function update(h:Host){const a=load();const next=a.some(x=>x.id===h.id)?a.map(x=>x.id===h.id?h:x):[...a,h];save(next);SH(next);RF(v=>v+1)}
 function remove(id:string){const all=load();const target=all.find(h=>h.id===id);if(!target)return;if(hostResourceBlockers(id).length)throw Error("请先在「审批与任务」关闭终端并清理后台任务");const off=all.map(h=>h.id===id?{...h,mode:"off" as const}:h);save(off);SH(off);if(Keychain.get(credentialKey(target))!=null&&!Keychain.remove(credentialKey(target)))throw Error("credential remove failed");const remaining=off.filter(h=>h.id!==id);save(remaining);try{Storage.set(directoryKey(id),"/")}catch{}SH(remaining);RF(v=>v+1)}
 const routeLock=useRef(false)
 const [screen,screenSet]=useState("home"),[retained,setRetained]=useState<Host[]>([]),[adbModule,setAdbModule]=useState<typeof import("./adb_page")|null>(null)
 function returnSSH(h:Host,keep:boolean){screenSet("home");if(!keep)setRetained(prev=>prev.filter(x=>x.id!==h.id));refreshAll()}
 async function editFailedSSH(h:Host){if(routeLock.current)return;routeLock.current=true;returnSSH(h,false);let changed:Host|undefined;try{const current=load().find(x=>x.id===h.id);if(current)await Navigation.present({element:<EditHost initial={current} onSave={v=>{update(v);changed=v}}/>})}finally{routeLock.current=false;refreshAll()}if(changed)await show(changed,"terminal")}
 async function openAdb(){if(routeLock.current)return;routeLock.current=true;SAE("");try{if(!adbModule)setAdbModule(await import("./adb_page"));screenSet("adb")}catch{SAE("ADB 无法打开，请确认 Scripting 支持本地 TCP 接口。")}finally{routeLock.current=false;refreshAll()}}
 async function openRequests(){if(routeLock.current)return;routeLock.current=true;try{await Navigation.present({element:<RequestPage/>,modalPresentationStyle:"fullScreen"})}finally{routeLock.current=false;refreshAll()}}
 function refreshAll(){SH(load());RF(v=>v+1)}
 useEffect(()=>uiVisibility.subscribe(hidden=>{if(!hidden)refreshAll()}),[])
 async function show(h:Host,route:"terminal"|"files"|"settings"){
  if(routeLock.current)return;routeLock.current=true
  try{SAE("");const latest=load().find(x=>x.id===h.id);if(!latest)return
   if(route==="terminal"){setRetained(prev=>prev.some(x=>x.id===latest.id)?prev:[...prev,latest]);screenSet("ssh:"+latest.id)}
   else if(route==="files")await Navigation.present({element:<FilePage h={latest}/>})
   else if(retained.some(x=>x.id===latest.id))SAE("请先进入该终端并断开会话，再编辑主机。")
   else await Navigation.present({element:<HostPage initial={latest} onUpdate={update} onDelete={remove}/>})
  }finally{routeLock.current=false;refreshAll()}
 }
 async function add(){
  if(routeLock.current)return;routeLock.current=true;let added:Host|undefined
  try{await Navigation.present({element:<EditHost onSave={h=>{update(h);added=h}}/>})}finally{routeLock.current=false;refreshAll()}
  if(added)await show(added,"terminal")
 }
 return <ZStack><VStack spacing={0} frame={{maxWidth:"infinity",maxHeight:"infinity"}} opacity={screen==="home"?1:0} disabled={screen!=="home"} accessibilityHidden={screen!=="home"} zIndex={screen==="home"?1:0}><NavigationStack><VStack preferredColorScheme="dark" spacing={0} navigationBarTitleDisplayMode="inline" toolbar={{topBarLeading:<Button title="关闭" action={dismiss}/>,confirmationAction:canMinimize()?<Button title="后台" action={async()=>{hideKeyboardSafely();if(!await minimizeUI())SAE("最小化未执行")}}/>:undefined}}><HStack alignment="center" padding={{horizontal:20,top:6,bottom:8}}><Text font="largeTitle" fontWeight="bold" frame={{height:44,alignment:"center"}}>终端</Text><Spacer/><Button buttonStyle="plain" action={add}><Image systemName="plus" font={30} fontWeight="medium" foregroundStyle="systemBlue" frame={{width:44,height:44,alignment:"center"}}/></Button></HStack><List onAppear={()=>{SH(load());RF(v=>v+1)}}>
 {adbError?<Section><Text font="caption" foregroundStyle="systemOrange">{adbError}</Text></Section>:null}<Section title={"主机 · "+hosts.length+"  /  已授权 "+hosts.filter(h=>h.mode!=="off").length}>{hosts.length===0?<VStack spacing={10} padding={16}><Image systemName="terminal" font={32} foregroundStyle="secondaryLabel"/><Text font="headline">添加 SSH 主机</Text><Text font="caption" foregroundStyle="secondaryLabel">连接服务器、执行命令和管理远程访问。</Text></VStack>:hosts.map(h=><HostQuickRow key={h.id} h={h} onOpen={route=>show(h,route)}/>)}</Section>
 <Section title="ADB"><Button buttonStyle="plain" action={openAdb}><HStack spacing={10}><Image systemName="tv" foregroundStyle="systemBlue"/><VStack alignment="leading" spacing={3}><Text font="headline">ADB 设备</Text><Text font="caption" foregroundStyle="secondaryLabel">Android 手机、电视 · 局域网直连</Text></VStack><Spacer/><Image systemName="chevron.right" font="caption" foregroundStyle="secondaryLabel"/></HStack></Button></Section>
 <Section title="远程请求"><Button buttonStyle="plain" action={openRequests}><HStack spacing={10}><Image systemName="lock.shield" foregroundStyle="systemBlue"/><Text font="headline">审批与任务</Text><Spacer/><Text font="caption" foregroundStyle="secondaryLabel">{requestRows().filter(r=>r.state==="pending"&&Date.now()<r.expires).length+" 待批准"}</Text><Image systemName="chevron.right" font="caption" foregroundStyle="secondaryLabel"/></HStack></Button></Section>
 <Section title="最近活动"><AuditRows key={String(refresh)} hosts={hosts}/><Button title="刷新记录" systemImage="arrow.clockwise" action={()=>{SH(load());RF(v=>v+1)}}/></Section><Section><Text font="caption" foregroundStyle="secondaryLabel">{"运行版本 "+BUILD+" · 审批协议 v"+REQUEST_PROTOCOL}</Text></Section>
 </List></VStack></NavigationStack></VStack>
 {retained.map(h=><VStack key={h.id} spacing={0} frame={{maxWidth:"infinity",maxHeight:"infinity"}} opacity={screen==="ssh:"+h.id?1:0} disabled={screen!=="ssh:"+h.id} accessibilityHidden={screen!=="ssh:"+h.id} zIndex={screen==="ssh:"+h.id?1:0}><PTYPage h={h} onReturn={keep=>returnSSH(h,keep)} onEdit={editFailedSSH}/></VStack>)}
 {adbModule?<VStack spacing={0} frame={{maxWidth:"infinity",maxHeight:"infinity"}} opacity={screen==="adb"?1:0} disabled={screen!=="adb"} accessibilityHidden={screen!=="adb"} zIndex={screen==="adb"?1:0}><adbModule.AdbDevices onReturn={()=>screenSet("home")}/></VStack>:null}
 </ZStack>
}
function Approve({host,cmd,run,onStart,onResult}:{host:Host,cmd:string,run:()=>Promise<any>,onStart:()=>void,onResult:(result:any)=>void}){
 const dismiss=Navigation.useDismiss()
 const [state,SS]=useState<"ready"|"running"|"done">("ready")
 const [message,SM]=useState("")
 const gate=useRef(false)
 function finish(result:any){onResult(result);dismiss()}
 async function accept(){
  if(gate.current)return;gate.current=true
  const latest=load().find(x=>x.id===host.id)
  if(!latest||latest.mode!=="approve"||!sameHost(latest,host)){finish({ok:false,error:"授权配置已改变"});return}
  onStart();SS("running")
  let result:any
  try{result=await run()}catch{result={ok:false,error:"远程操作失败"}}
  onResult(result);SM(result?.ok?"执行完成，正在返回结果":"操作结束，正在返回结果");SS("done")
  await new Promise<void>(resolve=>setTimeout(resolve,350))
  finish(result)
 }
 function deny(){if(gate.current)return;gate.current=true;finish({ok:false,error:"用户拒绝操作"})}
 return <NavigationStack><VStack preferredColorScheme="dark" navigationTitle="操作确认" navigationBarTitleDisplayMode="inline" spacing={0}>
 <List><Section><HostSummary h={host}/><Text font="caption" foregroundStyle="secondaryLabel">远程 SSH / SFTP 请求</Text></Section><Section title="请求内容"><OutputText value={cmd}/></Section></List>
 <VStack alignment="leading" spacing={12} padding={16} background="secondarySystemBackground">{state==="ready"?<><Text font="caption" foregroundStyle="secondaryLabel">核对目标及完整操作内容。本次授权仅对当前请求有效。</Text><HStack spacing={12}><Button title="拒绝" buttonStyle="bordered" action={deny}/><Spacer/><Button title="允许本次操作" buttonStyle="borderedProminent" action={accept}/></HStack></>:<HStack spacing={12}>{state==="running"?<ProgressView/>:<Image systemName="checkmark.circle" foregroundStyle="secondaryLabel"/>}<VStack alignment="leading" spacing={4}><Text font="headline">{state==="running"?"正在执行":message}</Text><Text font="caption" foregroundStyle="secondaryLabel">结果将返回调用方。</Text></VStack></HStack>}</VStack>
 </VStack></NavigationStack>
}
async function main(){
 const q=Script.queryParameters??{}
 if(!q.op){const dispose=installUILifecycle();try{await Navigation.present({element:<Main/>,modalPresentationStyle:"fullScreen",...(canMinimize()?{swipeBackBehavior:"minimize" as const}:{})})}finally{dispose()}return}
 if(q.op==="lifecycle_ui_test")return lifecycleSelfTest()
 if(q.op==="terminal_queue_test")return await inputQueueSelfTest()
 if(q.op==="ansi_selftest")return await (await import("./ansi_surface")).ansiSelfTest()
 if(q.op==="terminal_text_test")return textTerminalSelfTest()
 if(q.op==="adb_selftest"){try{return await (await import("./adb")).adbSelfTest()}catch(e){return {ok:false,error:String(e).slice(0,250)}}}
 if(q.op==="adb_recoverytest"){try{return await (await import("./adb")).adbRecoveryTest()}catch(e){return {ok:false,error:String(e).slice(0,250)}}}
 if(q.op==="adb_ui_check"){try{const mod=await import("./adb_page");return {ok:typeof mod.AdbDevices==="function"&&typeof mod.AdbTerminal==="function",lazy_import:true}}catch(e){return {ok:false,error:String(e).slice(0,250)}}}
 if(q.op==="retentioncheck"){
 const h:Host={id:"fixture_"+nonce(),name:"fixture",host:"localhost",port:22,user:"u",key:"",auth:"password",mode:"approve"},now=Date.now(),id=nonce()+nonce(),checks:any[]=[]
 const test=(name:string,ok:boolean)=>checks.push({name,ok:!!ok})
 const base:TerminalRequest={id,host:h,kind:"exec",params:{},state:"done",created:now,expires:now+REQUEST_TTL,updated:now,approvedAt:now,protocol:3,result:{ok:true}}
 try{
  test("completed_eligible",recordCanClear(base))
  test("known_failure_eligible",recordCanClear({...base,result:{ok:false,remote_state_unknown:false}}))
  const unknown={...base,result:{ok:false,remote_state_unknown:true}}
  putRequest(unknown);test("unknown_retained",!recordCanClear(unknown)&&!forgetRequest(unknown)&&!!getRequest(id))
  test("unknown_local_ack",canForgetUncertain(unknown)&&forgetUncertain(unknown)&&!getRequest(id))
  test("staging_retained",!recordCanClear({...base,result:{ok:false,staging_may_remain:true}}))
  test("residual_retained",!recordCanClear({...base,kind:"acceptance",result:{ok:false,residual_jobs:[id]}}))
  test("checkpoint_retained",!recordCanClear({...base,kind:"acceptance",progress:{phase:"pending",checks:[],directory:null,directory_unknown:true,jobs:[],updated:now}}))
  const live={...base,kind:"pty_start_v2" as const,result:{ok:true,state:"open"}}
  test("active_session_retained",!recordCanClear(live)&&!canForgetUncertain(live))
  const absentRecord:TerminalRequest={...base,kind:"job_start",jobCleaned:true,cleanupEvidence:{creation_fenced:true,process_state_unknown:true}}
  putRequest(absentRecord);const recovered=getRequest(id)!
  test("absent_process_evidence_retained",!recordCanClear(recovered)&&requestStatus(recovered).cleanup_evidence?.creation_fenced===true&&requestStatus(recovered).remote_state_unknown)
  test("absent_evidence_requires_explicit_removal",!forgetRequest(recovered)&&canForgetUncertain(recovered)&&forgetUncertain(recovered))
  test("closed_session_eligible",recordCanClear({...live,jobCleaned:true}))
  const expired:TerminalRequest={...base,state:"pending",approvedAt:undefined,expires:now-1,params:{command:"true"}}
  putRequest(expired);test("expired_clear",forgetRequest(expired)&&!getRequest(id))
  const stale={...base,state:"running" as const,updated:now-190000}
  test("stale_running_retained",!recordCanClear(stale)&&canForgetUncertain(stale))
  const staleJob:TerminalRequest={...stale,kind:"job_start"};const cleaned=cleanedRecord(staleJob,false);putRequest(cleaned);const status=requestStatus(getRequest(id)!);test("stale_cleanup_keeps_unknown",status.state==="unknown"&&status.remote_state_unknown&&status.job_cleaned&&canForgetUncertain(getRequest(id)!));test("stale_cleanup_removable",forgetUncertain(getRequest(id)!)&&!getRequest(id))
  test("active_running_retained",!recordCanClear({...base,state:"running"})&&!canForgetUncertain({...base,state:"running"}))
  putRequest(base);test("confirmed_delete",forgetRequest(base)&&!getRequest(id))
 }finally{Storage.remove(REQUEST_PREFIX+id)}
 return {ok:checks.every(x=>x.ok),checks,passed:checks.filter(x=>x.ok).length}
 }
 if(q.op==="lifecyclecheck"){
 const h:Host={id:"fixture_"+nonce(),name:"fixture",host:"localhost",port:22,user:"u",key:"",auth:"password",mode:"approve"},now=Date.now(),id=nonce()+nonce(),checks:any[]=[]
 const test=(name:string,ok:boolean)=>checks.push({name,ok:!!ok})
 const base:TerminalRequest={id,host:h,kind:"exec",params:{command:"true"},state:"pending",created:now,expires:now+REQUEST_TTL,updated:now,protocol:3}
 try{
  putRequest(base);test("displayed_request_equal",samePendingRequest(base,getRequest(id)!))
  const changed={...base,params:{command:"false"},updated:now+1};putRequest(changed)
  const result=await runQueued(id,true,base)
  test("changed_command_rejected",!result.ok&&result.error==="请求内容已变化，请重新核对后批准"&&getRequest(id)?.state==="pending")
  test("same_timestamp_content_change",!samePendingRequest(base,{...base,params:{command:"false"}}))
  test("grant_change_rejected",!samePendingRequest(base,{...base,host:{...h,grantVersion:"changed"}}))
  test("kind_change_rejected",!samePendingRequest(base,{...base,kind:"exec_stream"}))
  test("equivalent_parameter_order",samePendingRequest({...base,params:{command:"true",timeout:"5"}},{...base,params:{timeout:"5",command:"true"}}))
  const job:TerminalRequest={...base,kind:"job_start",state:"done",params:{},approvedAt:now,result:{ok:true}}
  const pty:TerminalRequest={...job,id:nonce()+nonce(),kind:"pty_start_v2"}
  test("retain_open_job",resourceRetained(job)&&!forgetRequest(job))
  test("retain_open_pty",resourceRetained(pty)&&!forgetRequest(pty))
  test("host_blockers",hostResourceBlockers(h.id,[base,job,pty,{...job,host:{...h,id:"other"}}]).length===2)
  test("closed_resources_not_blocked",hostResourceBlockers(h.id,[{...job,jobCleaned:true},{...pty,jobCleaned:true}]).length===0)
  test("pending_not_resource",!resourceRetained({...job,approvedAt:undefined,state:"pending"}))
  test("running_resource_retained",resourceRetained({...job,state:"running"}))
  test("closed_or_never_started_released",!resourceRetained({...job,jobCleaned:true,result:{ok:false,dispatched:false}}))
 }finally{Storage.remove(REQUEST_PREFIX+id)}
 return {ok:checks.every(x=>x.ok),checks,passed:checks.filter(x=>x.ok).length}
 }
 if(q.op==="snapshotcheck"){const a="a".repeat(64);const checks=[{name:"digest_format",ok:snapshotTag(a)===a&&snapshotTag("A".repeat(64))===null&&snapshotTag("x")===null},{name:"credential_reason",ok:ptyFailureReason(Error("未配置本机凭据"),"connect",false)==="credential_unavailable"},{name:"network_reason",ok:ptyFailureReason(Error("Connection refused"),"connect",false)==="connection_refused"},{name:"response_reason",ok:ptyFailureReason(Error("invalid response"),"response",false)==="invalid_response"},{name:"timeout_reason",ok:ptyFailureReason(Error("connection"),"execute",true)==="timeout"}];return {ok:checks.every(x=>x.ok),checks}}
 if(q.op==="requestlabeltest"){const checks=requestKinds.map(kind=>({kind,label:requestTitle(kind),ok:!!requestKindLabel[kind]&&requestTitle(kind)!=="其他请求"}));return {ok:checks.every(x=>x.ok)&&requestTitle("unexpected")==="其他请求"&&requestTitle("constructor")==="其他请求",checks,unknown_fallback:requestTitle("unexpected"),prototype_fallback:requestTitle("constructor")}}
 if(q.op==="rendercheck"){
 const h:Host={id:"fixture",name:"Debian",host:"192.0.2.10",port:22,user:"fixture",auth:"password",key:"",mode:"approve"}
 const views=[
  <VStack alignment="leading" spacing={5} padding={12} preferredColorScheme="dark" background="systemBackground" frame={{width:360,height:180}}>{(["pty_start","pty_input","pty_start_v2","pty_input_v2"] as RequestKind[]).map(k=><HStack key={k}><Text font="headline">{requestTitle(k)+" · "+h.name}</Text><Spacer/><Text font="caption" foregroundStyle="secondaryLabel">已处理</Text></HStack>)}</VStack>,
  <VStack padding={12} background="systemBackground" frame={{width:360,height:140}}><HostQuickRow h={h} onOpen={()=>{}}/></VStack>,
  <VStack spacing={12} padding={16} preferredColorScheme="dark" background="systemBackground" frame={{width:360,height:140}}><HostSummary h={h}/><OutputText value={"Linux debian\nuid=1000(ricci)"}/></VStack>,
  <VStack spacing={12} padding={16} preferredColorScheme="dark" background="systemBackground" frame={{width:360,height:180}}><Field label="主机地址" hint="IP 或主机名" value={h.host} onChanged={()=>{}}/><Picker title="认证方式" pickerStyle="segmented" value={0} onChanged={()=>{}}><Text tag={0}>密码</Text><Text tag={1}>Ed25519</Text></Picker></VStack>,
  <VStack spacing={8} padding={12} preferredColorScheme="dark" background="systemBackground" frame={{width:360,height:180}}><OutputText value={"terminal-probe\nricci"}/><HStack><Button title="Ctrl-C" buttonStyle="bordered" action={()=>{}}/><Button title="Ctrl-D" buttonStyle="bordered" action={()=>{}}/><Spacer/><Button title="发送" buttonStyle="borderedProminent" action={()=>{}}/></HStack></VStack>
 ];const controlProps={ready:true,hasOutput:true,canPrevious:true,canNext:true,lines:3,write:()=>{},arrow:()=>{},copy:()=>{},clear:()=>{},history:()=>{}};views.push(<VStack padding={12} background="systemBackground" preferredColorScheme="dark" frame={{width:360,height:100}}><TerminalControls {...controlProps}/></VStack>,<VStack padding={12} background="systemBackground" preferredColorScheme="dark" frame={{width:430,height:100}}><TerminalControls {...controlProps}/></VStack>);views.push(<VStack padding={10} background="#1A1C21" preferredColorScheme="dark" frame={{width:320,height:130}}><TerminalControls {...controlProps}/><TerminalCommandBar ready={true} controller={null} cmd="" onChanged={()=>{}} paste={()=>{}} send={()=>{}}/></VStack>,<VStack padding={10} background="#1A1C21" preferredColorScheme="dark" frame={{width:430,height:130}}><TerminalControls {...controlProps}/><TerminalCommandBar ready={true} controller={null} cmd="echo ok" onChanged={()=>{}} paste={()=>{}} send={()=>{}}/></VStack>);const checks:any[]=[];for(const view of views){try{const image=await ImageRenderer.toPNGData(view);checks.push({ok:!!image,bytes:image?.size??0,...((q.preview==="1"||q.preview==="narrow"&&checks.length>=views.length-2)&&image?{png:image.toBase64String()}:{})})}catch(e){checks.push({ok:false,error:String(e)})}}return {ok:checks.every(x=>x.ok),checks}
 }
 if(q.op==="ptytest"){
 const h:Host={id:"fixture_"+nonce(),name:"fixture",host:"localhost",port:22,user:"u",key:"",auth:"password",mode:"approve"},id=nonce()+nonce(),checks:any[]=[]
 const test=(name:string,ok:boolean)=>checks.push({name,ok:!!ok})
 test("scope_whitelist",requestParams("pty_start",{scope:"test"})?.scope==="test"&&requestParams("pty_start",{scope:"unexpected"})===null)
 test("line_text",ptyParams({session_id:id,mode:"line",text:"printf '%s' '中文; -t other'"})?.mode==="line")
 test("invalid_target",ptyParams({session_id:"../../tmp",mode:"line",text:"id"})===null)
 test("reject_control",ptyParams({session_id:id,mode:"text",text:"a\nb"})===null&&ptyParams({session_id:id,mode:"text",text:"a\u001b"})===null&&ptyParams({session_id:id,mode:"text",text:"a\u202e"})===null)
 test("keys",ptyParams({session_id:id,mode:"key",text:"C-c"})!==null&&ptyParams({session_id:id,mode:"key",text:"kill-server"})===null)
 test("bounded_utf8",ptyParams({session_id:id,mode:"text",text:"中".repeat(1366)})===null&&ptyParams({session_id:id,mode:"text",text:"x".repeat(4096)})!==null)
 const now=Date.now(),record:TerminalRequest={id,host:h,kind:"pty_start",params:{},state:"done",created:now,updated:now,expires:now+REQUEST_TTL,approvedAt:now,protocol:3,result:{ok:true,state:"open"}}
 try{putRequest(record);test("ungranted_session_denied",ptyRecord(id,h.id,true)===null&&!(await ptyAction(record,"close")).ok);test("session_record_retained",!forgetRequest(record));putRequest({...record,jobCleaned:true});test("closed_session_forget",forgetRequest(getRequest(id)!))}finally{Storage.remove(REQUEST_PREFIX+id)}
 function fake(failure:string){
  let open=false,step=0,phase="",bad=false,calls=0
  const op=async(_h:Host,kind:"start"|"read"|"input"|"close",sid:string,args:string[]=[]):Promise<any>=>{
   if(sid!==id){bad=true;return {ok:false}}
   calls++
   if(kind==="start"){open=true;return {ok:true,state:"open"}}
   if(kind==="close"){if(failure==="close")return {ok:false};open=false;return {ok:true,state:"closed",endpoint_absent:true}}
   if(kind==="read"){if(!open)return {ok:true,state:"closed"};const value=phase==="persist"?"\nPERSIST_ok_"+id+"\n/tmp\n":phase==="after"?"\nAFTER_ok_"+id+"\n":"";return {ok:true,state:"open",snapshot:true,base64:Data.fromString(value)!.toBase64String()}}
   const input=Data.fromBase64String(args[2])?.toDecodedString("utf8")
   const expected=[["text","cd /tmp; TERMINAL_PTY_TEST=ok_"+id+"; export TERMINAL_PTY_TEST"],["key","Enter"],["line","printf '\\nPERSIST_%s\\n' \"$TERMINAL_PTY_TEST\"; pwd"],["line","sleep 20"],["key","C-c"],["line","printf '\\nAFTER_%s\\n' \"$TERMINAL_PTY_TEST\""]]
   const e=expected[step];if(!open||!e||!validRequestId(args[0])||e[0]!==args[1]||e[1]!==input){bad=true;return {ok:false}}
   step++;if(failure==="input"&&step===3)return {ok:false};if(step===3)phase="persist";if(step===6)phase="after";return {ok:true,input_delivered:true}
  };return {op,inspect:()=>({open,step,bad,calls})}
 }
 for(const f of ["none","input","close"]){const x=fake(f);const res=await ptyAcceptance(h,id,x.op,async()=>{});const z=x.inspect();test("fixture_"+f,!z.bad&&(f==="none"?res.ok&&res.passed===9&&z.step===6&&!z.open:f==="input"?!res.ok&&res.session_closed&&!z.open:!res.ok&&!res.session_closed&&z.open))}
 test("idle_timeout_bounds",requestParams("pty_start_v2",{})?.idle_seconds==="0"&&requestParams("pty_start_v2",{idle_seconds:"300"})?.idle_seconds==="300"&&requestParams("pty_start_v2",{idle_seconds:"86400"})?.idle_seconds==="86400"&&requestParams("pty_start_v2",{idle_seconds:"299"})===null&&requestParams("pty_start_v2",{idle_seconds:"86401"})===null)
 test("idle_scope_compat",requestParams("pty_start_v2",{scope:"idle_test"})?.scope==="idle_test"&&requestParams("pty_start",{scope:"idle_test"})===null&&requestParams("pty_start",{idle_seconds:"300"})===null)
 for(const fault of ["none","replay","not_reclaimed","close"]){
  let open=false,first="",delivered=0,waited=false,closedByCommand=false,wrong=false
  const transport=async(_h:Host,op:"start"|"read"|"inspect"|"input"|"close",sid:string,args:string[]=[]):Promise<any>=>{
   if(sid!==id){wrong=true;return {ok:false}}
   if(op==="start"){if(args[0]!=="5")wrong=true;open=true;return {ok:true,state:"open",idle_seconds:5}}
   if(op==="input"){if(!open||args[1]!=="line"||!validRequestId(args[0])){wrong=true;return {ok:false}}if(first===args[0]){if(fault==="replay"){delivered++;return {ok:true,input_delivered:true}}return {ok:false,duplicate:true}}if(first){wrong=true;return {ok:false}}first=args[0];delivered++;return {ok:true,input_delivered:true}}
   if(op==="read"){return {ok:open,state:open?"open":"closed",snapshot:true,base64:Data.fromString(("IDLE_OK_"+id+"\n").repeat(delivered))!.toBase64String()}}
   if(op==="inspect"){if(!waited)wrong=true;return {ok:true,state:open?"open":"closed",endpoint_absent:!open}}
   closedByCommand=true;if(fault==="close")return {ok:false};open=false;return {ok:true,state:"closed",endpoint_absent:true}
  }
  const res=await ptyIdleAcceptance(h,id,transport,async ms=>{if(ms===7500){waited=true;if(fault==="none")open=false}})
  test("idle_fixture_"+fault,!wrong&&(fault==="none"?res.ok&&res.passed===5&&!open&&!closedByCommand&&delivered===1:fault==="close"?!res.ok&&!res.session_closed&&open&&closedByCommand:!res.ok&&res.session_closed&&!open&&closedByCommand))
 }
 test("embedded_source",PTY_SOURCE.length===13472&&PTY_SOURCE.includes('def locked_root():')&&PTY_SOURCE.includes('capture-pane'))
 return {ok:checks.every(x=>x.ok),checks,passed:checks.filter(x=>x.ok).length}
 }
 if(q.op==="protocoltest"){
 const h:Host={id:"fixture_"+nonce(),name:"fixture",host:"localhost",port:22,user:"u",key:"",auth:"password",mode:"approve"}
 const id=nonce()+nonce(),oldId=nonce()+nonce(),v2Id=nonce()+nonce(),now=Date.now(),checks:any[]=[]
 const test=(name:string,ok:boolean)=>checks.push({name,ok:!!ok})
 const base:TerminalRequest={id,host:h,kind:"acceptance",params:{scope:"cancel"},state:"pending",created:now,expires:now+REQUEST_TTL,updated:now,protocol:3}
 try{
  putRequest(base)
  test("v3_namespace",Storage.get(LEGACY_REQUEST_PREFIX+id)==null&&Storage.get(V2_REQUEST_PREFIX+id)==null&&getRequest(id)?.protocol===3)
  test("v3_scope",getRequest(id)?.params.scope==="cancel")
  const checkpoint:AcceptanceProgress={phase:"fixture",checks:[{name:"fixture",ok:true}],directory:null,directory_unknown:false,jobs:[id],updated:now}
  putRequest({...base,state:"running",params:{},approvedAt:now,executorVersion:BUILD,approvedScope:"cancel",progress:checkpoint})
  const state=requestStatus(getRequest(id)!)
  test("executor_and_checkpoint",state.executor_version===BUILD&&state.approved_scope==="cancel"&&state.protocol===3&&state.progress?.jobs[0]===id&&state.progress?.checks[0]?.ok===true)
  putRequest(base)
  const old:TerminalRequest={...base,id:oldId,protocol:undefined,params:{}}
  delete old.protocol
  putRequest(old)
  test("legacy_read",getRequest(oldId)?.protocol===undefined&&getRequest(oldId)?.id===oldId)
  const v2:TerminalRequest={...base,id:v2Id,protocol:2}
  putRequest(v2)
  test("v2_read",getRequest(v2Id)?.protocol===2&&requestKey(v2)===V2_REQUEST_PREFIX+v2Id)
  test("all_visible",[id,oldId,v2Id].every(i=>allRequests(false).some(x=>x.id===i)))
  const rejected=await runQueued(v2Id,true,v2)
  test("old_pending_blocked",!rejected.ok&&String(rejected.error).includes("旧版审批")&&getRequest(v2Id)?.state==="pending")
  const denied=await runQueued(v2Id,false,v2)
  test("old_pending_deny_allowed",denied.ok&&getRequest(v2Id)?.state==="denied")
  test("v2_history_remove",forgetRequest(getRequest(v2Id)!)&&getRequest(v2Id)===null)
  let conflict=false;try{putRequest({...base,id:oldId})}catch{conflict=true}
  test("protocol_conflict_rejected",conflict&&getRequest(oldId)?.protocol===undefined)
  test("v3_delete",removeRequest(base)&&Storage.get(REQUEST_PREFIX+id)==null)
  test("legacy_delete",removeRequest(old)&&Storage.get(LEGACY_REQUEST_PREFIX+oldId)==null)
 }finally{for(const i of [id,oldId,v2Id])for(const n of REQUEST_NAMESPACES)Storage.remove(n.prefix+i)}
 return {ok:checks.every(x=>x.ok),checks}
 }
 if(q.op==="acceptancetest")return acceptanceTest()
 if(q.op==="requestlistcheck"){const rows=allRequests(false);return {ok:true,stored:rows.length,pending:rows.filter(r=>r.state==="pending"&&Date.now()<r.expires).length}}
 if(q.op==="status")return {ok:true,version:BUILD,request_protocol:REQUEST_PROTOCOL,ssh:typeof SSHClient!=="undefined",keychain:typeof Keychain!=="undefined",shell:typeof Shell!=="undefined",python:typeof Python!=="undefined",host_count:load().length,diagnostics:Object.keys(diagnostics)}
 if(q.op==="selftest"){const h:Host={name:"Debian",host:"192.0.2.10",port:22,user:"u",key:"",id:"x",auth:"password",mode:"off"};const checks=[quote("a'b")==="'a'\\''b'",!allowed("toString"),allowed("uptime"),!valid({...h,name:""}),normalizeHost("http ://192.0.2.10")==="192.0.2.10",normalizeHost("ssh://debian/")==="debian",normalizeHost("192.0.2.10")==="192.0.2.10",valid(h),valid({...h,key:"ssh-ed25519 AAAA"}),!valid({...h,key:"invalid"}),!valid({...h,key:"ssh-ed25519 AAAA;evil"})];checks.push(validPath("/etc/hostname"),!validPath("relative"),!validPath("/a\n"),intParam("24577",1,1,24576)===null,fileRequest({op:"sftp_read",path:"/a",offset:"10",length:"5"})?.offset===10,fileRequest({op:"sftp_write",path:"/a",base64:"YQ=="})===null,fileRequest({op:"sftp_write",path:"/a",base64:"YQ==",overwrite:"yes"})?.length===1);checks.push(sameConnection(h,{...h,name:"Renamed"}),!sameConnection(h,{...h,port:23}),editedMode({...h,mode:"approve"},{...h,name:"Renamed"},"")==="approve",editedMode({...h,mode:"off"},h,"")==="off",editedMode({...h,mode:"approve"},h,"changed")==="off",editedMode({...h,mode:"approve"},{...h,key:"ssh-ed25519 AAAA"},"")==="off",editedMode(undefined,h,"")==="off",parentPath("/var/log")==="/var",parentPath("/")==="/",childPath("/","etc")==="/etc",childPath("/var","../etc")===null,childPath("/","..")===null);const d1=decodePTY([],[0xe4,0xb8]),d2=decodePTY(d1.tail,[0xad,0x41]),d3=decodePTY([],[0xf0,0x9f,0x98]),d4=decodePTY(d3.tail,[0x80]);checks.push(d1.text===""&&d1.tail.length===2,d2.text==="中A"&&d2.tail.length===0,d3.text===""&&d3.tail.length===3,d4.text==="😀"&&d4.tail.length===0,decodePTY([],[]).text==="",decodePTY([],[65,66]).text==="AB",isStoredHost(h),!isStoredHost({...h,mode:"unknown"}),!isStoredHost({...h,credentialVersion:"/bad"}),credentialKey(h)===keyFor(h.id),credentialKey({...h,credentialVersion:"v2"})!==credentialKey(h),sameHost(h,{...h}),!sameHost(h,{...h,credentialVersion:"v2"}),!sameHost(h,{...h,mode:"approve"}),writablePath("/tmp/a"),!writablePath("/"),!writablePath("/tmp/"),!writablePath("/tmp/../a"),fileRequest({op:"sftp_list",path:"/tmp",offset:"200"})?.offset===200,fileRequest({op:"sftp_list",path:"/tmp",offset:"-1"})===null,fileVersion({size:2,modificationTime:new Date(1000)})==="2:1000",fileVersion({size:2})===null);return {ok:checks.every(Boolean),checks:checks.length,passed:checks.filter(Boolean).length,failed:checks.map((v,i)=>v?null:i+1).filter(v=>v!==null)}}
 if(q.op==="streamtest"){
  const h:Host={id:"fixture",name:"fixture",host:"localhost",port:22,user:"u",key:"",auth:"password",mode:"off"}
  let closed=0;const fake=(mode:string)=>async()=>({close:async()=>{closed++},executeCommandStream:async(cmd:string,cb:any)=>{const tag=cmd.match(/__TERMINAL_STREAM_[a-z0-9]+__/i)?.[0]??"missing";if(mode==="hang")return new Promise<void>(()=>{});if(mode==="fail")throw Error("simulated");cb(Data.fromIntArray([0xe4,0xb8]),false);cb(Data.fromIntArray([0xad]),false);cb(Data.fromRawString("warning")!,true);if(mode!=="missing")cb(Data.fromRawString("\n"+tag+(mode==="nonzero"?"7":"0")+"\n")!,false)}} as unknown as SSHClient)
  const tests:any[]=[]
  const buffer=streamBuffer("TAG");buffer.push(Array.from({length:STREAM_LIMIT+20},()=>65),false);buffer.push([10,84,65],false);buffer.push([71,48,10],false);const capped=buffer.snapshot(true);tests.push({name:"bounded_buffer",ok:capped.truncated&&capped.complete&&capped.exit_code===0&&capped.stdout.length<=STREAM_LIMIT});
  for(const mode of ["ok","nonzero","missing","fail","hang"]){const r=await executeStream(h,"true",80,{},()=>{},fake(mode),false);tests.push({name:mode,ok:mode==="ok"?r.ok&&r.stdout==="中"&&r.stderr==="warning":mode==="nonzero"?!r.ok&&r.exit_code===7&&r.complete:mode==="missing"?!r.complete&&r.remote_state_unknown:mode==="fail"?!r.ok&&r.remote_state_unknown:!r.ok&&r.timed_out&&r.remote_state_unknown})}
  const control:StreamControl={};const pending=executeStream(h,"true",500,control,()=>{},fake("hang"),false);setTimeout(()=>control.cancel?.(),20);const cancelled=await pending;tests.push({name:"cancel",ok:cancelled.cancelled&&cancelled.remote_state_unknown});tests.push({name:"close",ok:closed===6});let lateClosed=false,lateDispatched=false;const lateConnect=async()=>{await new Promise<void>(r=>setTimeout(r,70));return {close:async()=>{lateClosed=true},executeCommandStream:async()=>{lateDispatched=true}} as unknown as SSHClient};const c2:StreamControl={};const late=executeStream(h,"true",500,c2,()=>{},lateConnect,false);setTimeout(()=>c2.cancel?.(),10);const early=await late;await new Promise<void>(r=>setTimeout(r,90));tests.push({name:"cancel_before_connect",ok:early.cancelled&&!early.remote_state_unknown&&lateClosed&&!lateDispatched});return {ok:tests.every(t=>t.ok),tests}
 }
 if(q.op==="jobsourcecheck")return {ok:JOB_SOURCE.length===11381&&UPLOAD_SOURCE.length===6446&&JOB_SOURCE.includes("def worker(")&&UPLOAD_SOURCE.includes("def upload("),job_size:JOB_SOURCE.length,job_sha256:JOB_SOURCE_SHA256,upload_size:UPLOAD_SOURCE.length,upload_sha256:UPLOAD_SOURCE_SHA256}
 if(q.op==="queuetest"){
  const h:Host={id:"fixture_"+nonce(),name:"fixture",host:"localhost",port:22,user:"u",key:"",auth:"password",mode:"approve",grantVersion:"test"}
  const ids:string[]=[],checks:any[]=[]
  const test=(name:string,ok:boolean)=>checks.push({name,ok:!!ok})
  function fixture(kind:RequestKind="exec",age=0,state:RequestState="pending"){const now=Date.now(),id=nonce()+nonce();ids.push(id);const r:TerminalRequest={id,host:h,kind,params:kind==="job_start"?{command:"true",timeout:"5"}:{command:"true"},state,created:now-age,expires:now-age+REQUEST_TTL,updated:now-age,protocol:3};putRequest(r);return r}
  try{
   test("job_timeout_min",requestParams("job_start",{command:"true",timeout:"5"})?.timeout==="5")
   test("job_timeout_max",requestParams("job_start",{command:"true",timeout:"3600"})?.timeout==="3600")
   test("job_timeout_reject",requestParams("job_start",{command:"true",timeout:"3601"})===null)
   test("upload_create_only",requestParams("sftp_write",{path:"/tmp/a",base64:"YQ==",overwrite:"no"})?.overwrite==="no")
   test("upload_explicit_overwrite",requestParams("sftp_write",{path:"/tmp/a",base64:"YQ=="})===null)
   test("request_id_validation",!validRequestId("../../etc")&&!validRequestId("abc"))
   test("grant_rotation",!sameHost(h,{...h,grantVersion:"new"}))
   const denied=fixture();test("saved_pending",getRequest(denied.id)?.state==="pending")
   const decision=await runQueued(denied.id,false);test("deny_no_execution",decision.ok&&getRequest(denied.id)?.state==="denied"&&Object.keys(getRequest(denied.id)!.params).length===0)
   test("deny_replay_blocked",!(await runQueued(denied.id,true)).ok)
   test("forget_denied",forgetRequest(getRequest(denied.id)!)&&!getRequest(denied.id))
   const stale=fixture("exec",REQUEST_TTL+1000);const expired=await runQueued(stale.id,true);test("expiry_blocks_execution",!expired.ok&&getRequest(stale.id)?.state==="expired")
   const unauthorized=fixture("job_start");const rejected=await runQueued(unauthorized.id,true);test("missing_host_grant_blocks_job",!rejected.ok&&getRequest(unauthorized.id)?.state==="invalid")
   const running=fixture("exec",190000,"running");test("stale_execution_unknown",requestStatus(running).state==="unknown"&&requestStatus(running).remote_state_unknown)
   test("running_forget_blocked",!forgetRequest(running))
   const job=fixture("job_start");const claimed={...job,state:"running" as const,params:{},approvedAt:Date.now()};putRequest(claimed);test("ungranted_job_poll_blocked",!(await jobAction(claimed,"poll")).ok)
   test("uncleaned_job_retained",!forgetRequest({...claimed,state:"done"}))
  }finally{for(const id of ids)Storage.remove(REQUEST_PREFIX+id)}
  test("fixture_cleanup",ids.every(id=>!getRequest(id)))
  return {ok:checks.every(x=>x.ok),checks:checks.length,passed:checks.filter(x=>x.ok).length,tests:checks}
 }
 if(q.op==="hosts")return {ok:true,hosts:load().filter(h=>h.mode!=="off").map(h=>({id:h.id,name:h.name,mode:h.mode}))}
 const h=load().find(x=>x.id===q.id)
 if(!h||!["diagnostic","approve"].includes(h.mode))return {ok:false,error:"主机不存在或远程调用未启用"}
 if(q.op==="queue_submit"||q.op==="job_start"||q.op==="acceptance"||q.op==="pty_start"||q.op==="pty_input"){return enqueue(h,(q.op==="queue_submit"?q.kind:q.op)==="pty_start"?"pty_start_v2":(q.op==="queue_submit"?q.kind:q.op)==="pty_input"?"pty_input_v2":(q.op==="queue_submit"?q.kind:q.op) as RequestKind,q)}
 if(q.op==="pty_read"||q.op==="pty_inspect"||q.op==="pty_close"){const r=ptyRecord(q.session_id,h.id);if(!r)return {ok:false,error:"会话不存在或授权失效"};return ptyAction(r,q.op==="pty_read"?"read":q.op==="pty_inspect"?"inspect":"close",false,q.etag)}
 if(["queue_status","job_poll","job_cancel","job_cleanup","queue_ack"].includes(q.op)){
  const r=getRequest(q.request_id);if(!r||r.host.id!==h.id||!currentGrant(r))return {ok:false,error:"审批记录不存在或授权已失效"}
  if(q.op==="queue_status"){const result=requestStatus(expireRequest(r));if(r.kind==="acceptance"&&r.approvedAt&&q.detail==="1"){const raw=Storage.get(LOG);const events=(Array.isArray(raw)?raw:[]).filter(a=>a.host===r.host.id&&Date.parse(a.time)>=r.approvedAt!&&["acceptance","stream","sftp_write","sftp_read","sftp_list","job:start","job:poll","job:cancel","job:cleanup"].includes(a.kind)).map(a=>({time:a.time,kind:a.kind,ok:a.ok,exit_code:a.exitCode??null}));return {...result,approved_at:new Date(r.approvedAt).toISOString(),activity_since_approval:events.reverse()}}return result}
  if(q.op==="queue_ack")return {ok:forgetRequest(r)}
  const offset=intParam(q.offset,0,0,4194304);if(offset===null)return {ok:false,error:"输出偏移无效"}
  return jobAction(r,q.op==="job_poll"?"poll":q.op==="job_cancel"?"cancel":"cleanup",offset)
 }
 if(q.op==="diagnostic"&&allowed(q.kind))return execute(h,diagnostics[q.kind],"diagnostic:"+q.kind)
 if(q.op==="transport_probe"&&(h.mode==="diagnostic"||h.mode==="approve"))return transportProbe(h)
 if(["sftp_list","sftp_read","sftp_write"].includes(q.op)&&h.mode==="approve"){const req=fileRequest(q);if(!req)return {ok:false,error:"文件参数不合法"};const description=req.op==="sftp_list"?"SFTP 列出目录："+JSON.stringify(req.path)+"，偏移 "+req.offset:req.op==="sftp_read"?"SFTP 读取文件："+JSON.stringify(req.path)+"，偏移 "+req.offset+"，最多 "+req.length+" 字节":("overwrite" in req&&req.overwrite==="no"?"SFTP 仅创建文件：":"SFTP 创建或替换文件：")+JSON.stringify(req.path)+"，"+req.length+" 字节（先暂存校验；能力不足时拒绝替换）";return approveAction(h,description,()=>fileOperation(h,req))}
 if(q.op==="exec_stream"&&h.mode==="approve"&&typeof q.command==="string"&&q.command.trim()&&q.command.length<=8192&&!q.command.includes("\0")){const seconds=intParam(q.timeout,25,5,120);if(seconds===null)return {ok:false,error:"超时范围为 5–120 秒"};return approveAction(h,"流式命令（最长 "+seconds+" 秒）：\n"+q.command,()=>executeStream(h,q.command,seconds*1000,{}))}
 if(q.op==="exec"&&h.mode==="approve"&&typeof q.command==="string"&&q.command.trim()&&q.command.length<=8192&&!q.command.includes("\0")){
  return approveAction(h,q.command,()=>execute(h,q.command,"approved"))
 }
 return {ok:false,error:"操作不受支持或未授权"}
}
main().then(r=>Script.exit(r)).catch(()=>Script.exit({ok:false,error:"终端运行失败"}))
