import { MAX_WIDGET_ITEMS, PROFILES, sanitizeNames, normalizeProfile, defaultSelection, reorderNames, deleteSelectionIndices, unreferencedDeletedIcons, buildSnapshot, validateSnapshot, normalizeColor, normalizeIcon, gridMetrics, widgetGrid, loadSelection, resolveWidgetScripts, scanScripts } from "../shared"
const STORAGE_KEY = "script-launcher:selected-scripts:v1"
const snapshotKey = (profile:string) => "script-launcher:profile:v2:"+profile

export function selfTest() {
  const tests: { name: string; ok: boolean }[] = []
  const check = (name: string, ok: boolean) => tests.push({ name, ok })
  const scan = scanScripts()
  check("directory readable", !scan.error)
  check("unique entries", !scan.error && scan.skipped === 0 && scan.entries.length > 0 && new Set(scan.entries.map(e => e.name)).size === scan.entries.length)
  check("explicit empty preserved", sanitizeNames([]).length === 0)
  check("dedupe and invalid names", JSON.stringify(sanitizeNames(["a", "a", "", "../x", "b"])) === '["a","b"]')
  check("capacity", sanitizeNames(Array.from({ length: 40 }, (_, i) => String(i))).length === MAX_WIDGET_ITEMS)
  check("profiles", normalizeProfile("") === "default" && normalizeProfile('"A"') === "A" && normalizeProfile("invalid") === null)
  check("service exclusion", defaultSelection({ entries: [{name:"ScriptingPlus",path:"x"},{name:"a",path:"y"}], error:null,skipped:0 }).join() === "a")
  check("drag upward", reorderNames(["a","b","c"],[2],0).join() === "c,a,b")
  check("drag downward", reorderNames(["a","b","c"],[0],3).join() === "b,c,a")
  check("drag multiple", reorderNames(["a","b","c","d","e"],[1,3],5).join() === "a,c,e,b,d")
  check("drag adjacent no-op", reorderNames(["a","b","c"],[1],2).join() === "a,b,c")
  check("drag invalid", reorderNames(["a"],[2],0).join() === "a")
  const deletion=deleteSelectionIndices(["a","b","c","d"],[2,0,2])
  check("native delete indices preserve order",deletion.next.join()==="b,d"&&deletion.removed.join()==="a,c")
  check("invalid deletion preserves selection",deleteSelectionIndices(["a"],[1]).next.join()==="a"&&!deleteSelectionIndices(["a"],[1]).removed.length)
  const references=[{names:["b"],error:null},{names:["c"],error:null},{names:[],error:null},{names:[],error:null}]
  check("delete icon only after last group removal",unreferencedDeletedIcons(deletion.removed,references).join()==="a")
  check("unknown group protects icon",unreferencedDeletedIcons(["a"],[...references.slice(0,3),{names:[],error:"read failure"}]).length===0)
  check("incomplete groups protect icon",unreferencedDeletedIcons(["a"],references.slice(0,3)).length===0)
  const fixture = [{name:"a",icon:"star.fill",color:"#123456"},{name:"b",icon:null,color:null},{name:"ScriptingPlus",icon:null,color:null}]
  const snap = buildSnapshot(["b","missing","a","ScriptingPlus"],fixture,1)
  check("snapshot order and missing", snap.items.map(i=>i.name).join() === "b,a" && snap.names.length===4)
  check("snapshot validates", validateSnapshot(snap)?.items.length===2)
  check("snapshot empty", validateSnapshot(buildSnapshot([],fixture,1))?.names.length===0)
  check("snapshot rejects out-of-order", validateSnapshot({...snap,items:snap.items.slice().reverse()})===null)
  check("snapshot rejects duplicate names", validateSnapshot({...snap,names:["a","a"]})===null)
  check("group key isolation", new Set(PROFILES.map(snapshotKey)).size===PROFILES.length)
  check("colors", normalizeColor("rgba(243, 159, 68,1)") === "rgba(243,159,68,1)" && normalizeColor("rgb(999,0,0)") === null)
  check("native SF symbol validation", normalizeIcon("star.fill") === "star.fill" && normalizeIcon("not.a.real.symbol.abcdef") === null)
  const testKey = STORAGE_KEY + ":selftest"
  let written = false
  try {
    if (Storage.get<unknown>(testKey) !== null) check("temporary storage test key available", false)
    else {
      written = true
      check("storage write + read", Storage.set(testKey, ["a","b"]) === true && JSON.stringify(Storage.get<unknown>(testKey)) === '["a","b"]')
      check("storage explicit empty", Storage.set(testKey, []) === true && JSON.stringify(Storage.get<unknown>(testKey)) === "[]")
      check("snapshot storage roundtrip", Storage.set(testKey,snap) === true && JSON.stringify(validateSnapshot(Storage.get<unknown>(testKey))) === JSON.stringify(snap))
      check("snapshot empty roundtrip", Storage.set(testKey,buildSnapshot([],fixture,1)) === true && validateSnapshot(Storage.get<unknown>(testKey))?.items.length === 0)
    }
  } catch { check("storage roundtrip", false) }
  finally { if (written) { try { Storage.remove(testKey); check("storage test cleanup", Storage.get<unknown>(testKey) === null) } catch { check("storage test cleanup",false) } } }
  for (const [family,w,h,capacity] of [["systemSmall",158,158,4],["systemMedium",338,158,10],["systemLarge",338,354,20],["systemLarge",320,340,20],["systemLarge",270,300,20]] as const) {
    const g = gridMetrics(family,w,h,MAX_WIDGET_ITEMS)
    check(family + " capacity", g.capacity === capacity)
    check(family + " bounds", g.cellW*g.columns+g.gap*(g.columns-1)<=w-32 && g.cellH*g.rows+g.gap*(g.rows-1)<=h-32 && g.iconSize+18<=g.cellH)
  }
  for (const [family,w,h] of [["systemSmall",158,158],["systemMedium",338,158],["systemLarge",338,354],["systemLarge",320,340],["systemLarge",270,300]] as const) {
    let valid = true
    for (let n=1;n<=MAX_WIDGET_ITEMS;n++) {
      const g=widgetGrid(family,w,h,n)
      valid = valid && g.columns*g.rows>=g.visible && g.visible===Math.min(n,g.capacity) &&
        g.cellW*g.columns+g.columnGap*(g.columns-1)<=w-32 && g.cellH*g.rows+g.rowGap*(g.rows-1)<=h-32 &&
        g.iconSize+g.labelReserve<=g.cellH && g.iconSize+(family==="systemLarge"?4:6)<=g.cellW
    }
    check(family+" "+w+" render bounds for 1–30 items",valid)
  }
  const fullGrid=widgetGrid("systemLarge",338,354,20)
  check("large 4x5 balanced grid",fullGrid.columns===5 && fullGrid.rows===4 && fullGrid.iconSize===52 && fullGrid.labelSize===11 && fullGrid.glyphScale===0.56)
  const partialGrid=widgetGrid("systemLarge",338,354,11)
  check("large partial grid stable pitch",partialGrid.columns===fullGrid.columns && partialGrid.rows===3 && partialGrid.cellW===fullGrid.cellW && partialGrid.cellH===fullGrid.cellH && partialGrid.iconSize===fullGrid.iconSize)
  check("large grid capacity caps at 20",widgetGrid("systemLarge",338,354,30).visible===20)
  const denseNames=Array.from({length:MAX_WIDGET_ITEMS},(_,i)=>"item"+i)
  const denseSnap=buildSnapshot(denseNames,denseNames.map(name=>({name,icon:null,color:null})),1)
  check("30-item snapshot preserves order",JSON.stringify(validateSnapshot(denseSnap)?.items.map(i=>i.name))===JSON.stringify(denseNames))
  check("30-item reorder preserves order",reorderNames(denseNames,[0],MAX_WIDGET_ITEMS)[MAX_WIDGET_ITEMS-1]===denseNames[0])
  for (const profile of PROFILES) check("read " + profile, !loadSelection(profile,scan).error)
  check("widget path does not require filesystem", PROFILES.every(p=>{ const result=resolveWidgetScripts(p); return !result.error || !result.error.includes("文件系统权限") }))
  return { layoutSamples: [[338,354],[320,340],[270,300]].map(([w,h])=>({width:w,height:h,...widgetGrid("systemLarge",w,h,20)})), ok: tests.every(t => t.ok), tests, discovered: scan.entries.length, skipped: scan.skipped, scanError: scan.error }
}
