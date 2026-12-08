import { PROFILES, loadSelection, saveSelection, sanitizeNames, isControlScript, type Scan, type WidgetScriptItem } from "./shared"
import { checkRenamedIcon, stageRenamedIcon, finishRenamedIcon, hasCustomIcon, readCustomIcon, inspectIconDirectories, prepareIcon, saveCustomIcon, removeCustomIcon } from "./icon-cache"

const HINTS="script-launcher:rename-hints:v1"
const JOURNAL="script-launcher:rename-journal:v1"
type Groups=string[][]
type Plan={version:1;from:string;to:string;before:Groups;after:Groups;hadIcon:boolean}
type Hint={name:string;signature:string}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
const validName=(s:unknown):s is string=>typeof s==="string"&&s.length<=512&&sanitizeNames([s]).length===1&&!isControlScript(s)
function complete(scan:Scan) {if(scan.error||scan.skipped)throw new Error("脚本目录读取不完整，暂不能迁移")}
function groupNames(scan:Scan):Groups {
  const states=PROFILES.map(p=>loadSelection(p,scan))
  if(states.some(s=>s.error!==null))throw new Error("部分分组读取失败，未修改配置")
  return states.map(s=>s.names)
}
export function renameGroups(before:Groups,from:string,to:string):Groups {
  if(!validName(from)||!validName(to)||from===to||before.length!==PROFILES.length||!before.some(g=>g.includes(from)))throw new Error("改名迁移参数无效")
  if(before.some(g=>g.includes(from)&&g.includes(to)))throw new Error("同一分组中已有新名称，请先处理重复入口")
  return before.map(g=>g.map(n=>n===from?to:n))
}
function validGroups(v:unknown):v is Groups {
  return Array.isArray(v)&&v.length===PROFILES.length&&v.every(g=>Array.isArray(g)&&same(g,sanitizeNames(g)))
}
function readPlan(storageKey=JOURNAL):Plan|null {
  const raw=Storage.get<unknown>(storageKey)
  if(raw===null)return null
  if(!raw||typeof raw!=="object")throw new Error("改名迁移记录损坏，已停止写入")
  const p=raw as Partial<Plan>
  if(p.version!==1||!validName(p.from)||!validName(p.to)||!validGroups(p.before)||!validGroups(p.after)||typeof p.hadIcon!=="boolean"||!same(renameGroups(p.before,p.from,p.to),p.after))throw new Error("改名迁移记录损坏，已停止写入")
  return {version:1,from:p.from,to:p.to,before:p.before,after:p.after,hadIcon:p.hadIcon}
}
export function renamePending():{from:string;to:string;error:string|null}|null {
  try{const p=readPlan();return p?{from:p.from,to:p.to,error:null}:null}
  catch(e){return {from:"",to:"",error:String(e)}}
}
function validateDestination(scan:Scan,from:string,to:string) {
  complete(scan)
  const dirs=inspectIconDirectories()
  if(dirs.error)throw new Error("不能核实旧脚本目录，暂不迁移")
  if(dirs.names.includes(from))throw new Error("旧名称目录仍存在，未迁移")
  if(!scan.entries.some(e=>e.name===to)||!dirs.names.includes(to)||isControlScript(to))throw new Error("新名称脚本已不存在，未迁移")
}
function ensureStates(current:Groups,plan:Plan) {
  if(!current.every((g,i)=>same(g,plan.before[i])||same(g,plan.after[i])))throw new Error("迁移期间分组配置发生变化，保留原图标并停止写入")
}
export function resumeRename(scan:Scan,catalog:WidgetScriptItem[]):boolean {
  const plan=readPlan()
  if(!plan)return false
  validateDestination(scan,plan.from,plan.to)
  if(!catalog.some(e=>e.name===plan.to))throw new Error("目标脚本未读取")
  const current=groupNames(scan)
  ensureStates(current,plan)
  if(plan.hadIcon){
    if(hasCustomIcon(plan.from))stageRenamedIcon(plan.from,plan.to)
    else if(!readCustomIcon(plan.to))throw new Error("迁移图标不可读取，停止写入")
  }
  for(let i=0;i<PROFILES.length;i++) {
    if(same(current[i],plan.after[i]))continue
    if(!saveSelection(PROFILES[i],plan.after[i],catalog))throw new Error("部分分组迁移未完成，原图标保留；可重试")
  }
  if(!same(groupNames(scan),plan.after))throw new Error("分组回读不一致，保留迁移记录")
  if(plan.hadIcon)finishRenamedIcon(plan.from,plan.to)
  Storage.remove(JOURNAL)
  if(Storage.get<unknown>(JOURNAL)!==null)throw new Error("迁移记录清除失败，可安全重试")
  return true
}
export function beginRename(scan:Scan,catalog:WidgetScriptItem[],from:string,to:string):void {
  if(readPlan())throw new Error("请先完成上一次改名迁移")
  validateDestination(scan,from,to)
  const before=groupNames(scan),after=renameGroups(before,from,to)
  const hadIcon=checkRenamedIcon(from,to)
  const plan:Plan={version:1,from,to,before,after,hadIcon}
  if(!Storage.set(JOURNAL,plan)||!same(readPlan(),plan))throw new Error("迁移记录写入失败，未修改分组或图标")
  resumeRename(scan,catalog)
}

