import { Script } from "scripting"

export const MAX_WIDGET_ITEMS = 30
const DEFAULT_COUNT = 10
const STORAGE_KEY = "script-launcher:selected-scripts:v1"
export const PROFILES = ["default", "A", "B", "C"] as const
export type Profile = typeof PROFILES[number]
export const PROFILE_LABELS: Record<Profile, string> = { default: "默认", A: "A", B: "B", C: "C" }

export type WidgetScriptItem = { name: string; icon: string | null; color: string | null }
type Entry = { name: string; path: string }
export type Scan = { entries: Entry[]; error: string | null; skipped: number }

export const FAMILY_LAYOUTS = {
  systemSmall: { columns: 2, rows: 2 },
  systemMedium: { columns: 5, rows: 2 },
  systemLarge: { columns: 5, rows: 4 },
  accessoryRectangular: { columns: 2, rows: 1 },
  accessoryCircular: { columns: 1, rows: 1 },
  accessoryInline: { columns: 1, rows: 1 },
  systemExtraLarge: { columns: 5, rows: 4 },
  systemExtraLargePortrait: { columns: 5, rows: 4 }
} as const

export function normalizeProfile(raw: unknown): Profile | null {
  if (raw == null || raw === "" || raw === "default" || raw === "默认") return "default"
  if (typeof raw !== "string") return null
  let value = raw.trim()
  if (!value) return "default"
  if (value.startsWith('"')) {
    try { value = JSON.parse(value) } catch { return null }
    if (typeof value !== "string") return null
  }
  if (value === "默认") return "default"
  return PROFILES.find(p => p.toLowerCase() === value.toLowerCase()) ?? null
}

export function sanitizeNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const name of value) {
    if (typeof name !== "string" || !name.trim() || name.includes("/") || name === "." || name === ".." || seen.has(name)) continue
    seen.add(name)
    result.push(name)
    if (result.length === MAX_WIDGET_ITEMS) break
  }
  return result
}

export function isControlScript(name: string): boolean {
  return /^(scriptingplus(?: local)?|scriptingplus rescue|scripting rescue bridge)$/i.test(name)
}
const join = (base: string, name: string) => base.replace(/\/+$/, "") + "/" + name

export function scanScripts(): Scan {
  const entries: Entry[] = []
  let skipped = 0
  try {
    const root = FileManager.scriptsDirectory.replace(/\/+$/, "")
    const seen = new Set<string>()
    for (const raw of FileManager.readDirectorySync(root)) {
      const normalized = raw.replace(/\/+$/, "")
      const name = normalized.startsWith(root + "/") ? normalized.slice(root.length + 1) : normalized
      if (!name || name.includes("/") || name.startsWith(".") || name === Script.name || seen.has(name)) continue
      const path = join(root, name)
      try {
        if (FileManager.isLinkSync(path) || !FileManager.isDirectorySync(path)) continue
        if (!["index.tsx", "index.ts", "index.jsx", "index.js"].some(f => FileManager.existsSync(join(path, f)) && !FileManager.isLinkSync(join(path, f)) && FileManager.isFileSync(join(path, f)))) continue
        seen.add(name)
        entries.push({ name, path })
      } catch { skipped++ }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN") || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    return { entries, error: null, skipped }
  } catch (err) {
    return { entries: [], error: /权限|permission|denied/i.test(String(err)) ? "需要文件系统权限，请打开脚本启动台并授权。" : "无法读取脚本目录，请刷新重试。", skipped }
  }
}

export function normalizeColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const color = raw.trim()
  if (/^#[0-9a-f]{6}$/i.test(color)) return color
  const m = color.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(\d*\.?\d+))?\s*\)$/i)
  if (!m || m.slice(1, 4).some(x => Number(x) > 255) || (m[4] !== undefined && Number(m[4]) > 1)) return null
  return "rgba(" + m.slice(1, 4).join(",") + ",1)"
}

export function normalizeIcon(raw: unknown): string | null {
  if (typeof raw !== "string" || !/^[a-z0-9][a-z0-9.\-]{0,127}$/i.test(raw)) return null
  try { return UIImage.fromSFSymbol(raw) ? raw : null } catch { return null }
}

