// 本机下载库：所有删除均为 FileManager 操作，不持有服务端请求能力。
export const DOWNLOAD_LIMIT=32*1024*1024;
export type Source={base:string;room:string;cache:string;name:string;size?:number};
export type LocalFile={id:string;name:string;size:number;at:number;source?:Source;path?:string;incomplete:boolean};
const ID=/^d-[0-9]{13}-[a-z0-9]{6,24}$/;
const STAGE=/^w-[0-9]{13}-[a-z0-9]{6,24}$/;
function validName(s:unknown):boolean{return typeof s==="string"&&!!s&&s!=="."&&s!==".."&&!/[\\/\x00-\x1f\x7f]/.test(s)&&s.length<=180&&utf8Size(s)<=180;}
function utf8Size(s:string){let bytes=0;for(const c of s){const cp=c.codePointAt(0)||0;bytes+=cp<=0x7f?1:cp<=0x7ff?2:cp<=0xffff?3:4;}return bytes;}
export function safeName(s:string){const raw=s.replace(/[\\/\x00-\x1f\x7f]/g,"_");if(validName(raw))return raw;let n="";for(const c of raw){if(utf8Size(n+c)>180)break;n+=c;}return validName(n)?n:"file";}
function validSource(s:any):s is Source{return !!s&&typeof s.base==="string"&&typeof s.room==="string"&&typeof s.cache==="string"&&!!s.cache&&typeof s.name==="string"&&!!s.name&&(s.size===undefined||(Number.isSafeInteger(s.size)&&s.size>=0));}
export function sameSource(a:Source|undefined,b:Source){return !!a&&a.base===b.base&&a.room===b.room&&a.cache===b.cache&&a.name===b.name&&(a.size===undefined||b.size===undefined||a.size===b.size);}
export class DownloadStore{
 private root:string;
 private writes:Promise<unknown>=Promise.resolve();
 private exclusive<T>(work:()=>Promise<T>):Promise<T>{
  const run=async()=>{await this.ensure(true);const lock=this.root+"/.mutation-lock";let held=false;
   try{for(let attempt=0;attempt<25;attempt++){try{await FileManager.createDirectory(lock,false);held=true;break;}catch(e){if(await FileManager.isLink(lock)||!(await FileManager.isDirectory(lock)))throw e;if(attempt===24)throw Error("本机下载库正被其他实例使用，或存在异常退出留下的锁。");await new Promise<void>(resolve=>setTimeout(resolve,80));}}
    if(!held)throw Error("无法取得本机下载锁");return await work();
   }finally{if(held){if(await FileManager.isLink(lock)||!(await FileManager.isDirectory(lock))||(await this.children(lock)).length!==0)throw Error("本机下载锁异常，未自动删除");await FileManager.remove(lock);}}
  };
  const next=this.writes.then(run,run);this.writes=next.then(()=>undefined,()=>undefined);return next;
 }
 // 只在用户已结束其他实例后调用；不进行自动超时抢锁。
 async resetLock(){if(!(await this.ensure(false)))return false;const lock=this.root+"/.mutation-lock";if(await FileManager.isLink(lock))throw Error("锁路径异常");if(!(await FileManager.exists(lock)))return false;if(!(await FileManager.isDirectory(lock))||(await this.children(lock)).length!==0)throw Error("锁目录异常");await FileManager.remove(lock);return true;}
 async withFile<T>(id:string,work:(item:LocalFile)=>Promise<T>):Promise<T>{return this.exclusive(async()=>{const item=await this.get(id);if(!item?.path||item.incomplete)throw Error("本机文件不存在或不完整");return work(item);});}
 constructor(root=FileManager.appGroupDocumentsDirectory+"/cloud-clip-downloads-v1"){this.root=root;}
 private async ensure(create:boolean){if(await FileManager.isLink(this.root))throw Error("下载目录异常");if(!(await FileManager.exists(this.root))){if(!create)return false;try{await FileManager.createDirectory(this.root,false);}catch(e){if(!(await FileManager.isDirectory(this.root)))throw e;}}if(await FileManager.isLink(this.root)||!(await FileManager.isDirectory(this.root)))throw Error("下载目录异常");return true;}
 private folder(id:string){if(!ID.test(id))throw Error("无效本地下载标识");return this.root+"/"+id;}
 private async children(root:string){const prefix=root.replace(/\/+$/,"")+"/";const entries=await FileManager.readDirectory(root,false);const results:string[]=[];for(const entry of entries){const name=entry.startsWith(prefix)?entry.slice(prefix.length):entry;if(!name||name==="."||name===".."||/[\\/\x00-\x1f]/.test(name))throw Error("下载目录包含异常路径");results.push(prefix+name);}return results;}
 private async inspect(id:string):Promise<LocalFile|null>{
  const folder=this.folder(id);if(await FileManager.isLink(folder)||!(await FileManager.isDirectory(folder)))return null;
  const meta=folder+"/meta.json",dir=folder+"/payload";let size=0;let paths:string[]=[];
  if(!(await FileManager.isLink(dir))&&await FileManager.isDirectory(dir)){
   paths=await this.children(dir);
   for(const path of paths){if(!(await FileManager.isLink(path))&&await FileManager.isFile(path))size+=(await FileManager.stat(path)).size;}
  }
  const incomplete:LocalFile={id,name:"未完成的下载",size,at:Number(id.slice(2,15)),incomplete:true};
  try{
   if(await FileManager.isLink(meta)||!(await FileManager.isFile(meta)))return incomplete;
   if((await FileManager.stat(meta)).size>65536)return incomplete;
   const m=JSON.parse(await FileManager.readAsString(meta));
   if(!validSource(m.source)||!validName(m.filename)||!Number.isSafeInteger(m.size)||m.size<0||!Number.isFinite(m.at))return incomplete;
   const path=dir+"/"+m.filename;
   if(paths.length!==1||paths[0]!==path||await FileManager.isLink(path)||!(await FileManager.isFile(path))||size!==m.size)return incomplete;
   return {id,name:m.source.name,size,at:m.at,source:m.source,path,incomplete:false};
  }catch{return incomplete;}
 }
 private async scan(paths:string[]):Promise<LocalFile[]>{const results:LocalFile[]=[];for(const path of paths){const id=path.slice(path.lastIndexOf("/")+1);if(!ID.test(id))continue;const entry=await this.inspect(id);if(entry)results.push(entry);}return results.sort((a,b)=>b.at-a.at);}
 async list():Promise<LocalFile[]>{return await this.ensure(false)?this.scan(await this.children(this.root)):[];}
 async snapshot(){if(!await this.ensure(false))return {files:[],pending:0,locked:false};const entries=await this.children(this.root);const lock=this.root+"/.mutation-lock";if(await FileManager.isLink(lock))throw Error("锁路径异常");return {files:await this.scan(entries),pending:entries.filter(p=>STAGE.test(p.slice(p.lastIndexOf("/")+1))).length,locked:await FileManager.isDirectory(lock)};}
 async get(id:string){if(!ID.test(id)||!(await this.ensure(false)))return null;return this.inspect(id);}
 async find(source:Source,preferredId?:string){if(preferredId){const item=await this.get(preferredId);if(item&&!item.incomplete&&sameSource(item.source,source))return item;}return (await this.list()).find(x=>!x.incomplete&&sameSource(x.source,source));}
 async put(source:Source,data:Data):Promise<LocalFile>{return this.exclusive(()=>this.putInternal(source,data));}
 private async putInternal(source:Source,data:Data):Promise<LocalFile>{
  if(!validSource(source)||data.size>DOWNLOAD_LIMIT||source.size!==undefined&&data.size!==source.size)throw Error("下载大小与服务器记录不符，未保存");
  await this.ensure(true);const existing=await this.find(source);if(existing)return existing;
  const id="d-"+Date.now()+"-"+Math.random().toString(36).slice(2).padEnd(10,"0");
  const folder=this.folder(id),stage=this.root+"/w-"+id.slice(2);if(await FileManager.exists(folder)||await FileManager.isLink(folder)||await FileManager.exists(stage)||await FileManager.isLink(stage))throw Error("本地下载标识冲突");
  const filename=safeName(source.name);let published=false;
  try{await FileManager.createDirectory(stage+"/payload",true);const path=stage+"/payload/"+filename;await FileManager.writeAsData(path,data);if((await FileManager.stat(path)).size!==data.size)throw Error("下载文件写入验证失败");await FileManager.writeAsString(stage+"/meta.json",JSON.stringify({source,filename,size:data.size,at:Date.now()}));await FileManager.rename(stage,folder);published=true;const saved=await this.inspect(id);if(!saved||saved.incomplete)throw Error("下载文件写入验证失败");return saved;}catch(e){await this.removeFolder(published?folder:stage).catch(()=>{});throw e;}
 }
 async remove(id:string){return this.exclusive(()=>this.removeInternal(id));}
 private async removeInternal(id:string){const folder=this.folder(id);if(!(await this.ensure(false)))return;await this.removeFolder(folder);}
 private async removeFolder(folder:string){const name=folder.slice(folder.lastIndexOf("/")+1);if(folder!==this.root+"/"+name||(!ID.test(name)&&!STAGE.test(name)))throw Error("拒绝删除异常路径");if(await FileManager.isLink(folder))throw Error("拒绝删除异常路径");if(!(await FileManager.exists(folder)))return; if(!(await FileManager.isDirectory(folder)))throw Error("拒绝删除非下载目录");
  // 仅移除受控的文件和目录；拒绝未知文件、符号链接及嵌套目录。
  const top=await this.children(folder);for(const path of top){if(await FileManager.isLink(path))throw Error("拒绝清理符号链接");const name=path.slice(path.lastIndexOf("/")+1);if(name==="meta.json"){if(!(await FileManager.isFile(path)))throw Error("下载元数据异常");}else if(name==="payload"){if(!(await FileManager.isDirectory(path)))throw Error("下载文件目录异常");for(const child of await this.children(path)){if(await FileManager.isLink(child)||!(await FileManager.isFile(child)))throw Error("下载文件路径异常");}}else throw Error("发现非下载文件，已拒绝清理");}
  await FileManager.remove(folder);if(await FileManager.exists(folder))throw Error("本地文件未成功清理");
 }
 async clear(confirmed?:LocalFile[]){return this.exclusive(async()=>{const entries=confirmed||await this.list();let count=0,freed=0,failed=0;for(const x of entries){try{const current=await this.get(x.id);if(!current)continue;await this.removeInternal(x.id);count++;freed+=current.size;}catch{failed++;}}return {count,freed,failed};});}
 async stageIds(){if(!(await this.ensure(false)))return [];return (await this.children(this.root)).map(p=>p.slice(p.lastIndexOf("/")+1)).filter(id=>STAGE.test(id));}
 async discardStages(ids:string[]){return this.exclusive(async()=>{const current=await this.stageIds();let count=0,failed=0;for(const id of new Set(ids)){if(!STAGE.test(id)||!current.includes(id))continue;try{await this.removeFolder(this.root+"/"+id);count++;}catch{failed++;}}return {count,failed};});}
}
