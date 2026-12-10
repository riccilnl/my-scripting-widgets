import { AppEvents, List, Section, Navigation, NavigationStack, TabView, Tab, Menu, useObservable, Script, Picker, VStack, HStack, Spacer, Text, Image, Button, ScrollView, TextField, SecureField, ProgressView, Divider, useState, useEffect, useRef } from "scripting";
import { DownloadStore, LocalFile, Source, sameSource, DOWNLOAD_LIMIT } from "./downloads";
import { Profile, Clip, Favorite, Space, DEFAULT, enc, scope, baseOf, readProfile, save, errorMessage, req, roomQuery, discover, verifyProfile, getJSON, clip, merge, parseFavorite, favoriteMatches, updateExisting, expired, fileProtected, filterClips, fileIcon, AuthError, MissingSpaceError, listSpaces, spaceName, createSpace, updateSpace, deleteSpace, moveClip, mergeFiles } from "./api";
type TabKey="history"|"favorites"|"downloads"|"settings";
type Kind="all"|"text"|"link"|"file";
const downloads=new DownloadStore(),LIMIT=DOWNLOAD_LIMIT;
import { time, bytes, caption, Action, CompactAction, CompactActionLabel, Round, Glyph, Group, SectionTitle, Empty, Field, shortTime, dayLabel } from "./theme";
import { incoming, HistorySnapshot } from "./history";
import { sendTextRequest, uploadData, downloadData } from "./transfer";
import { canApplyImport, inputText, clipboardText } from "./clipboard-draft";
function DetailSheet({content,error,busy,feedback,close}:{content:any;error:string;busy:boolean;feedback:any;close:()=>void}){
 return <VStack spacing={0} background="systemGroupedBackground" frame={{maxWidth:"infinity",maxHeight:"infinity"}}
  presentationDetents={["medium","large"]} presentationDragIndicator="visible" presentationCompactAdaptation="sheet" presentationContentInteraction="scroll">
  <HStack spacing={8} padding={{leading:16,trailing:12,top:16,bottom:8}}><Text font="headline">消息详情</Text><Spacer/><Round icon="xmark" action={close}/></HStack>
  <ScrollView frame={{maxWidth:"infinity",maxHeight:"infinity"}}><VStack alignment="leading" spacing={12} padding={{leading:16,trailing:16,top:4,bottom:16}} frame={{maxWidth:"infinity",alignment:"leading"}}>{error?<Text font="footnote" foregroundStyle="systemRed">{error}</Text>:null}{busy?<ProgressView progressViewStyle="circular"/>:null}{content}{feedback}</VStack></ScrollView>
 </VStack>;
}
function App(){
 const dismiss=Navigation.useDismiss();
 const [p,setP]=useState<Profile>(()=>readProfile());
 const initialTab:TabKey=p.base?"history":"settings";
 const tabSelection=useObservable<TabKey>(initialTab);
 const tab=tabSelection.value??initialTab;
 function setTab(value:TabKey|((old:TabKey)=>TabKey)){const next=typeof value==="function"?value(tabSelection.value??initialTab):value;tabSelection.setValue(next);}
 const previousTab=useRef(tab);
 const [base,setBase]=useState(p.base),[key,setKey]=useState(""),[room,setRoom]=useState(p.room);
 const [rows,setRows]=useState<Clip[]>([]),[favorites,setFavorites]=useState<Favorite[]>([]),[rooms,setRooms]=useState<Space[]>([]);
 const [status,setStatus]=useState(p.base?"未连接":"未配置"),[paused,setPaused]=useState(false),[connecting,setConnecting]=useState(false),[online,setOnline]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [detail,setDetail]=useState<{id:number;favoriteId?:string}|null>(null),[rawDraft,setDraft]=useState(""),[query,setQuery]=useState(""),[busy,setBusy]=useState(false),[epoch,setEpoch]=useState(0),[showCount,setShowCount]=useState(20);
 const draft=inputText(rawDraft);
 const stopConnection=useRef<(()=>void)|null>(null);
 const active=useRef(false),lock=useRef(false),generation=useRef(0),favRequest=useRef(0),localRequest=useRef(0),context=useRef(""),connected=useRef(false),draftVersion=useRef(0);
 const [kind,setKind]=useState<Kind>("all"),[roomPicker,setRoomPicker]=useState(false),[selecting,setSelecting]=useState(false),[selection,setSelection]=useState<string[]>([]);
 const [canManage,setCanManage]=useState(false),[spaceEditing,setSpaceEditing]=useState(false),[spaceForm,setSpaceForm]=useState<{id:string;name:string;order:string}|null>(null);
 const [target,setTarget]=useState(p.room),[targetPicker,setTargetPicker]=useState(false),[attachments,setAttachments]=useState<{path:string;name:string;size:number}[]>([]),[progress,setProgress]=useState("");
 const [moving,setMoving]=useState<Clip|null>(null);
 const spacesRequest=useRef(0),spacesRef=useRef<Space[]>([]),targetRef=useRef(p.room),targetChosen=useRef(false),attachmentsRef=useRef<{path:string;name:string;size:number}[]>([]);
 function selectTarget(id:string,explicit=true){targetRef.current=id;targetChosen.current=explicit;setTarget(id);setTargetPicker(false);}
 function setPendingFiles(files:{path:string;name:string;size:number}[]){attachmentsRef.current=files;setAttachments(files);}
 const draftValue=useRef(""),importing=useRef(false),clipboardContext=useRef(0),historyVisible=useRef(false);
 const changeDraft=(v:unknown)=>{const text=inputText(v);draftVersion.current++;draftValue.current=text;setDraft(text);};
 // The paste button is the only entry point that reads the system clipboard.
 async function pasteFromClipboard(){
  if(importing.current||!historyVisible.current)return;
  importing.current=true;const rev=draftVersion.current,ctx=clipboardContext.current;
  const valid=()=>canApplyImport(rev,draftVersion.current,ctx,clipboardContext.current,active.current&&historyVisible.current);
  try{
   const count=await Pasteboard.changeCount;if(!valid())return;
   const text=clipboardText(await Pasteboard.getString());if(!valid())return;
   const value=text??clipboardText(await Pasteboard.getURL());if(!valid())return;
   const after=await Pasteboard.changeCount;if(!valid())return;
   if(after!==count){setNotice("剪贴板已变化，请重新粘贴");return;}
   if(value===null){setNotice("系统剪贴板没有文本或链接");return;}
   if(draftValue.current&&draftValue.current!==value){if(!await Dialog.confirm({title:"替换已编辑内容？",message:"将使用系统剪贴板中的内容替换当前草稿。",confirmLabel:"替换",cancelLabel:"取消"}))return;}
   if(valid())changeDraft(value);
  }catch{if(valid())setError("无法读取系统剪贴板，请检查 Scripting 的粘贴权限");}
  finally{importing.current=false;}
 }
 const [localFiles,setLocalFiles]=useState<LocalFile[]>([]),[localError,setLocalError]=useState(""),[pendingCount,setPendingCount]=useState(0),[storageLocked,setStorageLocked]=useState(false);
 const sourceFor=(c:Clip):Source=>({base:p.base,room:scope(c.room||p.room),cache:c.cache||"",name:c.name||"",size:c.size});
 const cached=(c:Clip)=>localFiles.find(x=>!x.incomplete&&sameSource(x.source,sourceFor(c)));
 async function refreshLocal(){const seq=++localRequest.current;try{const list=await downloads.list();const pending=await downloads.pendingStages();const locked=await downloads.locked();if(active.current&&seq===localRequest.current){setLocalFiles(list);setSelection(old=>old.filter(id=>list.some(x=>x.id===id)));setPendingCount(pending);setStorageLocked(locked);setLocalError("");}}catch(e){if(active.current&&seq===localRequest.current)setLocalError("本机下载目录读取失败："+errorMessage(e));}}
 async function loadFavorites(profile:Profile,g:number){const seq=++favRequest.current;const valid=()=>g===generation.current&&active.current&&seq===favRequest.current;try{const j=await getJSON(profile,"/favorites"+roomQuery(profile.room));if(!Array.isArray(j))throw Error("收藏格式异常");const list:Favorite[]=[];for(const raw of j){const f=parseFavorite(raw);if(f&&scope(f.data.room||"")===scope(profile.room))list.push(f);}if(valid())setFavorites(list.sort((a,b)=>(b.data.timestamp||0)-(a.data.timestamp||0)||b.data.id-a.data.id));}catch(e){if(valid())setError("收藏读取失败："+errorMessage(e));}}
 async function loadRooms(profile:Profile,g:number){
  const seq=++spacesRequest.current;const valid=()=>active.current&&g===generation.current&&seq===spacesRequest.current;
  try{const j=await listSpaces(profile);if(!valid())return;spacesRef.current=j.spaces;setRooms(j.spaces);setCanManage(j.canManage);
   if(!j.canManage){setSpaceEditing(false);setSpaceForm(null);setMoving(null);}
   if(!j.spaces.some(x=>x.id===targetRef.current)){
    if(draftValue.current.trim()||attachmentsRef.current.length||targetChosen.current){setError("原发送目标不可用，请重新选择空间");}
    else selectTarget(j.spaces.some(x=>x.id===scope(profile.room))?scope(profile.room):"",false);
   }
   if(!j.spaces.some(x=>x.id===scope(profile.room))){connected.current=false;favRequest.current++;setOnline(false);setRows([]);setFavorites([]);setDetail(null);setRoomPicker(true);setStatus("空间不可用");setError("当前空间已删除或不可访问，请选择可用空间");}
  }catch(e){if(valid()){setCanManage(false);setError("空间读取失败："+errorMessage(e));}}
 }
 useEffect(()=>{active.current=true;const timer=setTimeout(()=>{if(active.current)void refreshLocal();},0);return()=>{clearTimeout(timer);active.current=false;generation.current++;};},[]);
 useEffect(()=>{historyVisible.current=tab==="history"&&!detail;return()=>{historyVisible.current=false;clipboardContext.current++;};},[tab,detail!==null,p.base,p.room,p.key]);
 // Foreground refresh is limited to the server catalog; never read Pasteboard.
 useEffect(()=>{let background=false;const listener=(phase:"active"|"inactive"|"background")=>{if(phase==="background")background=true;else if(phase==="active"&&background){background=false;if(p.base&&connected.current)void loadRooms(p,generation.current);}};try{AppEvents.scenePhase.addListener(listener);}catch{}return()=>{try{AppEvents.scenePhase.removeListener(listener);}catch{}};},[p.base,p.room,p.key]);
 useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(""),1800);return()=>clearTimeout(timer);},[notice]);
 function pauseConnection(){stopConnection.current?.();setPaused(true);connected.current=false;setOnline(false);setConnecting(false);setStatus("已停止连接");setError("");}
 function reconnect(){stopConnection.current?.();setPaused(false);setEpoch(v=>v+1);}
 useEffect(()=>{
  if(!p.base||paused){connected.current=false;setOnline(false);setConnecting(false);setStatus(p.base?"已停止连接":"未配置");return;}
  const g=++generation.current;let stopped=false,retries=0,attempt=0;
  let ws:WebSocket|undefined,controller:AbortController|undefined,retryTimer:ReturnType<typeof setTimeout>|undefined,deadline:ReturnType<typeof setTimeout>|undefined,heartbeat:ReturnType<typeof setInterval>|undefined,flushTimer:ReturnType<typeof setTimeout>|undefined,eventTimer:ReturnType<typeof setTimeout>|undefined;
  let buffer:Clip[]=[],events:(string|Data)[]=[];
  const snapshot=new HistorySnapshot(),valid=()=>!stopped&&active.current&&g===generation.current;
  function clearAttempt(){
   attempt++;controller?.abort();controller=undefined;
   if(deadline!==undefined)clearTimeout(deadline);
   if(heartbeat!==undefined)clearInterval(heartbeat);
   if(flushTimer!==undefined)clearTimeout(flushTimer);
   if(eventTimer!==undefined)clearTimeout(eventTimer);
   deadline=flushTimer=eventTimer=undefined;heartbeat=undefined;events=[];buffer=[];snapshot.clear();
   const old=ws;ws=undefined;if(old)try{old.close(1000);}catch{}
  }
  function stop(){if(stopped)return;stopped=true;if(generation.current===g){generation.current++;connected.current=false;}clearAttempt();if(retryTimer!==undefined)clearTimeout(retryTimer);retryTimer=undefined;}
  stopConnection.current=stop;
  function offline(){connected.current=false;setOnline(false);}
  function authRequired(){stop();offline();setConnecting(false);favRequest.current++;spacesRequest.current++;setRows([]);setFavorites([]);setRooms([]);spacesRef.current=[];setCanManage(false);setDetail(null);setSpaceEditing(false);setSpaceForm(null);setMoving(null);setStatus("需要认证");setError("访问权限已失效，请重新输入密码");setTab(t=>t==="downloads"?t:"settings");}
  function fail(reason:string){
   if(!valid())return;clearAttempt();favRequest.current++;spacesRequest.current++;offline();setError(reason);
   if(retries>=2){setConnecting(false);setStatus("连接失败 · 点击重试");return;}
   const delay=1000*Math.pow(2,retries++);setConnecting(true);setStatus("连接失败 · "+delay/1000+" 秒后重试");
   retryTimer=setTimeout(()=>{retryTimer=undefined;void connect();},delay);
  }
  async function connect(){
   if(!valid())return;clearAttempt();const id=attempt;const current=()=>valid()&&id===attempt;
   const ctl=new AbortController();controller=ctl;
   const started=Date.now();let phase="服务可用性检查",ready=false,received=0;
   offline();setConnecting(true);setStatus("正在检查服务");setError("");
   function arm(ms:number){if(deadline!==undefined)clearTimeout(deadline);deadline=setTimeout(()=>{if(current())fail(phase+"超时"+(phase==="历史同步"?"（已收到 "+received+" 条，未收到同步完成事件）":""));},Math.max(1,Math.min(ms,20000-(Date.now()-started))));}
   // The deadline exists before any HTTP request, including body parsing.
   arm(8000);
   try{
    const info=await verifyProfile(p,ctl.signal);if(!current())return;spacesRequest.current++;spacesRef.current=info.spaces;setRooms(info.spaces);setCanManage(info.canManage);
    phase="实时连接";setStatus("正在连接");arm(5000);
    const socket=new WebSocket(info.url);ws=socket;
    const owns=()=>current()&&ws===socket;
    function flush(){flushTimer=undefined;if(owns()&&buffer.length){const b=buffer;buffer=[];setRows(old=>merge(old,b));}}
    socket.onopen=()=>{setTimeout(()=>{if(!owns()||ready||phase==="历史同步")return;phase="历史同步";setStatus("正在同步历史");arm(12000);},0);};
    function handleMessage(raw:string){
     if(!owns())return;
     const {event,data}=JSON.parse(raw);
     if(event==="forbidden"){authRequired();return;}
     if(event==="receive"||event==="receiveMulti"){
      const messages=incoming(data,event==="receiveMulti",p.room);
      if(!ready){received+=messages.length;snapshot.receive(messages);}else{buffer.push(...messages);if(flushTimer===undefined)flushTimer=setTimeout(flush,75);}
     }else if(event==="config"&&!ready){
      const initial=snapshot.finish();snapshot.clear();ready=true;if(deadline!==undefined)clearTimeout(deadline);deadline=undefined;retries=0;connected.current=true;
      setRows(initial);setOnline(true);setConnecting(false);setStatus("已连接");setError("");
      heartbeat=setInterval(()=>{if(owns())try{socket.send("");}catch{fail("实时连接中断");}},25000);
      void loadFavorites(p,g);void loadRooms(p,g);
     }else if(event==="revoke"){const id=Number(data?.id);if(!ready)snapshot.revoke(id);else{if(flushTimer!==undefined)clearTimeout(flushTimer);flush();setRows(old=>old.filter(x=>x.id!==id));}}
     else if(event==="clearAll"){buffer=[];snapshot.clear();if(ready)setRows([]);}
     else if(event==="update"){if(!ready)snapshot.update(data);else{if(flushTimer!==undefined)clearTimeout(flushTimer);flush();setRows(old=>updateExisting(old,data));}}
     else if(event==="favoritesChanged"&&ready){void loadFavorites(p,g);}
     else if(event==="spacesChanged"&&ready){void loadRooms(p,g);}
     else if(event==="spaceDeleted"){clearAttempt();offline();setConnecting(false);setRows([]);setFavorites([]);setDetail(null);setRoomPicker(true);setStatus("空间不可用");void loadRooms(p,g);}
    }
    function drainEvents(){eventTimer=undefined;if(!owns())return;try{
      for(let n=0;n<8&&events.length&&owns();n++){const raw=events.shift();if(raw===undefined)continue;const text=typeof raw==="string"?raw:raw.toRawString();if(typeof text!=="string")throw Error("无效事件");handleMessage(text);}
     }catch{if(owns())fail("历史或实时消息解析失败");return;}
     if(events.length&&owns())eventTimer=setTimeout(drainEvents,0);
    }
    socket.onmessage=raw=>{if(!owns())return;if(events.length>=512){setTimeout(()=>{if(owns())fail("同步消息队列过载");},0);return;}events.push(raw);if(eventTimer===undefined)eventTimer=setTimeout(drainEvents,0);};
    socket.onerror=()=>{setTimeout(()=>{if(owns())fail(ready?"实时连接中断":phase+"失败");},0);};
    socket.onclose=()=>{setTimeout(()=>{if(owns())fail(ready?"实时连接已关闭":phase+"时连接关闭");},0);};
   }catch(e){if(!current())return;if(e instanceof AuthError){authRequired();return;}
    if(e instanceof MissingSpaceError){clearAttempt();offline();setConnecting(false);setStatus("空间不可用");setError(errorMessage(e));setRoomPicker(true);void loadRooms(p,g);return;}
    fail(phase+"失败："+errorMessage(e));
   }
  }
  const nextContext=JSON.stringify([p.base,p.key,p.room]);if(context.current!==nextContext){context.current=nextContext;setRows([]);setFavorites([]);setDetail(null);setShowCount(20);setNotice("");}
  const startTimer=setTimeout(()=>{void connect();},0);
  return()=>{clearTimeout(startTimer);stop();if(stopConnection.current===stop)stopConnection.current=null;};
 },[p.base,p.key,p.room,epoch,paused]);
 async function operation(fn:()=>Promise<void>){if(lock.current)return;lock.current=true;setBusy(true);setError("");setNotice("");try{await fn();}catch(e){if(active.current)setError(errorMessage(e));}finally{lock.current=false;if(active.current){setBusy(false);if(tab==="downloads")void refreshLocal();}}}
 async function admitProfile(next:Profile){
  const accountChanged=next.base!==p.base||next.key!==p.key,changed=accountChanged||next.room!==p.room;
  if(accountChanged&&(draftValue.current.trim()||attachmentsRef.current.length)&&!await Dialog.confirm({title:"切换连接",message:"当前草稿和待发送附件属于原连接，切换将清除它们。",confirmLabel:"切换",cancelLabel:"取消"}))return false;
  const info=await verifyProfile(next);if(!active.current)return false;save(next);
  if(changed){connected.current=false;generation.current++;spacesRequest.current++;setOnline(false);setRows([]);setFavorites([]);setDetail(null);clipboardContext.current++;setQuery("");setKind("all");
   if(accountChanged){changeDraft("");setPendingFiles([]);selectTarget(next.room,false);setSpaceEditing(false);setSpaceForm(null);}
   else if(!draftValue.current.trim()&&!attachmentsRef.current.length&&!targetChosen.current)selectTarget(next.room,false);
  }
  spacesRef.current=info.spaces;setRooms(info.spaces);setCanManage(info.canManage);setP(next);return true;
 }
 async function updateSettings(){await operation(async()=>{const b=baseOf(base),k=key||(b===p.base?p.key:"");if(b.startsWith("http:")&&!(await Dialog.confirm({title:"未加密的内网连接",message:"HTTP 和 WebSocket 会明文传输密码及剪贴板内容，仅在可信局域网使用。",confirmLabel:"连接",cancelLabel:"取消"})))return;
  const next={base:b,key:k,room:b===p.base?scope(room):"default"};const catalog=await listSpaces(next);if(!catalog.spaces.some(x=>x.id===next.room)){if(!catalog.spaces.length)throw Error("没有可访问的空间");next.room=catalog.spaces.find(x=>x.id==="default")?.id||catalog.spaces[0].id;}
  if(!await admitProfile(next))return;setRoom(next.room);setKey("");setTab("history");reconnect();
 });}
 async function switchRoom(value:string){await operation(async()=>{const next={...p,room:scope(value)};if(!await admitProfile(next))return;setRoom(next.room);setBase(next.base);setKey("");setRoomPicker(false);setSpaceEditing(false);setSpaceForm(null);if(!connected.current||paused)reconnect();setTab("history");});}
 async function sendText(){await operation(async()=>{
  if(!connected.current)throw Error("连接尚未就绪");if(!draftValue.current.trim()&&!attachmentsRef.current.length)throw Error("请输入文本或添加文件");
  const dest=targetRef.current,rev=draftVersion.current,g=generation.current,value=draftValue.current,files=[...attachmentsRef.current],profile={...p,room:dest};let done=0,textConfirmed=false;
  const valid=()=>active.current&&connected.current&&g===generation.current&&targetRef.current===dest&&spacesRef.current.some(x=>x.id===dest);
  const catalog=await listSpaces(p);if(!catalog.spaces.some(x=>x.id===dest)||!valid())throw Error("目标空间已不可用，请重新选择");
  try{
   if(value.trim()){await sendTextRequest(profile,value);textConfirmed=true;if(rev===draftVersion.current){clipboardContext.current++;changeDraft("");}}
   for(const f of files){if(!valid())throw Error("连接或目标空间已变化");setProgress("正在发送 "+(done+1)+"/"+files.length+" · "+f.name);
    const stat=await FileManager.stat(f.path);if(stat.size!==f.size||stat.size>LIMIT)throw Error("附件已变化，请移除后重新添加");const data=await FileManager.readAsData(f.path);if(!data||data.size!==f.size)throw Error("无法读取附件");if(!valid())throw Error("连接或目标空间已变化");
    await uploadData(profile,data,f.name,FileManager.mimeType(f.path)||"application/octet-stream");done++;setPendingFiles(attachmentsRef.current.filter(x=>x.path!==f.path));
   }
   setNotice("已保存至 "+spaceName(catalog.spaces,dest));selectTarget(p.room,false);
  }catch(e){throw Error((textConfirmed?"文本已保存；":"")+"已确认发送 "+done+"/"+files.length+" 个附件，未确认部分已保留。请核对云端记录后再试："+errorMessage(e));}
  finally{setProgress("");}
 });}
 async function paste(){await operation(async()=>{await pasteFromClipboard();});}
 async function copy(c:Clip){await operation(async()=>{await Pasteboard.setString(c.content||"");setNotice("已复制到系统剪贴板");});}
 async function upload(){await operation(async()=>{const paths=await DocumentPicker.pickFiles({allowsMultipleSelection:true});const list=[...attachmentsRef.current];for(const path of paths){if(list.some(f=>f.path===path))continue;const stat=await FileManager.stat(path);if(stat.size>LIMIT)throw Error("单文件超过 32 MiB 客户端限制");list.push({path,name:path.split("/").pop()||"file",size:stat.size});}setPendingFiles(list);});}
 async function saveSpaceForm(){await operation(async()=>{if(!canManage||!spaceForm||!(await listSpaces(p)).canManage)throw Error("当前凭据没有空间管理权限");const f=spaceForm;if(f.id&&!f.order.trim())throw Error("请输入排序数值");if(f.id)await updateSpace(p,f.id,{name:f.name,order:Number(f.order)});else await createSpace(p,f.name);setSpaceForm(null);await loadRooms(p,generation.current);setNotice("空间已保存");});}
 async function pinSpace(s:Space){await operation(async()=>{if(!canManage||!(await listSpaces(p)).canManage)throw Error("没有空间管理权限");await updateSpace(p,s.id,{pinned:!s.pinned});await loadRooms(p,generation.current);});}
 async function removeSpace(s:Space){await operation(async()=>{if(!canManage||s.id==="default"||!(await listSpaces(p)).canManage)return;if(!await Dialog.confirm({title:"删除空间",message:"将永久删除「"+s.name+"」的全部云端消息、收藏和文件；本机下载副本不受影响。",confirmLabel:"删除空间",cancelLabel:"取消"}))return;await deleteSpace(p,s.id);setSpaceForm(null);if(s.id===p.room){connected.current=false;setOnline(false);setRows([]);setFavorites([]);setDetail(null);setRoomPicker(true);setStatus("空间已删除");}await loadRooms(p,generation.current);setNotice("空间已删除");});}
 async function moveMessage(c:Clip,to:string){await operation(async()=>{if(!canManage||!connected.current||!spacesRef.current.some(s=>s.id===to))throw Error("目标空间或权限已变化");const g=generation.current;await moveClip(p,c,to);if(g!==generation.current)return;setRows(old=>old.filter(x=>x.id!==c.id));setMoving(null);setDetail(null);await loadFavorites(p,g);setNotice("已移动至 "+spaceName(spacesRef.current,to));});}
 async function download(c:Clip){await operation(async()=>{if(!c.cache||!c.name||!(/^[a-zA-Z0-9_-]+$/).test(c.cache))throw Error("文件标识无效");const source=sourceFor(c);let local=await downloads.find(source,cached(c)?.id);if(!local){if(!connected.current)throw Error("尚未下载，请连接云端后重试");if((c.size||0)>LIMIT)throw Error("文件超过 32 MiB 客户端限制");const data=await downloadData(p,c);local=await downloads.put(source,data);await refreshLocal();setNotice("已保存至本机");}else setNotice("打开本机下载，无需重复下载");await downloads.withFile(local.id,async item=>{if(!item.path)throw Error("本机文件不完整");await QuickLook.previewURLs([item.path],true);});});}
 async function openLocal(f:LocalFile){await operation(async()=>{try{await downloads.withFile(f.id,async item=>{if(!item.path)throw Error("本机文件不存在");await QuickLook.previewURLs([item.path],true);});}finally{await refreshLocal();}});}
 async function deleteLocal(f:LocalFile){await operation(async()=>{if(!(await Dialog.confirm({title:"删除本机文件",message:"仅删除手机上的下载副本，云端文件及收藏不受影响。",confirmLabel:"删除本机副本",cancelLabel:"取消"})))return;try{await downloads.remove(f.id);setNotice("已删除本机副本");}finally{await refreshLocal();}});}
 async function clearPending(){await operation(async()=>{const ids=await downloads.stageIds();if(!ids.length){await refreshLocal();return;}if(!(await Dialog.confirm({title:"清理未完成下载",message:"仅删除 "+ids.length+" 个本机未完成写入目录。请确保没有其他正在下载的云剪贴板实例。云端不受影响。",confirmLabel:"清理",cancelLabel:"取消"})))return;try{const result=await downloads.discardStages(ids);setNotice("已清理 "+result.count+" 个未完成下载");if(result.failed)throw Error(result.failed+" 个异常目录未清理");}finally{await refreshLocal();}});}
 async function recoverLock(){await operation(async()=>{if(!(await Dialog.confirm({title:"恢复本机下载库",message:"仅在其他云剪贴板实例均已关闭且没有下载、预览或清理正在执行时继续。此操作只移除异常退出遗留的空锁目录，不删除文件。",confirmLabel:"确认恢复",cancelLabel:"取消"})))return;const reset=await downloads.resetLock();await refreshLocal();setNotice(reset?"已恢复本机下载库":"当前没有遗留锁");});}
 async function clearLocal(ids?:string[]){await operation(async()=>{const list=(await downloads.list()).filter(x=>!ids||ids.includes(x.id));if(!list.length){await refreshLocal();return;}if(!(await Dialog.confirm({title:ids?"清理所选文件":"清空本机下载",message:"仅清理 "+list.length+" 个本机下载项（文件内容 "+bytes(list.reduce((n,x)=>n+x.size,0))+"），不删除任何云端文件、历史或收藏。",confirmLabel:"清空本机",cancelLabel:"取消"})))return;try{const result=await downloads.clear(list);setSelection([]);setSelecting(false);setNotice("已清理 "+result.count+" 项，文件内容 "+bytes(result.freed));if(result.failed)throw Error(result.failed+" 项清理失败，未删除异常路径");}finally{await refreshLocal();}});}
 async function favorite(c:Clip){await operation(async()=>{if(!connected.current)throw Error("连接尚未就绪");const g=generation.current;const response=await(await req(p,"/favorite"+roomQuery(p.room),"POST",JSON.stringify({id:c.id,room:scope(p.room)}),"application/json")).json();const f=parseFavorite(response?.data);if(!active.current||g!==generation.current)return;favRequest.current++;if(f&&scope(f.data.room||"")===scope(p.room))setFavorites(old=>[f,...old.filter(x=>x.id!==f.id)]);await loadFavorites(p,g);setNotice("已收藏");});}
 async function revoke(c:Clip){await operation(async()=>{if(!connected.current)throw Error("连接尚未就绪");if(!(await Dialog.confirm({title:"撤销消息",message:"将从服务器当前空间移除此消息，可能影响云端文件。这不是本机下载清理。",confirmLabel:"撤销",cancelLabel:"取消"})))return;if(!connected.current)throw Error("连接已中断");await req(p,"/revoke/"+c.id+roomQuery(p.room),"DELETE");setRows(old=>old.filter(x=>x.id!==c.id));setDetail(null);setNotice("已撤销");});}
 async function unfavorite(f:Favorite){await operation(async()=>{if(!connected.current)throw Error("连接尚未就绪");if(!(await Dialog.confirm({title:"取消收藏",message:"服务端可能将内容恢复至原空间历史。",confirmLabel:"取消收藏",cancelLabel:"返回"})))return;if(!connected.current)throw Error("连接已中断");await req(p,"/favorite?id="+enc(f.id)+"&room="+enc(scope(p.room)),"DELETE");favRequest.current++;setFavorites(old=>old.filter(x=>x.id!==f.id));setDetail(null);await loadFavorites(p,generation.current);setNotice("已取消收藏");});}
 async function deleteFavorite(f:Favorite){await operation(async()=>{if(!connected.current)throw Error("连接尚未就绪");if(!await Dialog.confirm({title:"永久删除收藏",message:"将永久删除云端收藏及对应消息，不会恢复至历史。本机下载副本不受影响。",confirmLabel:"永久删除",cancelLabel:"取消"}))return;if(!connected.current)throw Error("连接已中断");const g=generation.current;await req(p,"/favorite?id="+enc(f.id)+"&permanent=true&room="+enc(scope(p.room)),"DELETE");if(g!==generation.current)return;favRequest.current++;setFavorites(old=>old.filter(x=>x.id!==f.id));setRows(old=>old.filter(x=>x.id!==f.data.id));setDetail(null);await loadFavorites(p,g);setNotice("已永久删除收藏");});}
 const visible=(kind==="file"?mergeFiles(rows,favorites):rows).filter(c=>filterClips(c,query,kind)),favVisible=favorites.filter(f=>filterClips(f.data,query,kind));
 const chosen=detail?(detail.favoriteId?favorites.find(f=>f.id===detail.favoriteId):undefined):undefined;
 const selected=detail?(detail.favoriteId?chosen?.data:rows.find(c=>c.id===detail.id)||favorites.find(f=>f.data.id===detail.id)?.data):undefined;
 const selectedFavorite=selected?favorites.find(f=>favoriteMatches(f,selected)):undefined;
 // Native List rows are required for platform swipe actions (same as 云邮管家).
 function row(c:Clip,f?:Favorite){
  const isFile=c.type==="file",local=isFile?cached(c):undefined,unavailable=expired(c,!!f||fileProtected(favorites,c));
  const label=isFile?c.name||"未命名文件":(c.content||"").trim()||"空文本";
  const marked=f||favorites.find(x=>favoriteMatches(x,c));
  const showDetail=()=>{setMoving(null);setDetail({id:c.id,favoriteId:f?.id||(!rows.some(x=>x.id===c.id)?marked?.id:undefined)});};
  return <HStack key={f?.id||String(c.id)} spacing={0} listRowInsets={{top:0,bottom:0,leading:12,trailing:12}}
    leadingSwipeActions={busy||!online?undefined:{allowsFullSwipe:false,actions:[<Button title={marked?"取消收藏":"收藏"} systemImage={marked?"star.slash":"star"} tint="systemOrange" action={()=>marked?unfavorite(marked):favorite(c)}/>]}}
    trailingSwipeActions={busy||(isFile&&!local&&!online)?undefined:{allowsFullSwipe:false,actions:[<Button title={isFile?(local?"打开":"下载"):"复制"} systemImage={isFile?(local?"folder":"arrow.down"):"doc.on.doc"} tint="systemBlue" action={()=>isFile?download(c):copy(c)}/>]}}>
   <Button buttonStyle="plain" action={showDetail} frame={{maxWidth:"infinity",alignment:"leading"}}>
    <HStack alignment="top" spacing={10} padding={{vertical:12}} frame={{maxWidth:"infinity",alignment:"leading"}}>
     {isFile?<Glyph icon={fileIcon(c)} size={36}/>:null}
     <VStack alignment="leading" spacing={6} frame={{maxWidth:"infinity",alignment:"leading"}}>
      <Text font="body" foregroundStyle="label" multilineTextAlignment="leading" lineLimit={isFile?2:3} frame={{maxWidth:"infinity",alignment:"leading"}}>{label}</Text>
      <HStack spacing={6} frame={{maxWidth:"infinity",alignment:"leading"}}><Text font="caption" foregroundStyle="secondaryLabel" multilineTextAlignment="leading">{shortTime(c.timestamp)}{isFile?" · "+bytes(c.size):""}</Text>{isFile&&local?caption("已下载"):isFile&&unavailable?caption("可能已过期"):null}<Spacer minLength={0}/>{marked?<Image systemName="star.fill" font="caption2" foregroundStyle="systemOrange"/>:null}</HStack>
     </VStack>
     <Image systemName="chevron.right" font="caption" foregroundStyle="tertiaryLabel" padding={{top:4}}/>
    </HStack>
   </Button>
  </HStack>;
 }
 function feed(items:{c:Clip;f?:Favorite}[]){const groups:{name:string;items:{c:Clip;f?:Favorite}[]}[]=[];for(const item of items){const label=dayLabel(item.c.timestamp);const last=groups[groups.length-1];if(last&&last.name===label)last.items.push(item);else groups.push({name:label,items:[item]});}
 return groups.map((g,i)=><Section key={g.name+"-"+i} header={<Text font="caption" multilineTextAlignment="leading">{g.name}</Text>}>{g.items.map(item=>row(item.c,item.f))}</Section>);}
 // Native tab selection is the single source of truth. This effect resets
 // transient controls only when the user actually changes tabs, not on sheet dismissal.
 useEffect(()=>{if(previousTab.current===tab)return;previousTab.current=tab;
  setDetail(null);setMoving(null);setQuery("");setKind("all");setRoomPicker(false);setSelecting(false);setSelection([]);setShowCount(20);setNotice("");setTargetPicker(false);
  if(tab==="favorites"&&connected.current)void loadFavorites(p,generation.current);
  if(tab==="downloads")void refreshLocal();
 },[tab]);

 const title=({history:"云剪贴板",favorites:"收藏",downloads:"下载",settings:"设置"} as Record<TabKey,string>)[tab],localSize=localFiles.reduce((n,x)=>n+x.size,0);
 const search=()=> <HStack spacing={9} padding={{leading:13,trailing:10,top:10,bottom:10}} background="tertiarySystemFill" clipShape={{type:"rect",cornerRadius:13}}><Image systemName="magnifyingglass" foregroundStyle="secondaryLabel"/><TextField title="搜索" prompt="搜索当前空间" frame={{maxWidth:"infinity",alignment:"leading"}} value={query} onChanged={v=>{setQuery(inputText(v));setShowCount(20);}}/>{query?<Button buttonStyle="plain" action={()=>setQuery("")}><Image systemName="xmark.circle.fill" foregroundStyle="secondaryLabel"/></Button>:null}</HStack>;
 const filters=()=> <Picker title="消息类型" pickerStyle="segmented" value={kind} onChanged={(value:Kind)=>{setKind(value);setShowCount(20);}}><Text tag="all">全部</Text><Text tag="text">文本</Text><Text tag="link">链接</Text><Text tag="file">文件</Text></Picker>;

 const spacePanel=()=> <Group><VStack alignment="leading" spacing={8} padding={12}>
  <HStack><Text font="headline">空间</Text><Spacer/>{canManage?<Round icon="plus" disabled={busy} action={()=>{setSpaceEditing(true);setSpaceForm({id:"",name:"",order:"0"});}}/>:null}{canManage?<Round icon={spaceEditing?"checkmark":"gearshape"} disabled={busy} action={()=>{setSpaceEditing(!spaceEditing);setSpaceForm(null);}}/>:null}</HStack>
  {rooms.map(s=><VStack key={s.id} alignment="leading" spacing={7}>
   <Divider/><Button buttonStyle="borderless" disabled={busy||spaceEditing} action={()=>switchRoom(s.id)} frame={{maxWidth:"infinity",minHeight:44,alignment:"leading"}}><HStack spacing={8}><Image systemName={s.id==="default"?"house":"folder"} foregroundStyle="secondaryLabel"/><Text lineLimit={2}>{s.name}</Text><Spacer/>{s.id===p.room?<Image systemName="checkmark" foregroundStyle="systemBlue"/>:null}</HStack></Button>
   {spaceEditing&&canManage&&s.id!=="default"?<HStack spacing={4}><Spacer/><Round icon={s.pinned?"star.fill":"star"} disabled={busy} action={()=>pinSpace(s)}/><Round icon="pencil" disabled={busy} action={()=>setSpaceForm({id:s.id,name:s.name,order:String(s.order)})}/><Round icon="trash" danger disabled={busy} action={()=>removeSpace(s)}/></HStack>:null}
   {spaceEditing&&spaceForm?.id===s.id?<VStack spacing={8}><TextField title="空间名称" value={spaceForm.name} onChanged={v=>setSpaceForm(old=>old?{...old,name:inputText(v)}:null)} disabled={busy}/><TextField title="排序（数值越小越靠前）" value={spaceForm.order} onChanged={v=>setSpaceForm(old=>old?{...old,order:inputText(v)}:null)} disabled={busy}/><HStack><Action icon="xmark" title="取消" disabled={busy} action={()=>setSpaceForm(null)}/><Action icon="checkmark" title="保存" tone="primary" disabled={busy||!spaceForm.name.trim()} action={saveSpaceForm}/></HStack></VStack>:null}
  </VStack>)}
  {spaceEditing&&spaceForm&&spaceForm.id===""?<VStack spacing={8}><TextField title="新空间名称" value={spaceForm.name} onChanged={v=>setSpaceForm(old=>old?{...old,name:inputText(v)}:null)} disabled={busy}/><HStack><Action icon="xmark" title="取消" disabled={busy} action={()=>setSpaceForm(null)}/><Action icon="plus" title="新建" tone="primary" disabled={busy||!spaceForm.name.trim()} action={saveSpaceForm}/></HStack></VStack>:null}
  {!rooms.length?caption("连接后显示可用空间"):null}
 </VStack></Group>;
 const sendDisabled=busy||!online||!rooms.some(s=>s.id===target)||(!draft.trim()&&!attachments.length);
 const composePanel=<Group><VStack spacing={8} padding={12} frame={{maxWidth:"infinity",alignment:"leading"}}><TextField title="消息" prompt="输入或粘贴消息" value={draft} onChanged={changeDraft} disabled={busy} axis="vertical" multilineTextAlignment="leading" lineLimit={{min:2,max:6}} frame={{maxWidth:"infinity",alignment:"leading"}} padding={10} background="tertiarySystemFill" clipShape={{type:"rect",cornerRadius:10}}/>
 {attachments.map(f=><HStack key={f.path} spacing={8}><Image systemName="doc" foregroundStyle="secondaryLabel"/><VStack alignment="leading" spacing={3} frame={{maxWidth:"infinity",alignment:"leading"}}><Text font="subheadline" lineLimit={2}>{f.name}</Text>{caption(bytes(f.size))}</VStack><Round icon="xmark" disabled={busy} action={()=>setPendingFiles(attachmentsRef.current.filter(x=>x.path!==f.path))}/></HStack>)}
 {progress?caption(progress):null}
 <HStack spacing={7}><Round icon="paperclip" disabled={busy} action={upload}/><Round icon="clipboard" disabled={busy} action={paste}/><Button buttonStyle="borderless" disabled={busy} frame={{maxWidth:"infinity",minHeight:44,alignment:"trailing"}} action={()=>setTargetPicker(!targetPicker)}><HStack spacing={4}><Text font="footnote" lineLimit={1}>{spaceName(rooms,target)}</Text><Image systemName="chevron.down" font="caption2"/></HStack></Button><Button buttonStyle="plain" disabled={sendDisabled} action={sendText}><Text font="subheadline" fontWeight="semibold" foregroundStyle={sendDisabled?"tertiaryLabel":"white"} frame={{width:60,height:44}} background={sendDisabled?"tertiarySystemFill":"systemBlue"} clipShape={{type:"rect",cornerRadius:11}}>保存</Text></Button></HStack>
 {targetPicker?<VStack alignment="leading" spacing={6}>{caption("保存至（不切换当前空间）")}{rooms.map(s=><Button key={s.id} buttonStyle="plain" disabled={busy} action={()=>selectTarget(s.id)}><HStack padding={7}><Text>{s.name}</Text><Spacer/>{s.id===target?<Image systemName="checkmark" foregroundStyle="systemBlue"/>:null}</HStack></Button>)}</VStack>:null}
 </VStack></Group>;
 const selectedLocal=selected?.type==="file"?cached(selected):undefined;
 const movePanel=moving?<Group><VStack alignment="leading" spacing={8} padding={13}><HStack><Text font="headline">移动到空间</Text><Spacer/><Button title="取消" disabled={busy} action={()=>setMoving(null)}/></HStack>{caption("时间、收藏和云端附件保持不变")}{rooms.filter(s=>s.id!==scope(moving.room||p.room)).map(s=><Button key={s.id} buttonStyle="plain" disabled={busy} action={()=>moveMessage(moving,s.id)}><HStack padding={8}><Image systemName="folder"/><Text>{s.name}</Text><Spacer/><Image systemName="chevron.right" font="caption"/></HStack></Button>)}</VStack></Group>:null;
 const detailActions=selected?(()=>{
  const canMove=canManage&&rooms.length>1,canRevoke=!chosen&&rows.some(x=>x.id===selected.id);
  const management=[...(canMove?[{title:"移动",icon:"folder",danger:false,action:()=>setMoving(selected)}]:[]),...(selectedFavorite?[{title:"永久删除",icon:"trash",danger:true,action:()=>deleteFavorite(selectedFavorite)}]:[]),...(canRevoke?[{title:"撤销",icon:"trash",danger:true,action:()=>revoke(selected)}]:[])];
  const third=management.length===1?<CompactAction icon={management[0].icon} title={management[0].title} tone={management[0].danger?"danger":"normal"} disabled={busy||!online} action={management[0].action}/>:<Menu disabled={busy||!online||management.length===0} frame={{maxWidth:"infinity"}} label={<CompactActionLabel icon="ellipsis.circle" title="更多" disabled={busy||!online||management.length===0}/>}>{management.map(m=><Button key={m.title} title={m.title==="移动"?"移动到空间":m.title==="撤销"?"撤销云端消息":"永久删除收藏"} systemImage={m.icon} role={m.danger?"destructive":undefined} action={m.action}/>)}</Menu>;
  return <HStack spacing={8} frame={{maxWidth:"infinity"}}><CompactAction icon={selected.type==="file"?(selectedLocal?"folder":"arrow.down"):"doc.on.doc"} title={selected.type==="file"?(selectedLocal?"打开":"下载"):"复制"} tone="primary" disabled={busy||(selected.type==="file"&&!selectedLocal&&!online)} action={()=>selected.type==="file"?download(selected):copy(selected)}/><CompactAction icon={selectedFavorite?"star.slash":"star"} title={selectedFavorite?"取消收藏":"收藏"} disabled={busy||!online} action={()=>selectedFavorite?unfavorite(selectedFavorite):favorite(selected)}/>{third}</HStack>;
 })():null;
 const detailContent=selected?<VStack alignment="leading" spacing={12} frame={{maxWidth:"infinity",alignment:"leading"}}><Group><VStack alignment="leading" spacing={12} padding={16} frame={{maxWidth:"infinity",alignment:"leading"}}><HStack alignment="top" spacing={12}><Glyph icon={selected.type==="file"?"doc.fill":"text.alignleft"} size={44}/><VStack alignment="leading" spacing={5} frame={{maxWidth:"infinity",alignment:"leading"}}><Text font="headline" multilineTextAlignment="leading" frame={{maxWidth:"infinity",alignment:"leading"}} lineLimit={3}>{selected.type==="file"?selected.name||"未命名文件":"文本"}</Text>{caption(time(selected.timestamp))}{selected.type==="file"?caption(bytes(selected.size)+(selectedLocal?" · 已下载":"")):null}</VStack></HStack>{selected.type==="text"?<Text foregroundStyle="label" multilineTextAlignment="leading" frame={{maxWidth:"infinity",alignment:"leading"}}>{selected.content||"空文本"}</Text>:null}</VStack></Group>{detailActions}{movePanel}</VStack>:<Empty icon="doc" title="内容已不存在" detail="返回列表查看最新记录。"/>;
 const downloadSummary=<VStack alignment="leading" spacing={18} frame={{maxWidth:"infinity",alignment:"leading"}}>
 <Group><VStack alignment="leading" spacing={12} padding={17}><HStack><VStack alignment="leading" spacing={6}><Text font="subheadline" foregroundStyle="secondaryLabel">本机占用</Text><Text font="largeTitle" fontWeight="bold" monospacedDigit>{bytes(localSize)}</Text>{caption(localFiles.length+" 个文件")}</VStack><Spacer/><Glyph icon="internaldrive" size={54}/></HStack><Divider/><HStack><Text font="caption" foregroundStyle="secondaryLabel">仅清理手机副本</Text><Spacer/><Button buttonStyle="plain" disabled={busy||!localFiles.length} action={()=>clearLocal()}><Text font="subheadline" foregroundStyle={localFiles.length?"systemRed":"tertiaryLabel"} fontWeight="medium">清空下载</Text></Button></HStack></VStack></Group>
 <HStack padding={{leading:4,trailing:4}}><Text font="headline">文件</Text><Spacer/>{localFiles.length>0?<Button title={selecting?"完成":"选择"} disabled={busy} action={()=>{setSelecting(v=>!v);setSelection([]);}}/>:null}</HStack>{selecting?<HStack><Button title={selection.length===localFiles.length?"取消全选":"全选"} action={()=>setSelection(selection.length===localFiles.length?[]:localFiles.map(f=>f.id))}/><Spacer/><Text font="caption" foregroundStyle="secondaryLabel">{selection.length+" 项"}</Text><Button title="删除所选" role="destructive" disabled={busy||!selection.length} action={()=>clearLocal(selection)}/></HStack>:null}{localError?<Text font="footnote" foregroundStyle="systemRed">{localError}</Text>:null}{storageLocked?<Group><VStack alignment="leading" spacing={8} padding={13}>{caption("下载库被占用。如果已关闭其他实例，可恢复异常退出遗留的锁。")}<Action icon="lock.open" title="恢复下载库" disabled={busy} action={recoverLock}/></VStack></Group>:null}{pendingCount>0?<Group><VStack alignment="leading" spacing={8} padding={13}>{caption(pendingCount+" 个未完成下载")}<Action icon="trash" title="清理未完成下载" tone="danger" disabled={busy} action={clearPending}/></VStack></Group>:null}{localFiles.length===0&&!localError?<Empty icon="arrow.down.circle" title="暂无下载" detail="下载的文件可在这里离线打开。"/>:null}</VStack>;
 const downloadRow=(f:LocalFile)=><HStack spacing={10} padding={{top:5,bottom:5}}>{selecting?<Button buttonStyle="borderless" disabled={busy} action={()=>setSelection(old=>old.includes(f.id)?old.filter(id=>id!==f.id):[...old,f.id])}><Image systemName={selection.includes(f.id)?"checkmark.circle.fill":"circle"} font="title2" foregroundStyle={selection.includes(f.id)?"systemBlue":"secondaryLabel"}/></Button>:null}<Button buttonStyle="borderless" disabled={busy||(!selecting&&f.incomplete)} action={()=>{if(selecting)setSelection(old=>old.includes(f.id)?old.filter(id=>id!==f.id):[...old,f.id]);else void openLocal(f);}} frame={{maxWidth:"infinity",alignment:"leading"}}><HStack spacing={10}><Glyph icon={f.incomplete?"exclamationmark.triangle":"doc.fill"}/><VStack alignment="leading" spacing={5} frame={{maxWidth:"infinity",alignment:"leading"}}><Text font="subheadline" fontWeight="medium" lineLimit={2}>{f.name}</Text>{caption(bytes(f.size)+" · "+shortTime(f.at/1000))}</VStack></HStack></Button>{!selecting?<Round icon="trash" danger disabled={busy} action={()=>deleteLocal(f)}/>:null}</HStack>;
 const downloadList=<List listStyle="insetGroup" frame={{maxWidth:"infinity",maxHeight:"infinity"}}><Section>{error?<Text font="footnote" foregroundStyle="systemRed">{error}</Text>:null}{busy?<HStack spacing={8}><ProgressView progressViewStyle="circular"/>{caption("正在处理")}</HStack>:null}{downloadSummary}</Section>{localFiles.length?<Section>{localFiles.map(f=><HStack key={f.id} trailingSwipeActions={selecting?undefined:{allowsFullSwipe:false,actions:[<Button title="删除本机" role="destructive" disabled={busy} action={()=>deleteLocal(f)}/>]}}>{downloadRow(f)}</HStack>)}</Section>:null}</List>;
 const tabContent=(pageTab:TabKey)=><VStack alignment="leading" spacing={12} padding={pageTab==="settings"?{leading:16,trailing:16,top:6,bottom:16}:{leading:10,trailing:10,top:8,bottom:8}} frame={{maxWidth:"infinity",alignment:"leading"}}>
 {error?<Group><HStack spacing={8} padding={12}><Image systemName="exclamationmark.circle" foregroundStyle="systemRed"/><Text font="footnote" foregroundStyle="systemRed">{error}</Text><Spacer/>{pageTab!=="settings"&&pageTab!=="downloads"?<Button title="设置" action={()=>{setTab("settings");setDetail(null);}}/>:null}</HStack></Group>:null}
 {busy?<HStack spacing={8}><ProgressView progressViewStyle="circular"/>{caption("正在处理")}</HStack>:null}
 {(pageTab==="history"||pageTab==="favorites"||pageTab==="settings")&&p.base&&!online?<Group><HStack spacing={9} padding={12}><VStack alignment="leading" spacing={4} frame={{maxWidth:"infinity",alignment:"leading"}}><Text font="subheadline" fontWeight="medium">{status}</Text>{caption(connecting?"可继续使用本机功能，或停止连接。":"可检查服务地址及网络后重试。")}</VStack><Button title={connecting?"停止连接":"重试连接"} action={connecting?pauseConnection:reconnect}/></HStack></Group>:null}
 {roomPicker&&(pageTab==="history"||pageTab==="favorites")?spacePanel():null}
 {pageTab==="history"?<VStack alignment="leading" spacing={12} frame={{maxWidth:"infinity",alignment:"leading"}}>
 {composePanel}
 {search()}{filters()}
 {visible.length===0?<Empty icon="clipboard" title={query||kind!=="all"?"没有搜索结果":online?"暂无剪贴板":"暂无可用消息"} detail={query||kind!=="all"?"试试其他关键词或筛选。":online?"新建文本或发送文件。":"可随时切换页面或重新连接。"} />:null}</VStack>:null}
 {pageTab==="favorites"?<VStack alignment="leading" spacing={12} frame={{maxWidth:"infinity",alignment:"leading"}}>{search()}{filters()}{favVisible.length===0?<Empty icon="star" title={query||kind!=="all"?"没有搜索结果":"暂无收藏"} detail={query||kind!=="all"?"试试其他关键词或筛选。":online?"在消息详情中添加收藏。":"连接后同步收藏。"}/>:null}</VStack>:null}
 {pageTab==="settings"?<VStack alignment="leading" spacing={18} frame={{maxWidth:"infinity",alignment:"leading"}}>
 <SectionTitle title="连接"/><Group><Field label="服务地址"><TextField title="HTTP / HTTPS 地址" value={base} onChanged={v=>{setBase(inputText(v));setKey("");}}/></Field><Divider padding={{leading:14}}/><Field label="密码"><SecureField title="密码" value={key} onChanged={v=>setKey(inputText(v))} prompt={status==="需要认证"?"重新输入密码":p.key&&base===p.base?"已保存":"输入服务器密码"}/></Field><VStack padding={13}><Action icon="link" title="保存并连接" tone="primary" disabled={busy} action={updateSettings}/></VStack></Group>
 {spacePanel()}
 <SectionTitle title="维护"/><Group><Button buttonStyle="plain" disabled={busy} action={()=>operation(async()=>{if(await Dialog.confirm({title:"清除连接",message:"清除本机凭据和未发送草稿，不影响服务器数据。"})){if(!Keychain.remove("cloud-clip.profile")){setError("钥匙串清除失败");return;}const next={base:DEFAULT,key:"",room:"default"};connected.current=false;generation.current++;setOnline(false);setRows([]);setFavorites([]);setRooms([]);spacesRef.current=[];setCanManage(false);setSpaceEditing(false);setSpaceForm(null);setDetail(null);clipboardContext.current++;changeDraft("");setPendingFiles([]);selectTarget("default",false);setP(next);setEpoch(v=>v+1);setBase(next.base);setRoom(next.room);setKey("");}})}><HStack padding={14}><Text foregroundStyle="systemRed">清除连接凭据</Text><Spacer/></HStack></Button></Group><Text font="caption2" foregroundStyle="secondaryLabel" frame={{maxWidth:"infinity"}}>{"版本 "+Script.metadata.version}</Text></VStack>:null}
 </VStack>;
 const messageList=(pageTab:"history"|"favorites")=>{
  const items=pageTab==="history"?visible.map(c=>({c})):favVisible.map(f=>({c:f.data,f}));
  return <List listStyle="insetGroup" listSectionSpacing="compact" frame={{maxWidth:"infinity",maxHeight:"infinity"}}>
   <Section><VStack listRowInsets={{top:0,bottom:0,leading:0,trailing:0}}>{tabContent(pageTab)}</VStack></Section>
   {feed(items.slice(0,showCount))}
   {items.length>showCount?<Section><Button title="加载更多" action={()=>setShowCount(v=>v+20)}/></Section>:null}
  </List>;
 };
 const feedback=notice?<HStack spacing={8} padding={{leading:14,trailing:14,top:8,bottom:8}} frame={{maxWidth:"infinity"}} background="secondarySystemGroupedBackground"><Image systemName="checkmark.circle.fill" foregroundStyle="systemGreen"/><Text font="footnote" foregroundStyle="label" lineLimit={2}>{notice}</Text><Button buttonStyle="plain" action={()=>setNotice("")}><Image systemName="xmark" font="caption" foregroundStyle="secondaryLabel"/></Button></HStack>:null;
 const closeDetail=()=>{setDetail(null);setMoving(null);};
 const page=<VStack spacing={0} background="systemGroupedBackground" navigationBarVisibility="hidden" frame={{maxWidth:"infinity",maxHeight:"infinity"}}
  sheet={{isPresented:detail!==null,onChanged:(shown:boolean)=>{if(!shown)closeDetail();},content:detail!==null?<DetailSheet content={detailContent} error={error} busy={busy} feedback={feedback} close={closeDetail}/>:<VStack/>}}>
 <HStack spacing={8} padding={{leading:16,trailing:16,top:6,bottom:8}}>
 <VStack alignment="leading" spacing={3} frame={{maxWidth:"infinity",alignment:"leading"}}><Text font="title2" fontWeight="bold" lineLimit={1}>{title}</Text>{(tab==="history"||tab==="favorites")?<Button buttonStyle="borderless" action={()=>setRoomPicker(v=>!v)}><HStack spacing={5}><Image systemName="circle.fill" font="caption2" foregroundStyle={online?"systemGreen":"secondaryLabel"}/><Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1}>{spaceName(rooms,p.room)+(online?" · 已连接":"")}</Text><Image systemName="chevron.down" font="caption2" foregroundStyle="secondaryLabel"/></HStack></Button>:null}</VStack>
 <Round icon={connecting&&tab!=="downloads"?"xmark.circle":"arrow.clockwise"} action={()=>{if(tab==="downloads")void refreshLocal();else if(connecting)pauseConnection();else reconnect();}}/>
 {typeof Script.supportsMinimization==="function"&&Script.supportsMinimization()?<Round icon="minus" action={async()=>{if(!await Script.minimize())setNotice("当前环境无法最小化");}}/>:null}
 <Round icon="xmark" action={()=>{stopConnection.current?.();dismiss();}}/></HStack>
 {!detail?feedback:null}
 <TabView selection={tabSelection} tabBarMinimizeBehavior="never" frame={{maxWidth:"infinity",maxHeight:"infinity"}}>
  <Tab title="剪贴板" systemImage="clipboard" value="history">{messageList("history")}</Tab>
  <Tab title="收藏" systemImage="star" value="favorites">{messageList("favorites")}</Tab>
  <Tab title="下载" systemImage="arrow.down.circle" value="downloads">{downloadList}</Tab>
  <Tab title="设置" systemImage="gearshape" value="settings"><ScrollView frame={{maxWidth:"infinity",maxHeight:"infinity"}}>{tabContent("settings")}</ScrollView></Tab>
 </TabView>
 </VStack>;
 return <NavigationStack>{page}</NavigationStack>;
}

async function main(){await Navigation.present({element:<App/>,modalPresentationStyle:"fullScreen",swipeBackBehavior:"minimize"});}
main().then(()=>Script.exit()).catch(async()=>{await Dialog.alert({title:"云剪贴板",message:"客户端启动失败"});Script.exit();});
