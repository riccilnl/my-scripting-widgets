import { DownloadStore, Source } from "../downloads";
export async function selfTest(){
 const root=FileManager.appGroupDocumentsDirectory+"/cloud-clip-local-test-"+Date.now()+"-"+Math.random().toString(36).slice(2);
 if(await FileManager.exists(root)||await FileManager.isLink(root))throw Error("测试目录冲突");
 const store=new DownloadStore(root);const a:Source={base:"http://test.invalid",room:"default",cache:"a",name:"../test.txt",size:3};
 try{
 const abc=Data.fromString("abc"),xyz=Data.fromString("xyz");if(!abc||!xyz)throw Error("测试数据创建失败");
 const peer=new DownloadStore(root);const [first,reuse]=await Promise.all([store.put(a,abc),peer.put(a,abc)]);const other=await store.put({...a,room:"other"},xyz);
 const before=await store.list();let rejected=false;try{await store.remove("../");}catch{rejected=true;}
 let wrongSize=false;try{await store.put({...a,cache:"bad",size:4},abc);}catch{wrongSize=true;}
 const verified=!!first.path&&(await FileManager.readAsString(first.path))==="abc";
 await store.remove(first.id);const after=await store.list();
 const later=await store.put({...a,cache:"later"},abc);const all=await store.clear(after);const remaining=await store.list();
 const snapshotSafe=all.count===1&&all.freed===3&&all.failed===0&&remaining.length===1&&remaining[0].id===later.id;
 const stageId="w-"+Date.now()+"-teststage";const stage=root+"/"+stageId;
 await FileManager.createDirectory(stage+"/payload",true);await FileManager.writeAsData(stage+"/payload/test.txt",abc);
 const stagedHidden=(await store.list()).every(x=>x.id!==stageId)&&(await store.stageIds()).includes(stageId);
 const stageResult=await store.discardStages([stageId]);const stageCleaned=stageResult.count===1&&stageResult.failed===0&&!(await FileManager.exists(stage));
 let previewHeld=false,releasePreview:()=>void=()=>{};const gate=new Promise<void>(resolve=>{releasePreview=resolve;});let signal:()=>void=()=>{};const entered=new Promise<void>(resolve=>{signal=resolve;});const preview=store.withFile(later.id,async item=>{previewHeld=!!item.path;signal();await gate;});await entered;const removing=peer.remove(later.id);await new Promise<void>(resolve=>setTimeout(resolve,150));const previewProtected=previewHeld&&!!(await store.get(later.id));releasePreview();await Promise.all([preview,removing]);const finish=await store.clear();
 const lock=root+"/.mutation-lock";await FileManager.createDirectory(lock,false);const recovery=await store.locked()&&await store.resetLock()&&!(await store.locked())&&!(await store.resetLock());
 return {verified,reuse:first.id===reuse.id,isolated:first.id!==other.id&&before.length===2&&after.length===1&&after[0].id===other.id,pathRejected:rejected,wrongSize,snapshotSafe,stagedHidden,stageCleaned,previewProtected,recovery,cleared:finish.count===0&&finish.failed===0&&(await store.list()).length===0&&(await store.pendingStages())===0};
 }finally{await store.clear().catch(()=>{});await store.stageIds().then(ids=>store.discardStages(ids)).catch(()=>{});if(await FileManager.exists(root)&&!(await FileManager.isLink(root))&&await FileManager.isDirectory(root)&&(await FileManager.readDirectory(root,false)).length===0)await FileManager.remove(root);}
}