// Metadata is a suggestion only, never proof of identity. No files are written
// inside other projects and source contents are not stored in launcher storage.
function signature(path:string):string|null {
  try {
    const dir=FileManager.statSync(path)
    if(!Number.isFinite(dir.creationDate)||dir.creationDate<=0)return null
    for(const file of ["index.tsx","index.ts","index.jsx","index.js"]) {
      const full=path+"/"+file
      if(!FileManager.existsSync(full)||FileManager.isLinkSync(full)||!FileManager.isFileSync(full))continue
      const st=FileManager.statSync(full)
      if(!Number.isFinite(st.creationDate)||st.creationDate<=0||!Number.isFinite(st.modificationDate)||!Number.isFinite(st.size))return null
      return JSON.stringify([dir.creationDate,file,st.creationDate,st.modificationDate,st.size])
    }
  }catch{}
  return null
}
function readHints():Map<string,string> {
  const raw=Storage.get<unknown>(HINTS)
  const map=new Map<string,string>()
  if(Array.isArray(raw))for(const v of raw){
    if(v&&typeof v==="object"&&validName(v.name)&&typeof v.signature==="string"&&v.signature.length<=256)map.set(v.name,v.signature)
  }
  return map
}
export function rememberRenameHints(scan:Scan):void {
  try {
    complete(scan)
    const selected=new Set(groupNames(scan).flat())
    const old=readHints(),current=new Map(scan.entries.map(e=>[e.name,e.path]))
    const next:Hint[]=[]
    for(const name of selected){
      const path=current.get(name)
      const sig=path?signature(path):old.get(name)
      if(sig)next.push({name,signature:sig})
    }
    const raw=Array.from(old,([name,signature])=>({name,signature}))
    if(!same(raw,next))Storage.set(HINTS,next)
  }catch{}
}
export function renameCandidates(scan:Scan,from:string):string[] {
  try {
    complete(scan)
    const hints=readHints(),sig=hints.get(from)
    if(!sig)return []
    // Identical metadata can occur on copied/restored projects; always ask.
    if(Array.from(hints.values()).filter(s=>s===sig).length!==1)return []
    const matches=scan.entries.filter(e=>!isControlScript(e.name)&&signature(e.path)===sig).map(e=>e.name)
    return matches.length===1&&matches[0]!==from?matches:[]
  }catch{return []}
}
export function renameSelfTest() {
  const tests:{name:string;ok:boolean}[]=[]
  const check=(name:string,ok:boolean)=>tests.push({name,ok})
  const rejects=(f:()=>unknown)=>{try{f();return false}catch{return true}}
  const before=[["a","old","b"],["old"],["c"],[]],after=[["a","new","b"],["new"],["c"],[]]
  check("all groups and original order",same(renameGroups(before,"old","new"),after))
  check("duplicate target protected",rejects(()=>renameGroups([["old","new"],[],[],[]],"old","new")))
  check("unreferenced source rejected",rejects(()=>renameGroups(before,"missing","new")))
  const plan:Plan={version:1,from:"old",to:"new",before,after,hadIcon:true}
  check("partial group migration resumable",!rejects(()=>ensureStates([after[0],before[1],before[2],before[3]],plan)))
  check("concurrent changes protected",rejects(()=>ensureStates([["other"],before[1],before[2],before[3]],plan)))
  const from="__rename_test_"+Date.now(),to=from+"_new"
  const testJournal=JOURNAL+":"+from
  try {
    check("journal storage and exact readback",Storage.set(testJournal,plan)&&same(readPlan(testJournal),plan))
    Storage.set(testJournal,{...plan,after:[[],[],[],[]]})
    check("damaged journal rejected",rejects(()=>readPlan(testJournal)))
  }catch(e){check("journal native storage "+String(e),false)}
  finally{Storage.remove(testJournal);check("journal test cleanup",Storage.get<unknown>(testJournal)===null)}
  try{
    const a=UIImage.fromSFSymbol("star.fill")?.renderedIn({width:100,height:100}),b=UIImage.fromSFSymbol("heart.fill")?.renderedIn({width:100,height:100})
    if(!a||!b)throw new Error("fixture unavailable")
    saveCustomIcon(from,prepareIcon(a));saveCustomIcon(to,prepareIcon(b))
    check("different target icon protected",rejects(()=>stageRenamedIcon(from,to))&&!!readCustomIcon(from)&&!!readCustomIcon(to))
    removeCustomIcon(to)
    stageRenamedIcon(from,to)
    check("source retained before commit",!!readCustomIcon(from)&&!!readCustomIcon(to))
    check("staging retry safe",!rejects(()=>stageRenamedIcon(from,to)))
    finishRenamedIcon(from,to)
    check("old key removed after commit",!hasCustomIcon(from)&&!!readCustomIcon(to))
    check("finish retry safe",!rejects(()=>finishRenamedIcon(from,to)))
  }catch(e){check("image migration "+String(e),false)}
  finally{try{removeCustomIcon(from);removeCustomIcon(to);check("cleanup",!hasCustomIcon(from)&&!hasCustomIcon(to))}catch{check("cleanup",false)}}
  return {ok:tests.every(t=>t.ok),tests}
}

export function renameDiagnostics(scan:Scan) {
  rememberRenameHints(scan)
  const known=readHints()
  const groups=groupNames(scan)
  const tracked=new Set(groups.flat())
  return {scanError:scan.error,skipped:scan.skipped,installed:scan.entries.length,tracked:tracked.size,hints:Array.from(tracked).filter(n=>known.has(n)).length,missing:Array.from(tracked).filter(n=>!scan.entries.some(e=>e.name===n)).length,pending:renamePending()}
}
