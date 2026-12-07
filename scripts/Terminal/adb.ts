// ADB over local TCP (legacy Android adbd protocol, not the adb-server protocol).
// Protocol: https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/android14-release/protocol.txt
// Android public-key layout and prehashed PKCS#1 SHA-1 signing follow AOSP android_pubkey and Tango ADB.
// WebCrypto generates the RSA key; only the ADB-specific prehashed operation is performed here.
import { createConnection, createServer, type Socket } from "node:net"

const VERSION=0x01000000, MAX=4096, LOCAL=1, MAX_BUFFER=1024*1024, INPUT_LIMIT=32768
export function validAdbInput(value:string){const size=enc.encode(value).length;return size>0&&size<=INPUT_LIMIT}
const enc=new TextEncoder()
const command=(s:string)=>(s.charCodeAt(0)|(s.charCodeAt(1)<<8)|(s.charCodeAt(2)<<16)|(s.charCodeAt(3)<<24))>>>0
const CNXN=command("CNXN"),AUTH=command("AUTH"),OPEN=command("OPEN"),OKAY=command("OKAY"),WRTE=command("WRTE"),CLSE=command("CLSE"),STLS=command("STLS")
type Frame={cmd:number,a:number,b:number,data:Uint8Array}
export type AdbTarget={id:string,name:string,host:string,port:number}
type AdbKey={n:string,e:string,d:string}
type Callbacks={state:(s:string)=>void,output:(s:string)=>void,closed:(reason:string)=>void}
const keyName=(id:string)=>"terminal.adb.key.v1."+id
const keyMarker=(id:string)=>"terminal.adb.key.used.v1."+id
function concat(a:Uint8Array,b:Uint8Array){const c=new Uint8Array(a.length+b.length);c.set(a);c.set(b,a.length);return c}
// Some Scripting runtimes do not correctly carry UTF-8 fragments in TextDecoder.
function decodeTerminalUtf8(tail:Uint8Array,chunk:Uint8Array){
 const a=concat(tail,chunk);let p=0,text=""
 while(p<a.length){const b=a[p];if(b<128){text+=String.fromCharCode(b);p++;continue}
  const n=b>=0xc2&&b<=0xdf?2:b>=0xe0&&b<=0xef?3:b>=0xf0&&b<=0xf4?4:0
  if(!n){text+="\ufffd";p++;continue}
  let valid=true;const available=Math.min(n,a.length-p)
  for(let i=1;i<available;i++){const c=a[p+i];if(c<0x80||c>0xbf||(i===1&&((b===0xe0&&c<0xa0)||(b===0xed&&c>=0xa0)||(b===0xf0&&c<0x90)||(b===0xf4&&c>=0x90)))){valid=false;break}}
  if(!valid){text+="\ufffd";p++;continue}
  if(available<n)break
  let code=b&((1<<(7-n))-1);for(let i=1;i<n;i++)code=(code<<6)|(a[p+i]&63)
  text+=String.fromCodePoint(code);p+=n
 }
 return {text,tail:a.slice(p)}
}
function checksum(a:Uint8Array){let x=0;for(const b of a)x=(x+b)>>>0;return x}
function frame(cmd:number,a=0,b=0,data:Uint8Array=new Uint8Array(0)){if(data.length>MAX)throw Error("ADB payload too large");const out=new Uint8Array(24+data.length),v=new DataView(out.buffer);[cmd,a,b,data.length,checksum(data),(cmd^0xffffffff)>>>0].forEach((n,i)=>v.setUint32(i*4,n>>>0,true));out.set(data,24);return out}
class FrameReader{
 private bytes=new Uint8Array(0)
 push(chunk:Uint8Array,consume:(f:Frame)=>void){
  if(this.bytes.length+chunk.length>MAX_BUFFER)throw Error("ADB 接收缓冲区超限")
  this.bytes=concat(this.bytes,chunk)
  let p=0
  while(this.bytes.length-p>=24){const v=new DataView(this.bytes.buffer,this.bytes.byteOffset+p,24),cmd=v.getUint32(0,true),a=v.getUint32(4,true),b=v.getUint32(8,true),len=v.getUint32(12,true),sum=v.getUint32(16,true)
   if(v.getUint32(20,true)!==((cmd^0xffffffff)>>>0)||len>MAX)throw Error("无效 ADB 数据帧")
   if(this.bytes.length-p<24+len)break
   const data=this.bytes.slice(p+24,p+24+len)
   if(checksum(data)!==sum)throw Error("ADB 校验和错误")
   p+=24+len;consume({cmd,a,b,data})
  }
  this.bytes=this.bytes.slice(p)
 }
}
function bigint(bytes:Uint8Array){let n=0n;for(const b of bytes)n=(n<<8n)|BigInt(b);return n}
function bigBytes(n:bigint,size:number,little=false){if(n<0n)throw Error("negative integer");const a=new Uint8Array(size);for(let i=0;i<size;i++){a[little?i:size-1-i]=Number(n&255n);n>>=8n}if(n!==0n)throw Error("RSA integer overflow");return a}
function decode64(s:string){if(!/^[A-Za-z0-9_-]+$/.test(s))throw Error("invalid RSA key");const a=s.replace(/-/g,"+").replace(/_/g,"/");const d=Data.fromBase64String(a+"=".repeat((4-a.length%4)%4));if(!d)throw Error("invalid RSA key");return new Uint8Array(d.toIntArray())}
function base64(a:Uint8Array){return Data.fromIntArray(Array.from(a)).toBase64String()}
function mod(a:bigint,n:bigint){return (a%n+n)%n}
function modPow(x:bigint,e:bigint,n:bigint){let y=1n;x=mod(x,n);for(;e>0n;e>>=1n){if(e&1n)y=y*x%n;x=x*x%n}return y}
function inverse(a:bigint,n:bigint){let x=mod(a,n),y=n,u=1n,v=0n;while(y){const q=x/y;[x,y]=[y,x-q*y];[u,v]=[v,u-q*v]}if(x!==1n)throw Error("not invertible");return mod(u,n)}
function keyNumbers(k:AdbKey){const n=bigint(decode64(k.n)),e=bigint(decode64(k.e)),d=bigint(decode64(k.d));if(n<(1n<<2047n)||n>=(1n<<2048n)||!(n&1n)||e!==65537n||d<=1n||d>=n)throw Error("invalid ADB RSA key");return {n,e,d}}
function publicKey(k:AdbKey){const {n,e}=keyNumbers(k),out=new Uint8Array(524),v=new DataView(out.buffer);v.setUint32(0,64,true);v.setUint32(4,Number(mod(-inverse(n,1n<<32n),1n<<32n)),true);out.set(bigBytes(n,256,true),8);out.set(bigBytes((1n<<4096n)%n,256,true),264);v.setUint32(520,Number(e),true);return out}
function signToken(k:AdbKey,token:Uint8Array){
 if(token.length!==20)throw Error("invalid ADB challenge")
 const {n,e,d}=keyNumbers(k),info=new Uint8Array([0x30,0x21,0x30,0x09,0x06,0x05,0x2b,0x0e,0x03,0x02,0x1a,0x05,0x00,0x04,0x14])
 const block=new Uint8Array(256).fill(255);block[0]=0;block[1]=1;const at=block.length-info.length-token.length-1;block[at]=0;block.set(info,at+1);block.set(token,at+1+info.length)
 // PKCS#1 v1.5 on an already hashed token. SubtleCrypto.sign would hash it again.
 // Blind the private exponentiation with a fresh random invertible factor and verify the result.
 const m=bigint(block);for(let i=0;i<16;i++){const random=new Uint8Array(256);crypto.getRandomValues(random);const r=bigint(random)%n;if(r<=1n)continue;let ri:bigint;try{ri=inverse(r,n)}catch{continue}
  const s=mod(modPow(m*modPow(r,e,n)%n,d,n)*ri,n);if(modPow(s,e,n)!==m)throw Error("RSA signature verification failed");return bigBytes(s,256)
 }throw Error("RSA blinding failed")
}
async function generateKey():Promise<AdbKey>{
 const pair:unknown=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"])
 if(!pair||typeof pair!=="object"||!("privateKey" in pair)||!("publicKey" in pair)||!pair.privateKey||!pair.publicKey)throw Error("RSA 密钥对生成失败")
 const privateKey=pair.privateKey as CryptoKey
 const jwk=await crypto.subtle.exportKey("jwk",privateKey);if(!jwk.n||!jwk.e||!jwk.d)throw Error("RSA 密钥生成失败");const k={n:jwk.n,e:jwk.e,d:jwk.d};keyNumbers(k);return k
}
function markKey(id:string){if(Storage.get(keyMarker(id))!==true&&(!Storage.set(keyMarker(id),true)||Storage.get(keyMarker(id))!==true))throw Error("ADB 密钥状态保存失败")}
function readKey(id:string){
 const name=keyName(id),raw=Keychain.get(name)
 if(raw!==null&&raw!==undefined){const k=JSON.parse(raw) as AdbKey;keyNumbers(k);markKey(id);return k}
 if(Storage.get(keyMarker(id))===true||Keychain.contains(name))throw Error("已有 ADB 密钥暂不可读取，请解锁手机；不会自动替换密钥")
 return null
}
async function storedKey(id:string,alive:()=>boolean){
 if(!/^[A-Za-z0-9_-]{1,80}$/.test(id))throw Error("invalid device ID")
 const old=readKey(id);if(old)return old
 const k=await generateKey();if(!alive())throw Error("连接已取消")
 const existing=readKey(id);if(existing)return existing
 // Reserve the ID before saving so uncertain writes never silently rotate its key.
 markKey(id)
 const value=JSON.stringify(k);if(!Keychain.set(keyName(id),value,{accessibility:"unlocked_this_device",synchronizable:false})||Keychain.get(keyName(id))!==value)throw Error("ADB 密钥保存未确认，请解锁后重试；若仍不可用，可明确移除设备后重新配对")
 return k
}
export function removeAdbKey(id:string){
 const name=keyName(id)
 if(!Keychain.remove(name)||Keychain.contains(name))throw Error("ADB 密钥删除失败")
 Storage.remove(keyMarker(id));if(Storage.get(keyMarker(id))!=null)throw Error("ADB 密钥状态删除失败")
}
export function validAdbTarget(h:unknown):h is AdbTarget{const x=h as AdbTarget;return !!x&&typeof x.id==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(x.id)&&typeof x.name==="string"&&!!x.name.trim()&&x.name.length<=80&&typeof x.host==="string"&&/^[A-Za-z0-9.:%_-]{1,253}$/.test(x.host)&&Number.isInteger(x.port)&&x.port>=1&&x.port<=65535}

