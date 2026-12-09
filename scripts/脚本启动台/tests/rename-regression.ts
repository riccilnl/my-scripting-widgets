import { renameGroups } from "../rename"
import { stageRenamedIcon, finishRenamedIcon, hasCustomIcon, readCustomIcon, prepareIcon, saveCustomIcon, removeCustomIcon } from "../icon-cache"

export function renameSelfTest() {
  const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
  const tests:{name:string;ok:boolean}[]=[]
  const check=(name:string,ok:boolean)=>tests.push({name,ok})
  const rejects=(f:()=>unknown)=>{try{f();return false}catch{return true}}
  const before=[["a","old","b"],["old"],["c"],[]],after=[["a","new","b"],["new"],["c"],[]]
  check("all groups and original order",same(renameGroups(before,"old","new"),after))
  check("duplicate target protected",rejects(()=>renameGroups([["old","new"],[],[],[]],"old","new")))
  check("unreferenced source rejected",rejects(()=>renameGroups(before,"missing","new")))
  const from="__rename_test_"+Date.now(),to=from+"_new"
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
