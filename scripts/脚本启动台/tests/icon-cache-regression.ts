import { hasCustomIcon, prepareIcon, saveCustomIcon, readCustomIcon, cachedIconNames, cacheEntries, classifyCache, removeCustomIcon } from "../icon-cache"
const MAX_BASE64=384*1024
const key=(name:string)=>"script-launcher:custom-icon:v1:"+encodeURIComponent(name)

export function iconSelfTest() {
  const tests:{name:string;ok:boolean}[]=[]
  const check=(name:string,ok:boolean)=>tests.push({name,ok})
  const name="__launcher_icon_selftest_"+Date.now()
  const other=name+"_other"
  try {
    if (hasCustomIcon(name)||hasCustomIcon(other)) throw new Error("测试缓存键冲突")
    const fixture=UIImage.fromSFSymbol("star.fill")?.renderedIn({width:240,height:120})
    if (!fixture) throw new Error("无法生成测试图片")
    const raw=prepareIcon(fixture)
    const decoded=UIImage.fromBase64String(raw)
    check("non-square source cropped",!!decoded&&decoded.width===decoded.height&&decoded.width>0&&decoded.width<=384)
    check("bounded PNG cache",raw.length<=MAX_BASE64)
    saveCustomIcon(name,raw)
    const countAfterFirst=Storage.keys().filter(k=>k===key(name)).length
    check("save and decode",!!readCustomIcon(name))
    check("independent keys",!hasCustomIcon(other))
    check("cache discovery",cachedIconNames().includes(name))
    const replacement=UIImage.fromSFSymbol("heart.fill")?.renderedIn({width:180,height:180})
    if (!replacement) throw new Error("无法生成替换图片")
    const next=prepareIcon(replacement)
    saveCustomIcon(name,next)
    check("replacement verified",next!==raw&&Storage.get<string>(key(name))===next)
    check("one key per script after replacement",countAfterFirst===1&&Storage.keys().filter(k=>k===key(name)).length===1&&cachedIconNames().filter(n=>n===name).length===1)
    check("cache payload size reflects replacement",cacheEntries().find(e=>e.name===name)?.bytes===next.length)
    const installed=new Set([name,other]),selected=new Set([name,"deleted"])
    check("classify installed selected",classifyCache(name,installed,selected)==="active")
    check("classify installed unused",classifyCache(other,installed,selected)==="unused")
    check("missing selected icon protected for relink",classifyCache("deleted",installed,selected)==="unlinked")
    check("deleted unselected icon eligible for cleanup",classifyCache("unreferenced",installed,selected)==="missing")
    check("unknown groups protect absent script icon",classifyCache("deleted",installed,null)==="unknown")
    check("failed directory cannot infer deletion",classifyCache(other,null,selected)==="unknown")
    check("unknown groups cannot infer unused",classifyCache(other,installed,null)==="unknown")
    let rejected=false
    try {saveCustomIcon(name,"not-an-image")} catch {rejected=true}
    check("invalid replacement preserves cache",rejected&&Storage.get<string>(key(name))===next)
    Storage.set(key(other),"invalid")
    check("damaged cache falls back",readCustomIcon(other)===null)
    removeCustomIcon(name)
    check("restore default",!hasCustomIcon(name)&&readCustomIcon(name)===null)
    check("deleted cache no longer counted",!cacheEntries().some(e=>e.name===name))
  } catch(e) { check("native cache test: "+String(e),false) }
  finally {try {removeCustomIcon(name);removeCustomIcon(other);check("test cleanup",!hasCustomIcon(name)&&!hasCustomIcon(other))}catch{check("test cleanup",false)}}
  return {ok:tests.every(t=>t.ok),tests}
}
