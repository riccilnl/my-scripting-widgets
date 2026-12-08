// Launcher-owned icon cache. No external file access or network on widget path.
const PREFIX = "script-launcher:custom-icon:v1:"
const MAX_BASE64 = 384 * 1024
const MAX_SOURCE_BYTES = 8 * 1024 * 1024
const MAX_SOURCE_PIXELS = 64 * 1024 * 1024
const MAX_ENTRIES = 256

function validName(name: string): boolean {
  return !!name.trim() && name.length<=512 && !name.includes("/") && name!=="." && name!==".."
}
function key(name: string): string {
  if (!validName(name)) throw new Error("脚本名称无效")
  return PREFIX + encodeURIComponent(name)
}
function validEncoded(raw: unknown): raw is string {
  return typeof raw==="string" && raw.length>0 && raw.length<=MAX_BASE64 && /^[A-Za-z0-9+/]+={0,2}$/.test(raw)
}
export function cachedIconNames(): string[] {
  return Storage.keys().filter(k=>k.startsWith(PREFIX)).flatMap(k=>{
    try { const name=decodeURIComponent(k.slice(PREFIX.length)); return validName(name)&&key(name)===k?[name]:[] } catch { return [] }
  })
}
// Size is the UTF-8 length of the stored Base64 payload, not database allocation.
export type CacheEntry = { name: string; bytes: number | null }
export function cacheEntries(): CacheEntry[] {
  return Array.from(new Set(cachedIconNames())).sort((a,b)=>a.localeCompare(b,"zh-Hans-CN")).map(name=>{
    const raw=Storage.get<unknown>(key(name))
    return {name,bytes:typeof raw==="string"?raw.length:null}
  })
}
export function inspectIconDirectories(): { names: string[]; error: string | null } {
  try {
    const root=FileManager.scriptsDirectory.replace(/\/+$/,"")
    const names=FileManager.readDirectorySync(root).map(raw=>{
      const entry=raw.replace(/\/+$/,"")
      return entry.startsWith(root+"/")?entry.slice(root.length+1):entry
    })
    if (names.some(name=>!name||name.includes("/"))) throw new Error("目录返回格式异常")
    return {names:Array.from(new Set(names)),error:null}
  } catch(e) {return {names:[],error:"无法完整读取脚本目录，已停用批量清理已删除脚本。"+String(e)}}
}
export type CacheStatus = "missing" | "unlinked" | "active" | "unused" | "unknown"
export function classifyCache(name:string,directories:ReadonlySet<string>|null,selected:ReadonlySet<string>|null):CacheStatus {
  if (directories && !directories.has(name)) return selected ? (selected.has(name)?"unlinked":"missing") : "unknown"
  if (selected?.has(name)) return "active"
  if (directories && selected) return "unused"
  return "unknown"
}
export function readCustomIcon(name: string): UIImage | null {
  try {
    const raw=Storage.get<unknown>(key(name))
    if (!validEncoded(raw)) return null
    const img=UIImage.fromBase64String(raw)
    return img && img.width>0 && img.height>0 && img.width===img.height && img.width<=384 ? img : null
  } catch { return null }
}
export function hasCustomIcon(name: string): boolean {
  try { return Storage.contains(key(name)) } catch { return false }
}
// Process once, store bounded thumbnail only. Preserve transparency with PNG.
export function prepareIcon(image: UIImage): string {
  const w=image.width,h=image.height
  if (!Number.isFinite(w)||!Number.isFinite(h)||w<=0||h<=0||w*h>MAX_SOURCE_PIXELS) throw new Error("图片尺寸过大或无效")
  const side=Math.min(w,h)
  const square=w===h?image:image.croppedTo({x:(w-side)/2,y:(h-side)/2,width:side,height:side})
  if (!square) throw new Error("图片裁剪失败")
  for (const size of [192,144,96]) {
    const thumb=square.preparingThumbnail({width:size,height:size})
    const raw=thumb?.toPNGBase64String()
    if (validEncoded(raw)) {
      const decoded=UIImage.fromBase64String(raw)
      if (decoded && decoded.width===decoded.height && decoded.width>0 && decoded.width<=384) return raw
    }
  }
  throw new Error("无法生成有效的图标缓存")
}
export function saveCustomIcon(name: string, raw: string): void {
  if (!validEncoded(raw)) throw new Error("图片缓存格式无效")
  const img=UIImage.fromBase64String(raw)
  if (!img || img.width<=0 || img.width!==img.height || img.width>384) throw new Error("图片缓存尺寸无效")
  const k=key(name)
  if (!Storage.contains(k)&&cachedIconNames().length>=MAX_ENTRIES) throw new Error("图标缓存已满，请清理未使用图标")
  if (!Storage.set(k,raw)||Storage.get<string>(k)!==raw||!readCustomIcon(name)) throw new Error("缓存写入或回读失败")
}
export function removeCustomIcon(name: string): void {
  const k=key(name)
  Storage.remove(k)
  if (Storage.contains(k)) throw new Error("图标缓存删除失败")
}
// A rename must stage an exact copy before updating any selection.
export function checkRenamedIcon(from:string,to:string):boolean {
  const oldKey=key(from),newKey=key(to)
  if (!Storage.contains(oldKey)) return false
  const raw=Storage.get<unknown>(oldKey)
  if (!validEncoded(raw)||!readCustomIcon(from)) throw new Error("旧图标损坏，请先在缓存管理中处理")
  if (Storage.contains(newKey)) {
    if(Storage.get<unknown>(newKey)!==raw)throw new Error("新名称已有不同自定义图片，未覆盖")
    if(!readCustomIcon(to))throw new Error("目标图片损坏")
  }
  return true
}
export function stageRenamedIcon(from:string,to:string):void {
  if(!checkRenamedIcon(from,to))return
  const oldKey=key(from),newKey=key(to)
  if(Storage.contains(newKey))return
  const raw=Storage.get<unknown>(oldKey)
  // A move can temporarily use one additional key; no persistent extra copy.
  if(!Storage.set(newKey,raw)||Storage.get<unknown>(newKey)!==raw||!readCustomIcon(to))throw new Error("新图标写入或回读失败，旧图标保留")
}
export function finishRenamedIcon(from:string,to:string):void {
  if(!Storage.contains(key(from)))return
  if(Storage.get<unknown>(key(from))!==Storage.get<unknown>(key(to))||!readCustomIcon(to))throw new Error("新旧图标不一致，旧图标保留")
  removeCustomIcon(from)
}
export async function pickIcon(source:"photos"|"files"|"url",url=""): Promise<UIImage|null> {
  if (source==="photos") return (await Photos.pickPhotos(1))[0] ?? null
  if (source==="files") {
    const path=(await DocumentPicker.pickFiles({types:["public.image"]}))[0]
    if (!path) return null
    if (FileManager.statSync(path).size>MAX_SOURCE_BYTES) throw new Error("图片文件超过 8 MB")
    const image=UIImage.fromFile(path)
    if (!image) throw new Error("无法读取图片，请选择 PNG 或 JPEG")
    return image
  }
  const target=url.trim()
  if (!/^https:\/\/[^\s]+$/i.test(target)) throw new Error("请输入 HTTPS 图片链接")
  const parsed=new URL(target)
  if (parsed.username||parsed.password) throw new Error("图片链接不能包含登录凭据")
  const response=await fetch(target,{
    timeout:15,
    headers:{"Accept":"image/*,*/*;q=0.8","User-Agent":"Mozilla/5.0","Referer":parsed.origin+"/"},
    handleRedirect:async request=>/^https:\/\//i.test(request.url)?request:null
  })
  if (!response.ok) throw new Error("下载失败（HTTP "+response.status+"）")
  const length=Number(response.headers.get("content-length")??0)
  if (length>MAX_SOURCE_BYTES) throw new Error("图片文件超过 8 MB")
  const data=await response.data()
  const bytes=data.toUint8Array()
  if (!bytes || bytes.length===0) throw new Error("图片响应为空或无法读取")
  if (bytes.length>MAX_SOURCE_BYTES) throw new Error("图片文件超过 8 MB")
  const image=UIImage.fromData(data)
  if (!image) {
    const mime=(response.headers.get("content-type")??"未知格式").split(";")[0]
    throw new Error(mime==="text/html"?"图床返回网页而非图片，可能存在访问限制或防盗链（HTTP "+response.status+"）":"图片无法解码（"+mime+"，"+bytes.length+" 字节）")
  }
  return image
}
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
