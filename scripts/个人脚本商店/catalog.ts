import { fetch } from "scripting"
export const REPO = "riccilnl/my-scripting-widgets"
const API = "https://api.github.com/repos/" + REPO
const RAW = "https://raw.githubusercontent.com/" + REPO + "/"
const KEY = "personal-store.catalog.v2"
const LIMIT = 24 * 1024 * 1024
export type Meta = {name:string; title:string; description:string; version:string; icon:string; changelog:string; aliases:string[]}
export type Item = {id:string; file:string; sha:string; size:number; meta:Meta|null; error?:string}
export type Catalog = {items:Item[]; checkedAt:number; commit:string}
export type Local = {folder:string; name:string; version:string; url:string}
export type Status = "install"|"update"|"open"|"newer"|"unknown"|"ambiguous"|"renamed"
const str = (x:unknown) => typeof x === "string" ? x.trim() : ""
const join=(a:string,b:string)=>a.replace(/\/+$/,"")+"/"+b
const safeName=(x:string)=>!!x&&!x.startsWith(".")&&!/[\/\\\x00-\x1f]/.test(x)
export const rawURL=(file:string,ref="refs/heads/main")=>RAW+ref+"/"+encodeURIComponent(file)
export const packageName=(file:string)=>file.slice(0,-".scripting".length)
export function compareVersions(a:string,b:string):number|null {
 const parse=(v:string)=>/^[vV]?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim())
 const x=parse(a),y=parse(b)
 if(!x||!y) return null
 const A=x[1].split(".").map(Number),B=y[1].split(".").map(Number)
 if([...A,...B].some(n=>!Number.isSafeInteger(n)))return null
 for(let i=0;i<Math.max(A.length,B.length);i++){const d=(A[i]||0)-(B[i]||0);if(d)return Math.sign(d)}
 if(!x[2]||!y[2])return x[2]? -1 : y[2]?1:0
 const X=x[2].split("."),Y=y[2].split(".")
 for(let i=0;i<Math.max(X.length,Y.length);i++){
 if(X[i]===undefined)return -1;if(Y[i]===undefined)return 1
 if(X[i]===Y[i])continue
 const n=/^\d+$/.test(X[i]),m=/^\d+$/.test(Y[i])
 if(n&&m){const a=X[i].replace(/^0+/,"")||"0",b=Y[i].replace(/^0+/,"")||"0";if(a===b)continue;return a.length!==b.length?Math.sign(a.length-b.length):a>b?1:-1}
 if(n!==m)return n?-1:1
 return X[i]>Y[i]?1:-1
 }
 return 0
}
function readManifest(path:string):any{
 if(!FileManager.isFileSync(path)||FileManager.isLinkSync(path)||FileManager.statSync(path).size>65536)throw Error("无效的 script.json")
 return JSON.parse(FileManager.readAsStringSync(path))
}
function metadata(m:any,log:string,aliases:string[]):Meta {
 if(!m||!safeName(str(m.name)))throw Error("安装包缺少有效名称")
 return {name:str(m.name),title:str(m.localizedNames?.zh)||str(m.name),description:str(m.localizedDescriptions?.zh)||str(m.description),version:str(m.version),icon:str(m.icon),changelog:log||str(m.changelog),aliases:Array.from(new Set([...aliases,str(m.name)].filter(Boolean)))}
}
export function scanLocal():{items:Local[];error:string}{
 const items:Local[]=[]
 let skipped=0
 try{
 const root=FileManager.scriptsDirectory.replace(/\/+$/,"")
 for(const raw of FileManager.readDirectorySync(root)){
 const folder=raw.startsWith(root+"/")?raw.slice(root.length+1):raw
 if(!safeName(folder))continue
 const path=join(root,folder)
 try{
 if(!FileManager.isDirectorySync(path)||FileManager.isLinkSync(path))continue
 if(!FileManager.existsSync(join(path,"script.json")))continue
 const m=readManifest(join(path,"script.json"))
 items.push({folder,name:str(m.name)||folder,version:str(m.version),url:str(m.remoteResource?.url)})
 }catch{skipped++}
 }
 return {items,error:skipped?"有 "+skipped+" 个本地脚本无法读取，安装状态可能不完整":""}
 }catch(e){return {items,error:"无法读取本地脚本："+String(e)}}
}
function matchesURL(url:string,file:string):boolean{
 try{
 const decoded=decodeURIComponent(url).split("?")[0]
 return [RAW+"refs/heads/main/"+file,RAW+"main/"+file,"https://github.com/"+REPO+"/raw/main/"+file,"https://github.com/"+REPO+"/raw/refs/heads/main/"+file].includes(decoded)
 }catch{return false}
}
export function resolve(item:Item,local:Local[],localError=""):{status:Status;local:Local|null}{
 const name=item.meta?.name||packageName(item.file)
 const aliases=new Set([name,packageName(item.file),...(item.meta?.aliases||[])])
 const matches=local.filter(l=>aliases.has(l.name)||aliases.has(l.folder)||matchesURL(l.url,item.file))
 if(matches.length>1)return {status:"ambiguous",local:null}
 const l=matches[0]||null
 if(!l)return {status:localError?"unknown":"install",local:null}
 if(!item.meta?.version||!l.version)return {status:"unknown",local:l}
 const cmp=compareVersions(item.meta.version,l.version)
 return {status:cmp===null?"unknown":cmp>0?(l.folder===name?"update":"renamed"):cmp<0?"newer":"open",local:l}
}
export function readCache():Catalog|null{
 try{const x=Storage.get<Catalog>(KEY);return x&&Array.isArray(x.items)&&typeof x.commit==="string"?x:null}catch{return null}
}
async function request(url:string){
 const r=await fetch(url,{timeout:25,headers:{"Accept":"application/json","User-Agent":"Ricci-Personal-Scripts"}})
 if(!r.ok)throw Error("GitHub HTTP "+r.status)
 return r
}
async function clean(path:string){try{if(await FileManager.exists(path))await FileManager.remove(path)}catch{}}
async function readPackage(file:string,size:number,commit:string):Promise<Meta>{
 if(size<=0||size>LIMIT)throw Error("安装包超出读取上限")
 const temp=join(FileManager.temporaryDirectory,"personal-store-"+Date.now()+"-"+Math.random().toString(36).slice(2))
 const zip=temp+".zip",stage=temp+"-stage"
 try{
 const r=await fetch(rawURL(file,commit),{timeout:45})
 if(!r.ok)throw Error("下载 HTTP "+r.status)
 const bytes=await r.bytes()
 if(bytes.length!==size||bytes.length>LIMIT)throw Error("安装包大小不一致")
 await FileManager.writeAsBytes(zip,bytes)
 await Archive.extractZip({sourcePath:zip,destinationPath:stage,overwrite:"error",maxEntries:4000,maxEntryUncompressedBytes:LIMIT,maxUncompressedBytes:96*1024*1024,maxExpansionRatio:1000})
 const roots=[stage]
 for(const raw of FileManager.readDirectorySync(stage)){
 const n=raw.startsWith(stage+"/")?raw.slice(stage.length+1):raw
 if(!safeName(n)||n==="__MACOSX")continue
 const dir=join(stage,n)
 if(FileManager.isDirectorySync(dir)&&!FileManager.isLinkSync(dir))roots.push(dir)
 }
 const candidates=roots.filter(x=>FileManager.existsSync(join(x,"script.json")))
 if(candidates.length!==1)throw Error("安装包清单缺失或不唯一")
 const root=candidates[0],m=readManifest(join(root,"script.json"))
 const entry=str(m.entry)||"index.tsx"
 if(!safeName(entry)||!FileManager.isFileSync(join(root,entry)))throw Error("缺少有效入口")
 let log=""
 for(const f of ["CHANGELOG.md","changelog.md","CHANGELOG.txt"]){
 const path=join(root,f)
 if(FileManager.existsSync(path)&&FileManager.isFileSync(path)&&!FileManager.isLinkSync(path)&&FileManager.statSync(path).size<=65536){log=FileManager.readAsStringSync(path).slice(0,12000);break}
 }
 return metadata(m,log,[packageName(file),root===stage?"":root.slice(stage.length+1)])
 }finally{await clean(zip);await clean(stage)}
}
export async function loadCatalog(progress:(done:number,total:number)=>void=()=>{},allowRead=true):Promise<Catalog>{
 const old=readCache()
 const head=await (await request(API+"/commits/main")).json()
 const commit=str(head?.sha)
 if(!/^[a-f0-9]{40}$/.test(commit))throw Error("无效仓库提交")
 const root=await (await request(API+"/contents?ref="+commit)).json()
 if(!Array.isArray(root))throw Error("无效仓库目录")
 const items:Item[]=root.filter((x:any)=>x?.type==="file"&&typeof x.name==="string"&&safeName(x.name)&&x.name.endsWith(".scripting")&&typeof x.sha==="string"&&Number.isSafeInteger(x.size)).map((x:any)=>({id:packageName(x.name),file:x.name,sha:x.sha,size:x.size,meta:null}))
 items.sort((a,b)=>a.file.localeCompare(b.file,"zh-Hans-CN"))
 // Use the index only when it describes the exact published blob.
 const indexed=new Map<string,Item>()
 try{
 const index=await (await request(rawURL("catalog.json",commit))).json()
 if(index?.schema===1&&Array.isArray(index.items))for(const x of index.items){
 if(x&&typeof x.file==="string"&&x.id===packageName(x.file)&&x.meta&&typeof x.meta.name==="string"&&typeof x.meta.title==="string"&&typeof x.meta.description==="string"&&typeof x.meta.version==="string"&&typeof x.meta.icon==="string"&&typeof x.meta.changelog==="string"&&Array.isArray(x.meta.aliases)&&x.meta.aliases.every((v:unknown)=>typeof v==="string"))indexed.set(x.file,x)
 }
 }catch{/* Stale/absent index is recoverable using actual packages. */}
 let next=0,done=0;progress(0,items.length)
 async function worker(){
 while(next<items.length){
 const item=items[next++]
 const prior=old?.items.find(x=>x.file===item.file&&x.sha===item.sha&&x.meta)
 const entry=indexed.get(item.file)
 try{if(entry?.sha===item.sha&&entry.size===item.size&&entry.meta)item.meta=entry.meta;else if(prior?.meta)item.meta=prior.meta;else if(allowRead)item.meta=await readPackage(item.file,item.size,commit);else item.error="尚未授予文件系统权限"}
 catch(e){item.error=String(e)}
 progress(++done,items.length)
 }
 }
 await Promise.all(Array.from({length:Math.min(3,items.length)},()=>worker()))
 const result={items,commit,checkedAt:Date.now()}
 try{Storage.set(KEY,result)}catch{}
 return result
}