export class AdbSession{
 private socket:Socket|null=null
 private reader=new FrameReader()
 private phase:"new"|"connect"|"auth"|"open"|"ready"|"closed"="new"
 private timer:any
 private remote=0
 private max=MAX
 private authSeen=false
 private sentSign=false
 private sentPublic=false
 private serial:Promise<void>=Promise.resolve()
 private queued=0
 private waiting:{resolve:()=>void,reject:(e:Error)=>void,timer:any}|null=null
 private sending=false
 private utf8Tail=new Uint8Array(0)
 constructor(private target:AdbTarget,private cb:Callbacks,private getKey:(alive:()=>boolean)=>Promise<AdbKey>=alive=>storedKey(target.id,alive)){}
 get ready(){return this.phase==="ready"}
 private setPhase(p:typeof this.phase,msg:string,ms=0){this.phase=p;clearTimeout(this.timer);this.cb.state(msg);if(ms)this.timer=setTimeout(()=>this.fail(p==="auth"?"ADB 授权超时，请检查电视上的授权提示":"ADB 连接或 Shell 握手超时"),ms)}
 private send(cmd:number,a=0,b=0,data:Uint8Array=new Uint8Array(0)){if(!this.socket||this.phase==="closed")throw Error("ADB 已断开");this.socket.write(frame(cmd,a,b,data))}
 start(){
  if(this.phase!=="new"||!validAdbTarget(this.target))throw Error("ADB 设备配置无效")
  this.setPhase("connect","连接中",12000)
  try{
   const socket=createConnection({host:this.target.host,port:this.target.port,noDelay:true,keepAlive:true});this.socket=socket
   socket.on("error",(e:any)=>this.fail(e?.code==="ERR_PRO_REQUIRED"?"当前 Scripting 权限不支持 TCP":e?.code==="ECONNREFUSED"?"ADB 端口拒绝连接，请检查电视的网络调试":e?.code==="ETIMEDOUT"?"ADB 连接超时":"TCP 连接失败，请检查 Wi-Fi、局域网权限及端口"))
   socket.on("close",()=>this.fail("连接已断开"));socket.on("end",()=>this.fail("电视关闭了连接"))
   socket.on("connect",()=>{if(this.phase==="connect"){try{this.send(CNXN,VERSION,MAX,enc.encode("host::\0"))}catch{this.fail("ADB 握手失败")}}})
   socket.on("data",(data)=>{if(this.phase==="closed")return;try{this.reader.push(new Uint8Array(data as Uint8Array),f=>{if(++this.queued>256)throw Error("ADB 消息队列超限");this.serial=this.serial.then(async()=>{try{if(this.phase!=="closed")await this.receive(f)}finally{this.queued--}}).catch(e=>this.fail(e instanceof Error?e.message:"ADB 协议异常"))})}catch(e){this.fail(e instanceof Error?e.message:"ADB 数据错误")}})
  }catch(e:any){this.fail(e?.code==="ERR_PRO_REQUIRED"?"当前 Scripting 权限不支持 TCP":"无法建立 TCP 连接")}
 }
 private async receive(f:Frame){
  if(f.cmd===STLS)throw Error("此设备要求 TLS 无线调试配对；当前仅支持传统 ADB TCP")
  if(f.cmd===AUTH){
   if(!["connect","auth"].includes(this.phase)||f.a!==1||f.b!==0||f.data.length!==20||this.sentPublic)throw Error("ADB 认证被拒绝或协议不兼容")
   this.authSeen=true;this.setPhase("auth","正在准备 ADB 认证",75000)
   const k=await this.getKey(()=>this.phase!=="closed");if(this.phase==="closed")return
   if(!this.sentSign){this.sentSign=true;this.send(AUTH,2,0,signToken(k,f.data));this.cb.state("正在验证 ADB 密钥")}
   else{this.sentPublic=true;this.send(AUTH,3,0,enc.encode(base64(publicKey(k))+" Terminal@iPhone\0"));this.cb.state("请在电视上允许 USB 调试")}
   return
  }
  if(f.cmd===CNXN){
   if(!["connect","auth"].includes(this.phase)||f.a<VERSION||f.b<7)throw Error("不兼容的 ADB 版本或负载长度")
   this.max=Math.min(MAX,f.b);this.setPhase("open",this.authSeen?"ADB 认证完成，正在打开 Shell":"设备未要求 ADB 认证，正在打开 Shell",15000);this.send(OPEN,LOCAL,0,enc.encode("shell:\0"));return
  }
  if(f.cmd===OKAY){
   if(f.b!==LOCAL||!f.a)throw Error("ADB 通道 ID 不匹配")
   if(this.phase==="open"){this.remote=f.a;this.setPhase("ready","已连接");return}
   if(this.phase==="ready"&&f.a===this.remote&&this.waiting){const w=this.waiting;this.waiting=null;clearTimeout(w.timer);w.resolve();return}
   throw Error("意外的 ADB 确认")
  }
  if(f.cmd===WRTE){
   if(this.phase!=="ready"||f.a!==this.remote||f.b!==LOCAL)throw Error("ADB 通道数据不匹配")
   this.send(OKAY,LOCAL,this.remote);const decoded=decodeTerminalUtf8(this.utf8Tail,f.data);this.utf8Tail=decoded.tail;if(decoded.text)this.cb.output(decoded.text);return
  }
  if(f.cmd===CLSE){if(f.b!==LOCAL||this.remote&&f.a!==this.remote)throw Error("ADB 关闭通道不匹配");if(this.remote)this.send(CLSE,LOCAL,this.remote);this.fail("远端 Shell 已结束");return}
  if(f.cmd===OPEN){this.send(CLSE,0,f.a);return}
  throw Error("不支持的 ADB 消息")
 }
 async write(value:string){
  if(!this.ready||this.sending)throw Error("ADB 未连接或正在发送")
  if(!validAdbInput(value))throw Error("输入须为 1–32768 字节")
  const data=enc.encode(value)
  this.sending=true
  try{for(let i=0;i<data.length;i+=this.max){if(!this.ready)throw Error("ADB 已断开")
   await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>this.fail("输入未获远端确认，执行结果未知"),10000);this.waiting={resolve,reject,timer};try{this.send(WRTE,LOCAL,this.remote,data.slice(i,i+this.max))}catch{this.fail("发送失败，执行结果未知")}})
  }}finally{this.sending=false}
 }
 private fail(reason:string){
  if(this.phase==="closed")return;this.phase="closed";clearTimeout(this.timer)
  if(this.waiting){clearTimeout(this.waiting.timer);this.waiting.reject(Error(reason));this.waiting=null}
  const s=this.socket;this.socket=null;try{s?.destroy()}catch{}
  if(this.utf8Tail.length){this.utf8Tail=new Uint8Array(0);this.cb.output("\ufffd")}
  this.cb.closed(reason)
 }
 close(){if(this.phase==="ready"){try{this.send(CLSE,LOCAL,this.remote)}catch{}}this.fail("未连接")}
}

