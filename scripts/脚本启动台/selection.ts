import { loadSelection, saveSelection, sanitizeNames, unreferencedDeletedIcons, widgetSyncReport, type Profile, type Scan, type WidgetScriptItem } from "./shared"
import { cachedIconNames, removeCustomIcon } from "./icon-cache"
import { renamePending } from "./rename"

const same=(a:string[],b:string[])=>JSON.stringify(a)===JSON.stringify(b)
type Result =
  | {ok:false;names:string[];blocked:boolean;error:string}
  | {ok:true;names:string[];removed:number;deleted:number;shared:number;failed:number;warning:string|null}

// Persist selection before removing images. Never infer an unknown group is empty.
export function commitSelection(profile:Profile,expected:string[],next:string[],scan:Scan,catalog:WidgetScriptItem[]):Result {
  const reject=(error:string,names=expected,blocked=false):Result=>({ok:false,names,blocked,error})
  if(scan.error||scan.skipped||renamePending())return reject("配置当前不可修改，请先同步目录或完成改名迁移。",expected,true)
  const current=loadSelection(profile,scan)
  if(current.error)return reject(current.error,expected,true)
  if(!same(current.names,expected))return reject("分组配置已变化，请重新操作。",current.names)
  if(!same(sanitizeNames(next),next))return reject("所选脚本列表无效。")
  const retained=new Set(next)
  const removed=current.names.filter(name=>!retained.has(name))
  if(!same(current.names,next)&&!saveSelection(profile,next,catalog)) {
    const actual=loadSelection(profile,scan)
    return reject("配置写入或回读校验失败，请刷新目录后重试。",actual.error?expected:actual.names,true)
  }
  const result={ok:true as const,names:next,removed:removed.length,deleted:0,shared:0,failed:0,warning:null as string|null}
  if(!removed.length)return result
  try {
    const groups=widgetSyncReport().groups
    if(groups.some(g=>!g.saved||g.error!==null)){
      result.warning="部分分组无法核实，已保留图标以防误删。"
      return result
    }
    if(!same(groups.find(g=>g.profile===profile)?.selected??[],next)){
      result.warning="分组配置再次变化，已保留图标。"
      return result
    }
    const orphaned=new Set(unreferencedDeletedIcons(removed,groups.map(g=>({names:g.selected,error:g.error}))))
    const cached=new Set(cachedIconNames())
    for(const name of removed) {
      if(!cached.has(name))continue
      if(!orphaned.has(name)){result.shared++;continue}
      try{removeCustomIcon(name);result.deleted++}catch{result.failed++}
    }
  }catch(e){result.warning="图标清理未完成，请在缓存管理中核实："+String(e)}
  return result
}

export type SelectionRow={id:string;name:string}
export function selectionRows(profile:Profile,names:string[]):SelectionRow[]{
  return names.map(name=>({id:profile+":"+name,name}))
}
// Native ForEach owns list animations, but persisted selection remains authoritative.
export function nativeSelection(profile:Profile,expected:string[],rows:SelectionRow[]):string[]|null {
  if(!Array.isArray(rows))return null
  const allowed=new Set(expected),seen=new Set<string>(),next:string[]=[]
  for(const row of rows){
    if(!row||typeof row.name!=="string"||row.id!==profile+":"+row.name||!allowed.has(row.name)||seen.has(row.name))return null
    seen.add(row.name);next.push(row.name)
  }
  return next
}
export function sameSelectionRows(a:SelectionRow[],b:SelectionRow[]):boolean {
  return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((row,i)=>row?.id===b[i]?.id&&row?.name===b[i]?.name)
}
