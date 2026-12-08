import { Button, HStack, Image, List, Section, Spacer, Text, TextField, VStack, useState } from "scripting"
import { ScriptIcon } from "./script-icon"
import { cacheEntries, classifyCache, inspectIconDirectories, removeCustomIcon, type CacheStatus } from "./icon-cache"
import { widgetSyncReport, PROFILE_LABELS } from "./shared"

function inspect() {
  const directories=inspectIconDirectories()
  const groups=widgetSyncReport().groups
  const known=groups.every(g=>g.saved&&!g.error)
  const selected=known?new Set(groups.flatMap(g=>g.selected)):null
  const installed=directories.error?null:new Set(directories.names)
  return {entries:cacheEntries().map(e=>({...e,status:classifyCache(e.name,installed,selected),
    groups:groups.filter(g=>g.saved&&!g.error&&g.selected.includes(e.name)).map(g=>PROFILE_LABELS[g.profile])})),directoryError:directories.error,groupsKnown:known,error:""}
}
function safeInspect():ReturnType<typeof inspect> {
  try{return inspect()}catch(e){return {entries:[],directoryError:null,groupsKnown:false,error:"缓存读取失败："+String(e)}}
}
function size(bytes:number|null):string {
  if(bytes===null)return "未知大小"
  return bytes>=1048576?(bytes/1048576).toFixed(2)+" MB":bytes>=1024?(bytes/1024).toFixed(1)+" KB":bytes+" B"
}
const labels:Record<CacheStatus,string>={missing:"脚本已删除",unlinked:"名称未找到 · 待关联",active:"分组使用中",unused:"未选用",unknown:"状态待核实"}
type Pending={kind:"single"|"missing"|"unused";names:string[]}
export function IconCacheManager({onBack,onChanged}:{onBack:()=>void;onChanged:()=>void}) {
  const [data,setData]=useState(safeInspect())
  const [query,setQuery]=useState("")
  const [pending,setPending]=useState<Pending|null>(null)
  const [notice,setNotice]=useState("")
  const entries=data.entries
  const missing=entries.filter(e=>e.status==="missing")
  const unlinked=entries.filter(e=>e.status==="unlinked")
  const unused=entries.filter(e=>e.status==="unused")
  const filtered=entries.filter(e=>e.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const total=entries.reduce((n,e)=>n+(e.bytes??0),0)
  function reload(){setData(safeInspect());setPending(null);setNotice("")}
  function confirm(){
    if(!pending)return
    const fresh=safeInspect()
    if(fresh.error){setNotice(fresh.error);setPending(null);return}
    const names=new Set(pending.names)
    const candidates=fresh.entries.filter(e=>names.has(e.name)&&(pending.kind==="single"||e.status===pending.kind))
    let removed=0,bytes=0,failed=0
    for(const e of candidates){try{removeCustomIcon(e.name);removed++;bytes+=e.bytes??0}catch{failed++}}
    setPending(null);setData(safeInspect())
    setNotice("已删除 "+removed+" 个，移除缓存数据 "+size(bytes)+(failed?"；失败 "+failed+" 个":"")+(candidates.length<pending.names.length?"；状态变化或已不存在的项目已跳过":""))
    if(removed)onChanged()
  }
  function rows(status:CacheStatus) {
    return filtered.filter(e=>e.status===status).map(e=>
      <HStack key={e.name} spacing={12}>
        <ScriptIcon item={{name:e.name,icon:"photo",color:null}} size={44}/>
        <VStack alignment="leading" spacing={4}>
          <Text font="body" lineLimit={2}>{e.name}</Text>
          <Text font="caption" foregroundStyle="secondaryLabel">{size(e.bytes)+(e.groups.length?" · "+e.groups.join(" / "):"")}</Text>
        </VStack>
        <Spacer />
        <Button buttonStyle="borderless" role="destructive" action={()=>{setPending({kind:"single",names:[e.name]});setNotice("")}}>
          <Image systemName="trash" font={18} foregroundStyle="systemRed"/>
        </Button>
      </HStack>)
  }
  return <List listStyle="insetGroup" navigationTitle="图标缓存" navigationBarTitleDisplayMode="inline"
    toolbar={{topBarLeading:<Button title="返回" action={onBack}/>,topBarTrailing:<Button title="刷新" systemImage="arrow.clockwise" labelStyle="iconOnly" action={reload}/>}}>
    <Section header={<Text>缓存概览</Text>} footer={<Text>每个脚本仅保存一张图标；待关联的旧图标不会被批量清理。大小为实际保存的 Base64 数据量，不含系统数据库开销。</Text>}>
      <HStack><Text>已缓存图片</Text><Spacer/><Text foregroundStyle="secondaryLabel">{entries.length} 张</Text></HStack>
      <HStack><Text>缓存数据量</Text><Spacer/><Text foregroundStyle="secondaryLabel">{size(total)+(entries.some(e=>e.bytes===null)?"（部分未知）":"")}</Text></HStack>
      <HStack><Text>已删除脚本</Text><Spacer/><Text foregroundStyle="secondaryLabel">{data.directoryError||!data.groupsKnown?"待核实":missing.length+" 个"}</Text></HStack>
      {unlinked.length?<HStack><Text>待关联的旧图标</Text><Spacer/><Text foregroundStyle="systemOrange">{unlinked.length} 张 · 保留</Text></HStack>:null}
      <Button title={"清理已删除脚本（"+missing.length+"）"} systemImage="trash" role="destructive" disabled={!data.groupsKnown||!!data.directoryError||!!data.error||!missing.length} action={()=>{setPending({kind:"missing",names:missing.map(e=>e.name)});setNotice("")}}/>
      <Button title={"清理未选用图标（"+unused.length+"）"} systemImage="trash" role="destructive" disabled={!data.groupsKnown||!!data.directoryError||!!data.error||!unused.length} action={()=>{setPending({kind:"unused",names:unused.map(e=>e.name)});setNotice("")}}/>
      {data.error?<Text font="caption" foregroundStyle="systemRed">{data.error}</Text>:null}
      {data.directoryError?<Text font="caption" foregroundStyle="systemOrange">脚本目录未能完整核实，批量清理已停用。仍可手动删除指定图片。</Text>:null}
      {!data.groupsKnown?<Text font="caption" foregroundStyle="systemOrange">部分分组状态未知，不能批量清理图标。</Text>:null}
    </Section>
    {pending?<Section header={<Text>确认删除</Text>}>
      <Text>{pending.kind==="single"?"删除 "+pending.names[0]+" 的自定义图标？":"删除 "+pending.names.length+" 张"+(pending.kind==="missing"?"已删除脚本的":"未选用的")+"图标？"}</Text>
      <Text font="caption" foregroundStyle="secondaryLabel">仅删除启动台缓存，不删除脚本或分组配置；正在使用的图标将恢复默认显示。</Text>
      <Button title="确认删除图片" role="destructive" action={confirm}/>
      <Button title="取消" action={()=>setPending(null)}/>
    </Section>:null}
    {notice?<Section><Text font="caption" foregroundStyle="secondaryLabel">{notice}</Text></Section>:null}
    <Section><TextField title="搜索" prompt="搜索脚本名称" value={query} onChanged={setQuery}/></Section>
    {(["unlinked","missing","unused","active","unknown"] as const).map(status=>filtered.some(e=>e.status===status)?
      <Section key={status} header={<Text>{labels[status]}</Text>}>{rows(status)}</Section>:null)}
    {!filtered.length?<Section><VStack alignment="center" spacing={8} padding={16} frame={{maxWidth:"infinity"}}>
      <Image systemName="photo.on.rectangle" font={28} foregroundStyle="secondaryLabel"/>
      <Text foregroundStyle="secondaryLabel">{entries.length?"未找到匹配图片":"暂无缓存图片"}</Text>
    </VStack></Section>:null}
  </List>
}