// Test-only helper: local fake adbd, no real device, no Keychain writes.
export async function adbSelfTest(){
 const checks:{name:string,ok:boolean}[]=[];const test=(name:string,ok:boolean)=>checks.push({name,ok:!!ok})
 const p=frame(CNXN,VERSION,MAX,enc.encode("host::\0")),reader=new FrameReader();let count=0;reader.push(p.slice(0,7),()=>count++);reader.push(concat(p.slice(7),p),()=>count++);test("fragmented_and_coalesced_frames",count===2)
 const bad=p.slice();bad[20]^=1;let rejected=false;try{new FrameReader().push(bad,()=>{})}catch{rejected=true}test("reject_magic",rejected)
 const bad2=p.slice();bad2[24]^=1;rejected=false;try{new FrameReader().push(bad2,()=>{})}catch{rejected=true}test("reject_checksum",rejected)
 const k=await generateKey();const {n,e}=keyNumbers(k),pub=publicKey(k),dv=new DataView(pub.buffer);test("android_public_key_layout",dv.getUint32(0,true)===64&&dv.getUint32(520,true)===65537&&bigint(pub.slice(8,264).reverse())===n&&bigint(pub.slice(264,520).reverse())===(1n<<4096n)%n&&mod(n*BigInt(dv.getUint32(4,true))+1n,1n<<32n)===0n)
 test("bounded_input",validAdbInput("x".repeat(32768))&&!validAdbInput("中".repeat(10923))&&!validAdbInput(""))
 const original=enc.encode("Terminal ADB test challenge");const token=new Uint8Array(await crypto.subtle.digest("SHA-1",original));const sig=signToken(k,token)
 const block=bigBytes(modPow(bigint(sig),e,n),256)
 const prefix=[0x30,0x21,0x30,0x09,0x06,0x05,0x2b,0x0e,0x03,0x02,0x1a,0x05,0,4,20]
 test("prehashed_pkcs1_signature",block[0]===0&&block[1]===1&&block.slice(2,220).every(b=>b===255)&&block[220]===0&&prefix.every((b,i)=>block[221+i]===b)&&token.every((b,i)=>block[236+i]===b))
 // SHA-1 verifier in this Scripting runtime returns false for OpenSSL-verified signatures.
 // External OpenSSL verification of an actual generated signature was performed during development.
 const parts=enc.encode("中😀");const d1=decodeTerminalUtf8(new Uint8Array(),parts.slice(0,1)),d2=decodeTerminalUtf8(d1.tail,parts.slice(1,5)),d3=decodeTerminalUtf8(d2.tail,parts.slice(5))
 test("utf8_split_multibyte",d1.text===""&&d2.text==="中"&&d3.text==="😀"&&d3.tail.length===0)
 test("utf8_malformed",decodeTerminalUtf8(new Uint8Array(),new Uint8Array([0xff,65,0xe0,0x80,66])).text==="\ufffdA\ufffd\ufffdB")
 let server:any,peer:Socket|undefined,session:AdbSession|undefined,timer:any,authSig=false,authPub=false,received="",states:string[]=[],input="",closed=false
 try{
  await Promise.race([new Promise<void>((resolve,reject)=>{
   server=createServer((s:Socket)=>{peer=s;const parser=new FrameReader();s.on("error",reject);s.on("data",d=>{try{parser.push(new Uint8Array(d as Uint8Array),f=>{
    if(f.cmd===CNXN){const a=frame(AUTH,1,0,token);s.write(a.slice(0,9));s.write(a.slice(9))}
    else if(f.cmd===AUTH&&f.a===2){authSig=f.data.length===256&&bigint(f.data)===bigint(sig);s.write(frame(AUTH,1,0,token))}
    else if(f.cmd===AUTH&&f.a===3){authPub=new TextDecoder().decode(f.data)===base64(pub)+" Terminal@iPhone\0";s.write(frame(CNXN,VERSION,MAX,enc.encode("device::\0")))}
    else if(f.cmd===OPEN){if(new TextDecoder().decode(f.data)!=="shell:\0")throw Error("bad service");s.write(frame(OKAY,9,LOCAL));const u=enc.encode("shell$ 中文\n");s.write(frame(WRTE,9,LOCAL,u.slice(0,8)));s.write(frame(WRTE,9,LOCAL,u.slice(8)))}
    else if(f.cmd===WRTE){input+=new TextDecoder().decode(f.data);s.write(frame(OKAY,9,LOCAL));s.write(frame(WRTE,9,LOCAL,enc.encode("OK\n")))}
    else if(f.cmd===CLSE){closed=true;resolve()}
   })}catch(e){reject(e)}})})
   server.on("error",reject);server.listen({host:"127.0.0.1",port:0},()=>{session=new AdbSession({id:"fixture",name:"fixture",host:"127.0.0.1",port:server.address().port},{state:s=>{states.push(s)},output:s=>{received+=s;if(received.includes("shell$ 中文\n")&&!input){void session!.write("printf OK\n").catch(reject)}if(received.includes("OK\n")){session!.close();resolve()}},closed:s=>{if(s!=="未连接")reject(Error(s))}},async()=>k);session.start()})
  }),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("ADB fixture timeout")),15000)})])
  test("tcp_auth_signature",authSig);test("tcp_auth_public_key",authPub);test("shell_auto_open",states.includes("已连接"));test("utf8_stream",received.includes("shell$ 中文\n"));test("shell_input_and_output",input==="printf OK\n"&&received.includes("OK\n"))
 }catch(e){test("tcp_fixture",false);return {ok:false,checks,error:String(e).slice(0,200),states,authSig,authPub}}finally{clearTimeout(timer);session?.close();peer?.destroy();server?.close()}
 return {ok:checks.every(x=>x.ok),passed:checks.filter(x=>x.ok).length,checks}
}


