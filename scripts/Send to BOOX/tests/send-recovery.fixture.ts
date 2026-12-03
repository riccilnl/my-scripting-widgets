const setTimeout = (callback: () => void, _milliseconds: number) => { callback(); return 0 }

type Scenario={writes:(number|string)[]; reads:(number|string)[]; receipt?:any; mismatch?:boolean; expired?:boolean; head?:number; headSize?:string; accountCode?:number; accountStatus?:number; requireVerified?:boolean; syncCode?:number}
let scenario:Scenario={writes:[],reads:[]}
let calls:string[]=[], docs:any[]=[]
let simulatedDoc:any=null
let accountVerified=false
function reply(status:number,payload:any={},raw?:string){
  return {status,ok:status>=200&&status<300,text:async()=>raw??(status>=500?"<html>502 Bad Gateway</html>":JSON.stringify(payload)),json:async()=>payload,headers:{get:(name:string)=>name==="content-length"?(scenario.headSize??"4"):null}}
}
const fetch=async (url:string,opts:any={})=>{
  if(scenario.requireVerified && (url.includes("/api/1/config/")||url.includes("/api/1/users/syncToken")) && !accountVerified) throw Error("credentials before completed account check")
  if(url.includes("/api/1/config/stss")){calls.push("sts");return reply(200,{result_code:0,data:ctx().sts})}
  if(url.includes("/api/1/config/buckets")){calls.push("bucket");return reply(200,{result_code:0,data:{"onyx-cloud":ctx().bucket}})}
  if(url.includes("/api/1/users/me")){calls.push("account");await Promise.resolve();accountVerified=!scenario.mismatch&&(scenario.accountCode??0)===0&&(scenario.accountStatus??200)===200;return reply(scenario.accountStatus??200,{data:{uid:scenario.mismatch?"other":"test"},result_code:scenario.accountCode??0})}
  if(url.includes("/api/1/users/syncToken")){calls.push("session");return reply(200,{data:{session_id:"fresh",cookie_name:"SGSession"},result_code:scenario.syncCode??0})}
  if(url.includes("/neocloud/_bulk_docs")){
    calls.push("write");const body=JSON.parse(opts.body);docs.push(body);const response=scenario.writes.shift()??200
    if(response===200){simulatedDoc=body.docs[0];return reply(200,[{id:simulatedDoc._id,rev:simulatedDoc._rev,ok:true}])}
    if(response==="empty"){simulatedDoc=body.docs[0];return reply(200,[])}
    if(response==="invalid")return reply(200,{},"bad upstream")
    if(response==="committed"){simulatedDoc=body.docs[0];return reply(502)}
    return reply(Number(response))
  }
  if(url.includes("/neocloud/")){
    calls.push("read");const response=scenario.reads.shift()??(simulatedDoc?200:404)
    if(response==="deleted")return reply(404,{error:"not_found",reason:"deleted"})
    if(response==="html404")return reply(404,{},"<html>404</html>")
    if(response===404)return reply(404,{error:"not_found",reason:"missing"})
    return reply(Number(response),simulatedDoc)
  }
  if(url.includes("/api/1/push/saveAndPush")){calls.push("register");return reply(200,scenario.receipt??{result_code:0,data:{}})}
  if(opts.method==="HEAD"){calls.push("head");return reply(scenario.head??200)}
  if(opts.method==="PUT"){calls.push("upload");return reply(200)}
  throw Error("unexpected mock endpoint")
}
const session:BooxSession={uid:"test",token:"mock",email:"mock",region:"cn"}
const ctx=():UploadContext=>({sts:{AccessKeyId:"mock",AccessKeySecret:"mock",SecurityToken:"mock",Expiration:new Date(Date.now()+(scenario.expired?30000:900000)).toISOString()},bucket:{bucket:"mock",region:"oss-cn-hangzhou"},sync:{session_id:"old",cookie_name:"SGSession"},stsReceivedAt:Date.now(),successCode:0})
const send=(name:string)=>sendPreparedFileWithContext({fileData:stringData("mock"),filename:name+".epub",size:4,ext:"epub",mime:"application/epub+zip"},session,ctx())
const key=(name:string)=>JSON.stringify(["cn","test","test/push/"+md5Hex(stringData("mock"))+".epub",name+".epub",4])
function assert(x:unknown,msg:string){if(!x)throw Error(msg)}
const eq=(actual:unknown,expected:unknown)=>assert(JSON.stringify(actual)===JSON.stringify(expected),JSON.stringify({actual,expected}))
function setup(s:Scenario){scenario=s;calls=[];docs=[];simulatedDoc=null;accountVerified=false}
async function fail(f:()=>Promise<unknown>,part:string){let message="";try{await f()}catch(e){message=friendlyError(e)}assert(message.includes(part),"unexpected failure: "+message);assert(!message.includes("<html>"),"raw HTML")}
async function mainTest(){
  const passed:string[]=[]
  saveSession(session)
  const phase=Keychain.get("regression_phase")
  if(phase==="resume"){
    setup({writes:[200],reads:[404]});await send("cross-runtime");eq(calls,["account","session","read","write","register"]);assert(!readPending(key("cross-runtime")),"journal not cleared");passed.push("cross-runtime resume no upload");Keychain.remove("regression_phase");Script.exit(JSON.stringify({passed,total:passed.length}));return
  }
  for(const name of ["normal","committed","replay","empty","invalid","html404","badcode","nocode","expired","expired-sts","cross-runtime","read-502","outage","history","expired-outage","expired-deleted","expired-size","expired-current","expired-conflict"]) Keychain.remove(journalKey(key(name)))
  setup({writes:[],reads:[],requireVerified:true});await getUploadContext(session)
  eq(calls,["account","sts","bucket","session"]);passed.push("account check completes before credentials")
  setup({writes:[],reads:[],mismatch:true});await fail(()=>getUploadContext(session),"UID");eq(calls,["account"]);passed.push("UID mismatch stops before credentials")
  setup({writes:[],reads:[],accountCode:12});await fail(()=>getUploadContext(session),"UID");eq(calls,["account"]);passed.push("account business error stops before credentials")
  setup({writes:[],reads:[],accountStatus:502});await fail(()=>getUploadContext(session),"502");eq(calls,["account"]);passed.push("failed account check preserves session and stops")
  assert(loadSession()?.token===session.token,"account check cleared token")
  setup({writes:[],reads:[],syncCode:9});await fail(()=>getSyncSession(session),"有效");eq(calls,["session"]);passed.push("sync token business error blocked")
  setup({writes:[200],reads:[]});await send("normal");eq(calls,["upload","write","register"]);passed.push("normal")
  setup({writes:["committed"],reads:[200]});await send("committed");eq(calls,["upload","write","account","session","read","register"]);passed.push("commit hidden by 502")
  setup({writes:[502,200],reads:[404]});await send("replay");eq(calls,["upload","write","account","session","read","write","register"]);eq(docs[0],docs[1]);passed.push("exact revision replay")
  setup({writes:[502,200],reads:[502]});await send("read-502");eq(calls,["upload","write","account","session","read","write","register"]);eq(docs[0],docs[1]);passed.push("verification outage allows exact replay")
  setup({writes:[502,502,502],reads:[502,502,502]});await fail(()=>send("outage"),"502");eq(calls,["upload","write","account","session","read","write","account","session","read","write","read"]);eq(docs[0],docs[1]);eq(docs[0],docs[2]);assert(!calls.includes("register"),"ambiguous registration");passed.push("full outage preserves exact revision and never registers")
  setup({writes:["empty"],reads:[200]});await send("empty");eq(calls,["upload","write","read","register"]);passed.push("empty acknowledgement verified")
  setup({writes:["invalid"],reads:[404]});await fail(()=>send("invalid"),"写入结果未确认");eq(calls,["upload","write","read"]);passed.push("invalid response fails closed")
  setup({writes:[502],reads:["html404"]});await fail(()=>send("html404"),"404");eq(calls,["upload","write","account","session","read"]);passed.push("HTML 404 never replayed")
  setup({writes:[200],reads:[],receipt:{result_code:123,data:{}}});await fail(()=>send("badcode"),"推送登记结果未确认");await fail(()=>send("badcode"),"不会重复登记或上传");eq(calls,["upload","write","register"]);passed.push("business error and registration lock")
  setup({writes:[200],reads:[],receipt:{data:{}}});await fail(()=>send("nocode"),"推送登记结果未确认");passed.push("missing business code")
  async function prepare(name:string,expired=false){
    setup({writes:[502,502,502],reads:[502,502,502]});await fail(()=>send(name),"502")
    const pending=readPending(key(name))!;assert(pending,"no pending")
    if(expired){pending.expiresAt=Date.now()-1;savePending(key(name),pending)}
    return pending
  }
  const oldHistory=await prepare("history")
  const historyId=journalKey(key("history"))
  const row=loadPendingHistory().find(item=>item.recoveryId===historyId)
  assert(row?.canRetry&&row.name==="history.epub","legacy journal not listed")
  setup({writes:[200],reads:[404]});await retryPendingSend(historyId)
  eq(calls,["account","sts","bucket","session","account","session","read","write","register"])
  eq(docs[0].docs[0]._id,oldHistory.docId);eq(docs[0].docs[0]._rev,oldHistory.rev)
  assert(!readPending(key("history")),"journal not cleaned");passed.push("history retry no file access or upload")
  const exp=await prepare("expired",true)
  setup({writes:[200],reads:[404]});await retryPendingSend(journalKey(key("expired")))
  eq(calls,["account","sts","bucket","session","account","session","read","head","write","register"])
  const renewed=docs[0].docs[0]
  eq(renewed._id,exp.docId);eq(renewed._revisions.start,2);eq(renewed._revisions.ids[1],exp.revHash)
  assert(renewed._rev.startsWith("2-")&&renewed._rev!==exp.rev,"renewal revision")
  assert(!calls.includes("upload"),"renewal uploaded")
  passed.push("expired signature renews same document after confirmed absence")
  const existing=await prepare("expired-current",true)
  const current=docs[0].docs[0];setup({writes:[200],reads:[200]});simulatedDoc=current
  await retryPendingSend(journalKey(key("expired-current")));eq(docs[0].docs[0]._id,existing.docId);eq(docs[0].docs[0]._revisions.ids[1],existing.revHash)
  passed.push("expired current document renews same lineage")
  const outage=await prepare("expired-outage",true)
  setup({writes:[],reads:[502]});await fail(()=>retryPendingSend(journalKey(key("expired-outage"))),"502")
  assert(!calls.includes("write")&&!calls.includes("head")&&!calls.includes("register"),"outage wrote")
  eq(readPending(key("expired-outage"))!.rev,outage.rev);passed.push("expired outage does not mutate journal")
  await prepare("expired-deleted",true);setup({writes:[],reads:["deleted"]})
  await fail(()=>retryPendingSend(journalKey(key("expired-deleted"))),"404");assert(!calls.includes("write")&&!calls.includes("head"),"deleted wrote");passed.push("deleted document not recreated")
  await prepare("expired-size",true);setup({writes:[],reads:[404],headSize:"9"})
  await fail(()=>retryPendingSend(journalKey(key("expired-size"))),"大小");assert(!calls.includes("write"),"wrong object wrote");passed.push("mismatched OSS size blocked")
  await prepare("expired-conflict",true);const other=docs[0].docs[0];setup({writes:[],reads:[200]});simulatedDoc={...other,_rev:"3-other"}
  await fail(()=>retryPendingSend(journalKey(key("expired-conflict"))),"已变化");assert(!calls.includes("write"),"conflict wrote");passed.push("unrelated revision blocked")
  setup({writes:[],reads:[]});await fail(()=>retryPendingSend(journalKey(key("badcode"))),"登记结果未确认");eq(calls,[]);passed.push("uncertain registration blocked from history")
  saveSession({...session,region:"us"});assert(!loadPendingHistory().length,"other region leaked journals")
  await fail(()=>retryPendingSend(journalKey(key("outage"))),"不属于");eq(calls,[])
  saveSession(session);passed.push("account and region scoped history")
  const historyRecord={name:"test",time:1,ok:false,recoveryId:historyId}
  addRecentSend(historyRecord);addRecentSend({...historyRecord,time:2,ok:true})
  eq(loadRecentSends().filter(item=>item.recoveryId===historyId).length,1);passed.push("same history record updated after success")
  setup({writes:[],reads:[],expired:true});await fail(()=>send("expired-sts"),"过期");eq(calls,[]);passed.push("STS expiry respected")
  const unknown=ctx();delete unknown.sts.Expiration;const dl=signatureDeadlines(unknown);assert(dl.recoveryExpiry<=unknown.stsReceivedAt+300000,"recovery cap");assert(dl.urlExpiry>Date.now()+9000000,"initial URL compatibility");passed.push("unknown STS conservative recovery")
  const first=summarizeShareAttempt(2,0,["/a","/b"],[{path:"/a",name:"a",ok:false,retryable:false},{path:"/b",name:"b",ok:false}]);eq(first.remainingPaths,["/b"]);eq(first.blockedFailures.length,1);const next=summarizeShareAttempt(2,0,["/b"],[{path:"/b",name:"b",ok:true}],first.blockedFailures);eq(next.completed,1);eq(next.remainingPaths,[]);eq(next.failures.length,1);assert(next.message.includes("1/2"),"mixed summary");passed.push("mixed retry and blocked count")
  setup({writes:[502,502,502],reads:[502,502,502]});await fail(()=>send("cross-runtime"),"502");assert(readPending(key("cross-runtime")),"journal absent");assert(Keychain.set("regression_phase","resume",{accessibility:"first_unlock_this_device"}),"phase persistence");passed.push("journal persisted")
  Script.exit(JSON.stringify({passed,total:passed.length}))
}
mainTest().catch(e=>Script.exit(JSON.stringify({error:friendlyError(e),calls})))




