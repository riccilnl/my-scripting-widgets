import { Profile, Clip, SpaceList, verifyProfile, AuthError, MissingSpaceError, errorMessage, merge, updateExisting } from "./api";
import { incoming, HistorySnapshot } from "./history";

type RowsUpdate=Clip[]|((rows:Clip[])=>Clip[]);
type ConnectionEvents={
 isCurrent:()=>boolean;
 stopped:()=>void;
 invalidateReads:()=>void;
 offline:()=>void;
 phase:(status:string,connecting:boolean,error?:string)=>void;
 catalog:(catalog:SpaceList)=>void;
 ready:()=>void;
 rows:(value:RowsUpdate)=>void;
 favorites:()=>void;
 spaces:()=>void;
 authRequired:()=>void;
 spaceUnavailable:(reason:string)=>void;
};

// One session owns its sockets, pending events, deadlines and retry timers.
// The UI owns profile identity and state; a stopped session cannot publish events.
export function startConnection(profile:Profile,events:ConnectionEvents):()=>void{
 let stopped=false,retries=0,attempt=0;
 let ws:WebSocket|undefined,controller:AbortController|undefined;
 let retryTimer:ReturnType<typeof setTimeout>|undefined,deadline:ReturnType<typeof setTimeout>|undefined;
 let heartbeat:ReturnType<typeof setInterval>|undefined,flushTimer:ReturnType<typeof setTimeout>|undefined,eventTimer:ReturnType<typeof setTimeout>|undefined;
 let buffer:Clip[]=[],queue:(string|Data)[]=[];
 const snapshot=new HistorySnapshot();
 const valid=()=>!stopped&&events.isCurrent();

 function clearAttempt(){
  attempt++;
  controller?.abort();controller=undefined;
  if(deadline!==undefined)clearTimeout(deadline);
  if(heartbeat!==undefined)clearInterval(heartbeat);
  if(flushTimer!==undefined)clearTimeout(flushTimer);
  if(eventTimer!==undefined)clearTimeout(eventTimer);
  deadline=flushTimer=eventTimer=undefined;heartbeat=undefined;
  queue=[];buffer=[];snapshot.clear();
  const old=ws;ws=undefined;
  if(old)try{old.close(1000);}catch{}
 }
 function stop(){
  if(stopped)return;
  stopped=true;clearTimeout(startTimer);events.stopped();clearAttempt();
  if(retryTimer!==undefined)clearTimeout(retryTimer);
  retryTimer=undefined;
 }
 function fail(reason:string){
  if(!valid())return;
  clearAttempt();events.invalidateReads();events.offline();
  if(retries>=2){events.phase("连接失败 · 点击重试",false,reason);return;}
  const delay=1000*Math.pow(2,retries++);
  events.phase("连接失败 · "+delay/1000+" 秒后重试",true,reason);
  retryTimer=setTimeout(()=>{retryTimer=undefined;void connect();},delay);
 }
 function unavailable(reason:string){
  if(!valid())return;
  clearAttempt();events.invalidateReads();events.offline();
  events.spaceUnavailable(reason);
 }
 function authRequired(){if(!valid())return;stop();events.authRequired();}

 async function connect(){
  if(!valid())return;
  clearAttempt();const id=attempt,current=()=>valid()&&id===attempt;
  const ctl=new AbortController();controller=ctl;
  const started=Date.now();let phase="服务可用性检查",ready=false,received=0;
  events.offline();events.phase("正在检查服务",true,"");
  function arm(ms:number){
   if(deadline!==undefined)clearTimeout(deadline);
   deadline=setTimeout(()=>{if(current())fail(phase+"超时"+(phase==="历史同步"?"（已收到 "+received+" 条，未收到同步完成事件）":""));},Math.max(1,Math.min(ms,20000-(Date.now()-started))));
  }
  arm(8000);
  try{
   const info=await verifyProfile(profile,ctl.signal);
   if(!current())return;
   events.catalog(info);
   phase="实时连接";events.phase("正在连接",true);arm(5000);
   const socket=new WebSocket(info.url);ws=socket;
   const owns=()=>current()&&ws===socket;
   function flush(){
    if(flushTimer!==undefined)clearTimeout(flushTimer);
    flushTimer=undefined;
    if(owns()&&buffer.length){const pending=buffer;buffer=[];events.rows(old=>merge(old,pending));}
   }
   socket.onopen=()=>{setTimeout(()=>{
    if(!owns()||ready||phase==="历史同步")return;
    phase="历史同步";events.phase("正在同步历史",true);arm(12000);
   },0);};
   function handle(raw:string){
    if(!owns())return;
    const {event,data}=JSON.parse(raw);
    if(event==="forbidden"){authRequired();return;}
    if(event==="receive"||event==="receiveMulti"){
     const messages=incoming(data,event==="receiveMulti",profile.room);
     if(!ready){received+=messages.length;snapshot.receive(messages);}
     else if(messages.length){for(const message of messages)buffer.push(message);if(flushTimer===undefined)flushTimer=setTimeout(flush,75);}
    }else if(event==="config"&&!ready){
     const initial=snapshot.finish();snapshot.clear();ready=true;
     if(deadline!==undefined)clearTimeout(deadline);
     deadline=undefined;retries=0;
     events.rows(initial);events.ready();
     heartbeat=setInterval(()=>{if(owns())try{socket.send("");}catch{fail("实时连接中断");}},25000);
     events.favorites();events.spaces();
    }else if(event==="revoke"){
     const id=Number(data?.id);
     if(!ready)snapshot.revoke(id);
     else{flush();events.rows(old=>old.filter(x=>x.id!==id));}
    }else if(event==="clearAll"){
     buffer=[];snapshot.clear();
     if(flushTimer!==undefined)clearTimeout(flushTimer);
     flushTimer=undefined;
     if(ready)events.rows([]);
    }else if(event==="update"){
     if(!ready)snapshot.update(data);
     else{flush();events.rows(old=>updateExisting(old,data));}
    }else if(event==="favoritesChanged"&&ready){events.favorites();}
    else if(event==="spacesChanged"&&ready){events.spaces();}
    else if(event==="spaceDeleted"){unavailable("当前空间已删除或不可访问，请选择可用空间");}
   }
   function drain(){
    eventTimer=undefined;
    if(!owns())return;
    try{
     const batch=queue.splice(0,8);
     for(const raw of batch){
      if(!owns())break;
      const text=typeof raw==="string"?raw:raw.toRawString();
      if(typeof text!=="string")throw Error("无效事件");
      handle(text);
     }
    }catch{if(owns())fail("历史或实时消息解析失败");return;}
    if(queue.length&&owns())eventTimer=setTimeout(drain,0);
   }
   socket.onmessage=raw=>{
    if(!owns())return;
    if(queue.length>=512){setTimeout(()=>{if(owns())fail("同步消息队列过载");},0);return;}
    queue.push(raw);if(eventTimer===undefined)eventTimer=setTimeout(drain,0);
   };
   socket.onerror=()=>{setTimeout(()=>{if(owns())fail(ready?"实时连接中断":phase+"失败");},0);};
   socket.onclose=()=>{setTimeout(()=>{if(owns())fail(ready?"实时连接已关闭":phase+"时连接关闭");},0);};
  }catch(e){
   if(!current())return;
   if(e instanceof AuthError){authRequired();return;}
   if(e instanceof MissingSpaceError){unavailable(errorMessage(e));return;}
   fail(phase+"失败："+errorMessage(e));
  }
 }
 const startTimer=setTimeout(()=>{void connect();},0);
 return stop;
}