// Run only on loopback with disposable identity, never touch a saved user's device.
export async function adbRecoveryTest(){
 const checks:{name:string,ok:boolean}[]=[],test=(name:string,ok:boolean)=>checks.push({name,ok:!!ok})
 const id="fixture_"+Date.now().toString(36)+Math.random().toString(36).slice(2)
 try{
  const a=await storedKey(id,()=>true),b=await storedKey(id,()=>true)
  test("keychain_persistence",a.n===b.n&&a.d===b.d&&Storage.get(keyMarker(id))===true)
  test("keychain_exists",Keychain.contains(keyName(id)))
  if(!Keychain.remove(keyName(id)))throw Error("fixture key deletion failed")
  let denied=false;try{await storedKey(id,()=>true)}catch(e){denied=String(e).includes("不会自动替换密钥")}
  test("missing_marked_key_not_rotated",denied&&!Keychain.contains(keyName(id)))
 }finally{removeAdbKey(id)}
 test("fixture_key_cleaned",!Keychain.contains(keyName(id))&&Storage.get(keyMarker(id))==null)
 const k=await generateKey(),token=new Uint8Array(20).fill(23),sig=signToken(k,token)
 type Scenario="reconnect"|"no_auth"|"tls"|"wrong_channel"|"malformed_auth"|"small_max"|"oversized"
 async function scenario(kind:Scenario){
  let server:any,peer:Socket|undefined,session:AdbSession|undefined,timer:any
  let phase="",output="",reason="",authCount=0,keyCalls=0,publicSent=false,acks=0,received=0,pending=false
  const promise=new Promise<void>((resolve,reject)=>{
   server=createServer((sock:Socket)=>{
    peer=sock;const parser=new FrameReader();sock.on("error",()=>{})
    function connected(){sock.write(frame(CNXN,VERSION,kind==="small_max"?64:MAX,enc.encode("device::\0")))}
    sock.on("data",data=>{try{parser.push(new Uint8Array(data as Uint8Array),f=>{
     if(f.cmd===CNXN){
      if(kind==="tls"){sock.write(frame(STLS,0x01000000));return}
      if(kind==="malformed_auth"){sock.write(frame(AUTH,1,1,token));return}
      if(kind==="oversized"){const bad=frame(CNXN,VERSION,MAX);new DataView(bad.buffer).setUint32(12,MAX+1,true);sock.write(bad);return}
      if(kind==="no_auth"||kind==="small_max"){connected();return}
      sock.write(frame(AUTH,1,0,token))
     }else if(f.cmd===AUTH){
      if(f.a===3){publicSent=true;throw Error("reconnect sent new public key")}
      authCount++;if(f.a!==2||bigint(f.data)!==bigint(sig))throw Error("bad reconnect signature")
      connected()
     }else if(f.cmd===OPEN){
      sock.write(frame(OKAY,9,LOCAL))
      if(kind==="wrong_channel"){sock.write(frame(WRTE,10,LOCAL,enc.encode("bad")));return}
      sock.write(frame(WRTE,9,LOCAL,enc.encode("ready")))
     }else if(f.cmd===OKAY){if(f.a!==LOCAL||f.b!==9)throw Error("bad ack");acks++}
     else if(f.cmd===WRTE){if(f.a!==LOCAL||f.b!==9||f.data.length>(kind==="small_max"?64:MAX))throw Error("write exceeds peer max");received+=f.data.length;sock.write(frame(OKAY,9,LOCAL))}
    })}catch(e){reject(e)}})
   })
   server.on("error",reject)
   server.listen({host:"127.0.0.1",port:0},()=>{
    session=new AdbSession({id:"fixture",name:"fixture",host:"127.0.0.1",port:server.address().port},{
     state:s=>{if(s.includes("未要求 ADB 认证"))phase="no_auth"},
     output:s=>{output+=s;if(output==="ready"&&!pending){
      pending=true
      // Oversize rejection must not disconnect an already-open shell.
      void (async()=>{let rejected=false;try{await session!.write("x".repeat(32769))}catch{rejected=true}
       if(!rejected||!session!.ready)throw Error("oversize write changed connection state")
       await session!.write("x".repeat(150));resolve()
      })().catch(reject)
     }},
     closed:s=>{reason=s;resolve()}
    },async()=>{keyCalls++;return k});session.start()
   })
  })
  try{
   await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("recovery fixture timeout")),8000)})])
   if(kind==="reconnect")return authCount===1&&keyCalls===1&&!publicSent&&received===150&&acks===1&&session?.ready===true
   if(kind==="no_auth")return phase==="no_auth"&&keyCalls===0&&received===150&&acks===1
   if(kind==="small_max")return received===150&&acks===1&&session?.ready===true
   if(kind==="tls")return reason.includes("TLS")&&keyCalls===0
   if(kind==="wrong_channel")return reason.includes("通道数据不匹配")&&!output
   if(kind==="malformed_auth")return reason.includes("认证被拒绝")&&keyCalls===0
   return reason.includes("无效 ADB 数据帧")&&keyCalls===0
  }finally{clearTimeout(timer);session?.close();peer?.destroy();server?.close()}
 }
 for(const kind of ["reconnect","no_auth","small_max","tls","wrong_channel","malformed_auth","oversized"] as Scenario[]){
  try{test(kind,await scenario(kind))}catch{test(kind,false)}
 }
 return {ok:checks.every(x=>x.ok),passed:checks.filter(x=>x.ok).length,checks}
}