export function readItem(entry: Entry): WidgetScriptItem {
  const fallback = { name: entry.name, icon: null, color: null }
  try {
    const path = join(entry.path, "script.json")
    if (!FileManager.isFileSync(path) || FileManager.isLinkSync(path) || FileManager.statSync(path).size > 65536) return fallback
    const parsed = JSON.parse(FileManager.readAsStringSync(path))
    if (!parsed || typeof parsed !== "object") return fallback
    const icon = normalizeIcon(parsed.icon)
    return { name: entry.name, icon, color: normalizeColor(parsed.color) }
  } catch { return fallback }
}

export function defaultSelection(scan: Scan): string[] {
  return scan.entries.filter(e => !isControlScript(e.name)).slice(0, DEFAULT_COUNT).map(e => e.name)
}
const keyFor = (profile: Profile) => profile === "default" ? STORAGE_KEY : STORAGE_KEY + ":" + profile
const snapshotKey = (profile: Profile) => "script-launcher:profile:v2:" + profile

export type ProfileSnapshot = {
  version: 2
  names: string[]
  items: WidgetScriptItem[]
  checkedAt: number
}

function validateSnapshot(raw: unknown): ProfileSnapshot | null {
  if (!raw || typeof raw !== "object") return null
  const v = raw as Record<string, unknown>
  if (v.version !== 2 || !Array.isArray(v.names) || !Array.isArray(v.items) || typeof v.checkedAt !== "number" || !Number.isFinite(v.checkedAt) || v.checkedAt <= 0) return null
  const rawNames = v.names
  const names = sanitizeNames(rawNames)
  if (names.length !== rawNames.length || names.some((name,i)=>name!==rawNames[i])) return null
  const items: WidgetScriptItem[] = []
  let last = -1
  for (const rawItem of v.items) {
    if (!rawItem || typeof rawItem !== "object") return null
    const item = rawItem as Record<string,unknown>
    if (typeof item.name !== "string" || isControlScript(item.name)) return null
    const index = names.indexOf(item.name)
    if (index <= last || index < 0) return null
    last = index
    items.push({ name: item.name, icon: normalizeIcon(item.icon), color: normalizeColor(item.color) })
  }
  return { version: 2, names, items, checkedAt: v.checkedAt }
}
function readSnapshot(profile: Profile): { snapshot: ProfileSnapshot | null; error: string | null } {
  try {
    const raw = Storage.get<unknown>(snapshotKey(profile))
    if (raw === null) return { snapshot: null, error: null }
    const snapshot = validateSnapshot(raw)
    return { snapshot, error: snapshot ? null : "配置快照损坏，未覆盖原数据。" }
  } catch { return { snapshot: null, error: "无法读取配置快照，请重试。" } }
}

export function buildSnapshot(names: string[], catalog: WidgetScriptItem[], now: number = Date.now()): ProfileSnapshot {
  const ordered = sanitizeNames(names)
  const map = new Map(catalog.filter(item=>!isControlScript(item.name)).map(item=>[item.name,item]))
  return { version: 2, names: ordered, items: ordered.map(name=>map.get(name)).filter((item): item is WidgetScriptItem => item !== undefined), checkedAt: now }
}

function writeSnapshot(profile: Profile, snapshot: ProfileSnapshot): boolean {
  try {
    if (Storage.set(snapshotKey(profile), snapshot) !== true) return false
    const readback = readSnapshot(profile)
    const actual = readback.snapshot
    return !readback.error && actual !== null &&
      actual.checkedAt === snapshot.checkedAt &&
      JSON.stringify(actual.names) === JSON.stringify(snapshot.names) &&
      JSON.stringify(actual.items) === JSON.stringify(snapshot.items)
  } catch { return false }
}

