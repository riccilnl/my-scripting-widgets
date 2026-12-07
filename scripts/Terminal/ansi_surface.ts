import { Script } from "scripting"
export type TerminalGeometry={cols:number,rows:number}
const LIMIT=512*1024
const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))
function bounded<T>(p:Promise<T>,ms=8000){let timer:any;return Promise.race([p,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("ANSI 渲染超时")),ms)})]).finally(()=>clearTimeout(timer))}
export class AnsiSurface{
 readonly controller=new WebViewController()
 private pending=""
 private timer:any
 private writing:Promise<void>|null=null
 private disposed=false
 private failed=false
 private loaded=false
 private enabled=false
 private suspended=false
 private deferredError:string|null=null
 private geometry:TerminalGeometry={cols:40,rows:16}
 constructor(private input:(s:string)=>Promise<boolean>,private error:(message:string)=>void){}
 get available(){return this.loaded&&!this.disposed&&!this.failed}
 async prepare(){
  const w=this.controller
  // No remote network resource, no navigation out of the bundled terminal page.
  const root=Script.directory.replace(/\/$/,""),files=new Set([root+"/ansi_screen.html",root+"/xterm_vendor.js",root+"/xterm_vendor.css",root+"/xterm_unicode11.js"])
  w.shouldAllowRequest=async request=>{try{const u=new URL(request.url);return u.protocol==="file:"&&!u.host&&files.has(decodeURIComponent(u.pathname))}catch{return false}}
  await bounded(w.addScriptMessageHandler("terminalInput",async (data:unknown)=>{
   if(this.suspended||!this.enabled||!this.available||typeof data!=="string"||data.length===0||data.length>32768)return false
   try{return await this.input(data)}catch{return false}
  }))
  const ok=await bounded(w.loadFile(root+"/ansi_screen.html",root))
  if(!ok||!await bounded(w.evaluateJavaScript("return window.ansiReady === true")))throw Error("离线 ANSI 渲染器加载失败")
  if(this.disposed)throw Error("ANSI 页面已关闭")
  this.loaded=true
  return w
 }
 async configure(){
  if(!this.available)throw Error("ANSI 渲染器不可用")
  // Wait for the embedded native view to get a viewport. Avoid reporting a tiny pre-mount size.
  let found:TerminalGeometry|undefined
  for(let i=0;i<8;i++){
   const g=await bounded(this.controller.evaluateJavaScript("return window.ansi.fit()"))
   if(g&&Number.isInteger(g.cols)&&Number.isInteger(g.rows)&&g.cols>=20&&g.cols<=160&&g.rows>=6&&g.rows<=60){found=g;break}
   await pause(100)
   if(!this.available)throw Error("ANSI 页面已关闭")
  }
  this.geometry=found??{cols:40,rows:16}
  const g=await bounded(this.controller.callAsyncJavaScript("return window.ansi.init(cols, rows)",this.geometry))
  if(g?.cols!==this.geometry.cols||g?.rows!==this.geometry.rows)throw Error("ANSI 终端尺寸校验失败")
  return this.geometry
 }
 async enable(on:boolean){
  this.enabled=on&&this.available
  if(this.available&&!this.suspended)await bounded(this.controller.callAsyncJavaScript("return window.ansi.enable(on)",{on:this.enabled}))
 }
 append(data:string){
  if(!data||!this.available)return
  if(this.pending.length+data.length>LIMIT){this.fail("ANSI 输出队列超限，连接已停止");return}
  this.pending+=data
  if(!this.suspended&&!this.writing&&!this.timer)this.timer=setTimeout(()=>{this.timer=null;void this.flush().catch(()=>{})},25)
 }
 private fail(reason:string){
  if(this.failed||this.disposed)return
  this.failed=true;this.enabled=false;this.pending="";clearTimeout(this.timer);this.timer=null
  if(this.suspended)this.deferredError=reason;else this.error(reason)
 }
 setSuspended(hidden:boolean){
  if(this.disposed||this.suspended===hidden)return
  this.suspended=hidden;clearTimeout(this.timer);this.timer=null
  if(hidden)return
  const error=this.deferredError;this.deferredError=null
  if(error){this.error(error);return}
  if(this.available)void this.resumeRender()
 }
 private async resumeRender(){
  try{const ready=await bounded(this.controller.evaluateJavaScript("return window.ansiReady===true"));if(this.disposed||this.suspended)return;if(!ready)throw Error("WebView 恢复失败");await bounded(this.controller.callAsyncJavaScript("return window.ansi.enable(on)",{on:this.enabled}));if(!this.disposed&&!this.suspended)await this.flush()}catch(e){if(!this.disposed)this.fail(e instanceof Error?e.message:"WebView 恢复失败")}
 }
 async flush(){
  clearTimeout(this.timer);this.timer=null
  if(this.writing){await this.writing;if(this.pending&&this.available&&!this.suspended)await this.flush();return}
  if(!this.available||this.suspended)return
  this.writing=(async()=>{
   try{
    while(this.pending&&this.available&&!this.suspended){
     // Don't split a UTF-16 surrogate pair.
     let end=Math.min(this.pending.length,32768)
     if(end<this.pending.length){const c=this.pending.charCodeAt(end-1);if(c>=0xd800&&c<=0xdbff)end--}
     const data=this.pending.slice(0,end);this.pending=this.pending.slice(end)
     const ok=await bounded(this.controller.callAsyncJavaScript("return await window.ansi.write(data)",{data}))
     if(ok!==true)throw Error("ANSI 输出未确认")
    }
   }catch(e){this.fail(e instanceof Error?e.message:"ANSI 渲染失败");throw e}
  })()
  try{await this.writing}finally{this.writing=null}
 }
 async capture(){if(this.suspended)throw Error("终端仍在后台");await this.flush();if(!this.available)throw Error("ANSI 渲染器不可用");const result=await bounded(this.controller.evaluateJavaScript("return window.ansi.capture()"));if(typeof result!=="string")throw Error("复制内容无效");if(result.length>120000)throw Error("复制内容超过限制，请在终端中选取所需片段");return result}
 async clear(){await this.flush();if(this.available)await bounded(this.controller.callAsyncJavaScript("return await window.ansi.clear()",{}))}
 async arrow(key:string){if(this.suspended)throw Error("终端仍在后台");await this.flush();if(!this.available)throw Error("ANSI 渲染器不可用");const v=await bounded(this.controller.callAsyncJavaScript("return window.ansi.key(key)",{key}));if(v!=="\x1b["+key&&v!=="\x1bO"+key)throw Error("方向键编码无效");return v as string}
 dispose(){if(this.disposed)return;this.disposed=true;this.enabled=false;this.pending="";clearTimeout(this.timer);this.timer=null;try{this.controller.dispose()}catch{}}
}
export async function ansiSelfTest(){
 const checks:{name:string,ok:boolean}[]=[];const t=(name:string,ok:boolean)=>checks.push({name,ok:!!ok})
 let errors=0,input:string[]=[]
 const surface=new AnsiSurface(async data=>{input.push(data);return true},()=>{errors++})
 try{
  await surface.prepare();t("offline_vendor_loaded",surface.available)
  const w=surface.controller
  const init=async()=>{await w.callAsyncJavaScript("return window.ansi.init(80,24)",{})}
  const state=()=>w.evaluateJavaScript("return window.ansi.test()")
  const metrics=await state();t("readable_font_size",metrics.fontSize===17);t("geometry_from_cell_dimensions",metrics.geometryExample?.cols===40&&metrics.geometryExample?.rows===13&&metrics.invalidGeometry===null)
  const narrow=await w.callAsyncJavaScript("return window.ansi.testViewport(320,480)",{});t("narrow_viewport_measured",!!narrow.fit&&narrow.fit.cols>=20&&narrow.fit.cols<=32&&narrow.fit.rows>=6)
  if(narrow.fit){await w.callAsyncJavaScript("return window.ansi.init(cols,rows)",narrow.fit);surface.append("line\r\n".repeat(narrow.fit.rows+4)+"cursor");await surface.flush();const before=await state(),small=await w.callAsyncJavaScript("return window.ansi.testViewport(320,210)",{}),after=await state();t("keyboard_shrink_fixed_geometry",small.cols===before.cols&&small.rows===before.rows&&small.fit?.rows<before.rows);t("keyboard_shrink_scroll_and_cursor",small.scrollHeight>small.clientHeight&&small.scrollTop>0&&after.cursorX===before.cursorX&&after.cursorY===before.cursorY&&after.screen===before.screen&&after.screen.endsWith("cursor"));}
  await w.callAsyncJavaScript("return window.ansi.testViewport(null,null)",{});
  await init();surface.append("\x1b[31mR\x1b[0m");await surface.flush();let s=await state();t("ansi_16_color",s.screen==="R"&&s.color===1&&s.mode===16777216)
  await init();surface.append("\x1b[38;5;196mX");await surface.flush();s=await state();t("ansi_256_color",s.color===196&&s.mode===33554432)
  await init();surface.append("\x1b[38;2;12;34;56mT");await surface.flush();s=await state();t("truecolor",s.color===0x0c2238&&s.mode===50331648)
  await init();surface.append("ABCDE\r\x1b[");await surface.flush();surface.append("2CX\x1b[K");await surface.flush();t("split_csi_cursor_erase",(await surface.capture())==="ABX")
  await init();surface.append("first\r\nsecond\x1b[1A\r\x1b[2Ktop");await surface.flush();t("vertical_cursor",(await surface.capture())==="top\nsecond")
  await init();surface.append("main\x1b[?1049hALT");await surface.flush();s=await state();const alt=s.alt&&s.screen.includes("ALT");surface.append("\x1b[?1049l");await surface.flush();s=await state();t("alternate_screen",alt&&!s.alt&&s.screen==="main")
  await init();surface.append("中😀文");await surface.flush();s=await state();t("wide_unicode",s.screen==="中😀文"&&s.cursorX===6)
  await init();surface.append("plain\x1b]52;c;SGVsbG8=\x07\x1b]8;;https://example.invalid\x07link\x1b]8;;\x07");await surface.flush();t("osc_blocked_text",(await surface.capture())==="plainlink"&&input.length===0)
  await surface.enable(true);await init();surface.append("\x1b[6n");await surface.flush();await pause(150);t("device_status_response",input.some(x=>x==="\x1b[1;1R"))
  await surface.enable(false);const before=input.length;surface.append("\x1b[6n");await surface.flush();await pause(100);t("disabled_input",input.length===before)
  await init();surface.append("hello");await surface.flush();await surface.clear();t("capture_after_clear",await surface.capture()==="")
  await w.callAsyncJavaScript("return window.ansi.init(8,6)",{});surface.append("abcdefghijklm\r\nnext");await surface.flush();t("capture_soft_wrap",await surface.capture()==="abcdefghijklm\nnext")
  await init();surface.append("\x1b[?1h");await surface.flush();t("application_cursor_mode",await surface.arrow("A")==="\x1bOA");surface.append("\x1b[?1l");await surface.flush();t("normal_cursor_mode",await surface.arrow("A")==="\x1b[A")
  await w.callAsyncJavaScript("return window.ansi.init(8,6)",{});surface.append("1234567中Z");await surface.flush();t("capture_wide_wrap",await surface.capture()==="1234567中Z")
  await init();surface.append("\x1b[?1hhello");await surface.flush();await surface.clear();t("clear_preserves_cursor_mode",await surface.capture()===""&&await surface.arrow("A")==="\x1bOA")
  t("no_bridge_errors",errors===0)
  await init();surface.setSuspended(true);surface.append("hidden\r\n");await surface.flush();t("hidden_output_not_rendered",(await state()).screen==="");surface.setSuspended(false);await surface.flush();t("foreground_output_restored",await surface.capture()==="hidden");await surface.flush();t("resume_no_duplicate",await surface.capture()==="hidden")
  surface.setSuspended(true);surface.append("x".repeat(512*1024+1));t("hidden_overflow_deferred",errors===0&&!surface.available);surface.setSuspended(false);t("foreground_failure_reported_once",errors===1);surface.setSuspended(false);t("resume_failure_not_repeated",errors===1)
 }catch(e){return {ok:false,checks,error:String(e).slice(0,250)}}finally{surface.dispose()}
 return {ok:checks.every(x=>x.ok),passed:checks.filter(x=>x.ok).length,checks}
}