export function syncProfiles(scan: Scan, catalog: WidgetScriptItem[]): string | null {
  if (scan.error || scan.skipped) return "目录尚未完整读取，保留已有组件配置。"
  let failed = 0
  for (const profile of PROFILES) {
    const existing = readSnapshot(profile)
    if (existing.error) { failed++; continue }
    const selection = loadSelection(profile,scan)
    if (selection.error) { failed++; continue }
    const next = buildSnapshot(selection.names,catalog)
    if (existing.snapshot && JSON.stringify(existing.snapshot.names) === JSON.stringify(next.names) && JSON.stringify(existing.snapshot.items) === JSON.stringify(next.items)) continue
    if (!writeSnapshot(profile,next)) failed++
  }
  return failed ? failed + " 个分组同步失败，原配置保留。" : null
}

export function loadSelection(profile: Profile, scan: Scan): { names: string[]; error: string | null } {
  try {
    const current = readSnapshot(profile)
    if (current.error) return { names: [], error: current.error }
    if (current.snapshot) return { names: current.snapshot.names, error: null }
    const raw = Storage.get<unknown>(keyFor(profile))
    if (raw === null) return { names: profile === "default" ? defaultSelection(scan) : [], error: null }
    if (!Array.isArray(raw)) return { names: [], error: "旧配置格式异常，未覆盖原数据。" }
    return { names: sanitizeNames(raw), error: null }
  } catch { return { names: [], error: "无法读取配置，请刷新重试。" } }
}

export function saveSelection(profile: Profile, names: string[], catalog: WidgetScriptItem[]): boolean {
  if (readSnapshot(profile).error) return false
  return writeSnapshot(profile,buildSnapshot(names,catalog))
}

// Native List supplies indices in the original selection.
export function deleteSelectionIndices(names:string[],indices:number[]):{next:string[];removed:string[]} {
  if (!indices.length||indices.some(i=>!Number.isInteger(i)||i<0||i>=names.length)) return {next:names.slice(),removed:[]}
  const deleted=new Set(indices)
  return {next:names.filter((_,i)=>!deleted.has(i)),removed:names.filter((_,i)=>deleted.has(i))}
}
// Shared icon belongs to the script, not to a single profile. Unknown profile
// state must never be treated as empty when deleting cached images.
export function unreferencedDeletedIcons(removed:string[],selections:readonly {names:string[];error:string|null}[]):string[] {
  if(selections.length!==PROFILES.length||selections.some(s=>s.error!==null)) return []
  const retained=new Set(selections.flatMap(s=>s.names))
  return Array.from(new Set(removed)).filter(name=>!retained.has(name))
}

// SwiftUI destination is the insertion offset in the original array.
export function reorderNames(names: string[], indices: number[], newOffset: number): string[] {
  if (!Number.isInteger(newOffset) || newOffset < 0 || newOffset > names.length || !indices.length || indices.some(i=>!Number.isInteger(i)||i<0||i>=names.length)) return names
  const source = Array.from(new Set(indices)).sort((a,b)=>a-b)
  const moving = source.map(i=>names[i])
  const selected = new Set(source)
  const next = names.filter((_,i)=>!selected.has(i))
  const offset = newOffset - source.filter(i=>i<newOffset).length
  next.splice(offset,0,...moving)
  return next
}

export function resolveWidgetScripts(profile: Profile): { items: WidgetScriptItem[]; error: string | null; missing: number } {
  const current = readSnapshot(profile)
  if (current.error) return { items: [], error: current.error, missing: 0 }
  if (!current.snapshot) return { items: [], error: "打开启动台完成一次配置同步", missing: 0 }
  const snapshot = current.snapshot
  return { items: snapshot.items, error: null, missing: snapshot.names.length - snapshot.items.length }
}

// Diagnostic reads exactly the data path used by widget.tsx; does not mutate profiles.
export function widgetSyncReport() {
  return {
    groups: PROFILES.map(profile => {
      const state = readSnapshot(profile)
      const result = resolveWidgetScripts(profile)
      return {
        profile,
        saved: state.snapshot !== null,
        checkedAt: state.snapshot?.checkedAt ?? null,
        selected: state.snapshot?.names ?? [],
        widgetItems: result.items.map(item => item.name),
        missing: result.missing,
        error: result.error
      }
    })
  }
}

export function gridMetrics(family: string, width: number, height: number, count: number) {
  const spec = FAMILY_LAYOUTS[family as keyof typeof FAMILY_LAYOUTS] ?? FAMILY_LAYOUTS.systemSmall
  // Reserve 16 pt per edge for WidgetKit margins, plus internal spacing.
  const w = Number.isFinite(width) && width > 0 ? width : 158
  const h = Number.isFinite(height) && height > 0 ? height : 158
  const availableW = Math.max(1, w - 32)
  const availableH = Math.max(1, h - 32)
  const dense = family === "systemLarge" || family.startsWith("systemExtraLarge")
  const gap = dense ? 3 : 5
  const minCellWidth = dense ? 40 : 42
  const minCellHeight = dense ? 47 : 50
  const columns = Math.max(1, Math.min(spec.columns, Math.floor((availableW + gap) / (minCellWidth + gap))))
  const maxRows = Math.max(1, Math.min(spec.rows, Math.floor((availableH + gap) / (minCellHeight + gap))))
  const capacity = Math.min(MAX_WIDGET_ITEMS, columns * maxRows)
  const rows = Math.max(1, Math.ceil(Math.min(count, capacity) / columns))
  const cellW = Math.max(1, Math.floor((availableW - gap * (columns - 1)) / columns))
  const cellH = Math.max(1, Math.floor((availableH - gap * (rows - 1)) / rows))
  const iconSize = Math.max(12, Math.min(48, cellW - 6, cellH - 18))
  return { columns, rows, capacity, cellW, cellH, gap, iconSize }
}

// Shared render metrics: tests exercise the same layout as widget.tsx.
export function widgetGrid(family: string, width: number, height: number, count: number) {
  const g = gridMetrics(family,width,height,count)
  const dense = family === "systemLarge" || family.startsWith("systemExtraLarge")
  const visible = Math.min(Math.max(0,count),g.capacity)
  const availableWidth = dense ? Math.max(1,(Number.isFinite(width)&&width>0?width:158)-32) : g.cellW*g.columns + g.gap*(g.columns-1)
  const availableHeight = dense ? Math.max(1,(Number.isFinite(height)&&height>0?height:158)-32) : g.cellH*g.rows + g.gap*(g.rows-1)
  if (dense) {
    // Fixed pitch: preserve the full 5-column grid even when the last row is partial.
    const columns = g.columns
    const rows = Math.max(1,Math.ceil(visible/columns))
    const maxRows = Math.max(1,Math.ceil(g.capacity/columns))
    const columnGap = availableWidth>=280?6:4
    const rowGap = availableHeight>=290?8:5
    const cellW = Math.max(1,Math.floor((availableWidth-columnGap*(columns-1))/columns))
    // Derive height from the full grid, not the number of selected scripts.
    const cellH = Math.max(1,Math.floor((availableHeight-rowGap*(maxRows-1))/maxRows))
    const labelSize = cellW>=52?11:10
    const tileSpacing = 3
    const labelReserve = labelSize+6+tileSpacing
    const iconSize = Math.max(12,Math.min(56,cellW-4,cellH-labelReserve))
    return {capacity:g.capacity,visible,columns,rows,cellW,cellH,columnGap,rowGap,iconSize,labelSize,labelReserve,tileSpacing,glyphScale:0.56,alignPartial:visible>=columns}
  }
  const columns = Math.max(1,Math.min(g.columns,
    family === "systemMedium" && visible<=4 ? visible : Math.ceil(visible/g.rows)))
  const rows = Math.max(1,Math.ceil(visible/columns))
  const gap = Math.max(g.gap,Math.min(12,Math.floor(availableWidth/40)))
  const cellW = Math.max(1,Math.floor((availableWidth-gap*(columns-1))/columns))
  const cellH = Math.max(1,Math.floor((availableHeight-gap*(rows-1))/rows))
  const labelReserve = 18
  const iconSize = Math.max(12,Math.min(visible<=4?56:48,cellW-6,cellH-labelReserve))
  return {capacity:g.capacity,visible,columns,rows,cellW,cellH,columnGap:gap,rowGap:gap,iconSize,labelSize:11,labelReserve,tileSpacing:3,glyphScale:0.43,alignPartial:false}
}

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
