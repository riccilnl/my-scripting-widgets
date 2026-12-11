import { Button, EditButton, ForEach, HStack, Image, List, Navigation, NavigationStack, Picker, Script, Section, Spacer, Text, TextField, VStack, Widget, RoundedRectangle, ZStack, useState, useObservable, useEffect, useRef } from "scripting"
import { MAX_WIDGET_ITEMS, PROFILES, PROFILE_LABELS, defaultSelection, isControlScript, loadSelection, syncProfiles, normalizeProfile, readItem, scanScripts, type Profile, type Scan, type WidgetScriptItem } from "./shared"
import { ScriptIcon } from "./script-icon"
import { IconEditor } from "./icon-editor"
import { cachedIconNames, hasCustomIcon } from "./icon-cache"
import { IconCacheManager } from "./icon-cache-manager"
import { beginRename, resumeRename, renamePending, rememberRenameHints, renameCandidates } from "./rename"
import { RenameEditor } from "./rename-editor"
import { commitSelection, selectionRows, nativeSelection, sameSelectionRows, type SelectionRow } from "./selection"

// Storage writes are persisted asynchronously. Coalesce rapid edits and
// flush the latest request before leaving the main script.
let pendingReload: ReturnType<typeof setTimeout> | undefined
let needsReload = false
function requestReload(): boolean {
  needsReload = true
  if (pendingReload !== undefined) clearTimeout(pendingReload)
  try {
    pendingReload = setTimeout(() => {
      pendingReload = undefined
      try { Widget.reloadAll(); needsReload = false }
      catch { needsReload = true }
    }, 650)
    return true
  } catch { pendingReload = undefined; return false }
}
async function flushReload(force = false): Promise<boolean> {
  if (!needsReload && !force) return true
  if (pendingReload !== undefined) { clearTimeout(pendingReload); pendingReload = undefined }
  // Give the persistence queue an opportunity to commit before requesting
  // the cross-process WidgetKit timeline. This is not a flush guarantee.
  await new Promise<void>(resolve => setTimeout(resolve, 650))
  if (pendingReload !== undefined) { clearTimeout(pendingReload); pendingReload = undefined }
  try { Widget.reloadAll(); needsReload = false; return true }
  catch { needsReload = true; return false }
}
// Root close must terminate this script even if a navigation dismissal
// does not resolve the presentation promise.
let closingLauncher = false
async function closeLauncher():Promise<void> {
  if (closingLauncher) return
  closingLauncher = true
  try {
    if (Script.env==="index"||Script.env==="home_screen") await flushReload(true)
  } catch(error) {
    console.error("Widget refresh request failed",error)
  } finally {
    Script.exit()
  }
}
function synchronize(scan:Scan,catalog:WidgetScriptItem[]):string|null {
  try { if(renamePending())resumeRename(scan,catalog) }
  catch(e){return "改名迁移待完成："+String(e)}
  const error=syncProfiles(scan,catalog)
  if(!error)rememberRenameHints(scan)
  return error
}
function prepareInitial(profile: Profile) {
  const scan = scanScripts()
  const catalog = scan.entries.map(readItem)
  let syncError = synchronize(scan,catalog)
  if (!requestReload() && !syncError) syncError = "组件刷新请求排队失败。"
  return { scan, catalog, syncError, selection: loadSelection(profile,scan) }
}
function LauncherSettingsView({ initialProfile, initial }: { initialProfile: Profile; initial: ReturnType<typeof prepareInitial> }) {
  const [refreshingWidget, setRefreshingWidget] = useState(false)
  const [scan, setScan] = useState<Scan>(initial.scan)
  const [profile, setProfile] = useState<Profile>(initialProfile)
  const [names, setNamesState] = useState<string[]>(initial.selection.names)
  const rows=useObservable(()=>selectionRows(initialProfile,initial.selection.names))
  const committed=useRef({profile:initialProfile,names:initial.selection.names})
  const nativeHandler=useRef<(next:SelectionRow[])=>void>(()=>{})
  function setNames(next:string[],group:Profile=committed.current.profile) {
    committed.current={profile:group,names:next.slice()}
    setNamesState(next)
    const canonical=selectionRows(group,next)
    if(!sameSelectionRows(rows.value,canonical))rows.setValue(canonical)
  }
  const [error, setError] = useState<string | null>(initial.selection.error)
  const [readBlocked, setReadBlocked] = useState(!!initial.selection.error)
  const [query, setQuery] = useState("")
  const [notice, setNotice] = useState(initial.syncError ?? "")
  const [confirmClear, setConfirmClear] = useState(false)
  const [confirmDefaults,setConfirmDefaults]=useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [catalog, setCatalog] = useState(initial.catalog)
  const [iconTarget, setIconTarget] = useState<WidgetScriptItem|null>(null)
  const [iconRevision, setIconRevision] = useState(0)
  const [showCache,setShowCache] = useState(false)
  const [renameSource,setRenameSource]=useState<{name:string;suggestions:string[]}|null>(null)
  const pendingRename=renamePending()
  const byName = new Map(catalog.map(item => [item.name,item]))
  let cacheCount:number|null=null
  try{cacheCount=cachedIconNames().length}catch{/* cache failure must not prevent the launcher from rendering */}
  const selected = new Set(names)
  const filtered = catalog.filter(item => !selected.has(item.name) && !isControlScript(item.name) && item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const canEdit = !scan.error && scan.skipped === 0 && !readBlocked && !pendingRename

  function choose(next: Profile) {
    const data = loadSelection(next,scan)
    setProfile(next); setNames(data.names,next); setError(data.error); setReadBlocked(!!data.error); setNotice(""); setConfirmClear(false);setConfirmDefaults(false)
  }
  function acceptScan(fresh:Scan,nextCatalog:WidgetScriptItem[]):string|null {
    setScan(fresh)
    if(fresh.error){setNotice(fresh.error);return fresh.error}
    setCatalog(nextCatalog)
    const syncError=synchronize(fresh,nextCatalog)
    const data=loadSelection(profile,fresh)
    setNames(data.names);setError(data.error);setReadBlocked(!!data.error)
    const reloaded=requestReload()
    const issue=syncError??data.error??(!reloaded?"组件刷新请求排队失败":null)
    setNotice(issue??("已刷新 "+fresh.entries.length+" 个脚本"))
    return issue
  }
  function refresh() {
    const fresh=scanScripts()
    acceptScan(fresh,fresh.entries.map(readItem))
  }
  function apply(next: string[],expected=names): boolean {
    if (!canEdit||committed.current.profile!==profile) return false
    const result=commitSelection(profile,expected,next,scan,catalog)
    if(!result.ok){
      setNames(result.names.slice());setError(result.error);setReadBlocked(result.blocked)
      return false
    }
    setNames(result.names);setError(null);setConfirmClear(false);setConfirmDefaults(false)
    rememberRenameHints(scan)
    if(result.deleted)setIconRevision(Date.now())
    const reloaded=requestReload()
    const messages=[result.removed?"已删除 "+result.removed+" 个入口"+(result.deleted?"及 "+result.deleted+" 张图片":""):"已保存"]
    if(result.shared)messages.push(result.shared+" 张共享图片已保留")
    if(result.failed)messages.push(result.failed+" 张图片清理失败")
    if(result.warning)messages.push(result.warning)
    if(!reloaded)messages.push("请手动刷新组件")
    else if(!result.removed)messages.push("系统将刷新小组件")
    setNotice(messages.join("；"))
    return true
  }
  nativeHandler.current=(changed:SelectionRow[])=>{
    // Ignore deferred notifications that no longer describe the live list.
    if(!sameSelectionRows(changed,rows.value))return
    const current=committed.current
    const canonical=selectionRows(current.profile,current.names)
    if(sameSelectionRows(changed,canonical))return
    const next=nativeSelection(current.profile,current.names,changed)
    if(canEdit&&current.profile===profile&&next!==null&&apply(next,current.names))return
    // A failed commit may have reloaded newer saved names. Restore that state.
    const saved=committed.current
    const restored=selectionRows(saved.profile,saved.names)
    if(!sameSelectionRows(rows.value,restored))rows.setValue(restored)
  }
  useEffect(()=>{
    const listener=(changed:SelectionRow[])=>nativeHandler.current(changed)
    rows.subscribe(listener)
    return ()=>{rows.unsubscribe(listener)}
  },[rows])
  async function refreshWidget() {
    if (refreshingWidget) return
    setRefreshingWidget(true)
    try {
      setNotice(await flushReload(true) ? "已向系统提交刷新请求，实际显示由 iOS 调度。" : "组件刷新请求失败，请重试。")
    } finally { setRefreshingWidget(false) }
  }
  async function preview(family: "systemSmall" | "systemMedium" | "systemLarge" | "accessoryCircular" | "accessoryRectangular") {
    try { await Widget.preview({ family, parameters: { options: { [PROFILE_LABELS[profile]]: JSON.stringify(profile) }, default: PROFILE_LABELS[profile] } }) }
    catch { setNotice("小组件预览失败，请在桌面检查") }
  }

  const total = catalog.filter(item=>!isControlScript(item.name)).length
  const issue = scan.error ?? error ?? (scan.skipped ? scan.skipped + " 个目录无法读取" : null)
  const previews = [
    {family:"systemSmall",title:"小尺寸",detail:"2 × 2",symbol:"square"},
    {family:"systemMedium",title:"中尺寸",detail:"5 × 2",symbol:"rectangle"},
    {family:"systemLarge",title:"大尺寸",detail:"5 列 × 4 行",symbol:"square.grid.2x2"},
    {family:"accessoryRectangular",title:"锁屏矩形",detail:"2 个入口",symbol:"rectangle.roundedtop"},
    {family:"accessoryCircular",title:"锁屏圆形",detail:"1 个入口",symbol:"circle"}
  ] as const
  function openAdd() { setQuery(""); setShowAdd(true) }
  function openRename(name:string) {
    if(!canEdit||byName.has(name)||isControlScript(name))return
    setRenameSource({name,suggestions:renameCandidates(scan,name)})
  }
  function confirmRename(to:string):string|null {
    if(!renameSource||!canEdit)return "当前不能迁移"
    try {
      const fresh=scanScripts(),nextCatalog=fresh.entries.map(readItem)
      beginRename(fresh,nextCatalog,renameSource.name,to)
      setRenameSource(null)
      const issue=acceptScan(fresh,nextCatalog)
      setIconRevision(Date.now())
      setNotice("已迁移全部分组、启动链接及自定义图标"+(issue?"；"+issue:""))
      return null
    } catch(e) {
      if(renamePending()){
        setRenameSource(null)
        setNotice("迁移待完成："+String(e))
      }
      return String(e)
    }
  }
  function iconChanged() {
    setIconRevision(Date.now())
    setNotice(requestReload()?"已保存，系统将刷新小组件":"图标已保存，请手动刷新组件")
  }
  return <NavigationStack>
    <List listStyle="insetGroup" navigationTitle="脚本启动台" navigationBarTitleDisplayMode="inline"
      toolbar={{ topBarLeading: [<Button title="关闭" systemImage="xmark" labelStyle="iconOnly" action={()=>{void closeLauncher()}} />, <Button title="设置" systemImage="gearshape" labelStyle="iconOnly" action={()=>{setShowCache(false);setShowSettings(true)}} />],
        confirmationAction: <EditButton />,
        topBarTrailing: <Button title="添加脚本" systemImage="plus" labelStyle="iconOnly" disabled={!canEdit || names.length>=MAX_WIDGET_ITEMS} action={openAdd} /> }}
      sheet={[
        {isPresented:renameSource!==null,onChanged:(shown:boolean)=>{if(!shown)setRenameSource(null)},content:renameSource?<RenameEditor key={renameSource.name} from={renameSource.name} suggestions={renameSource.suggestions} catalog={catalog.filter(e=>!isControlScript(e.name)&&e.name!==renameSource.name)} onClose={()=>setRenameSource(null)} onConfirm={confirmRename}/>:<VStack/>},
        {isPresented:iconTarget!==null,onChanged:(shown:boolean)=>{if(!shown)setIconTarget(null)},content:iconTarget?<IconEditor key={iconTarget.name} item={iconTarget} onClose={()=>setIconTarget(null)} onSaved={iconChanged} />:<VStack />},
        {isPresented:showAdd,onChanged:setShowAdd,content:<NavigationStack presentationDetents={["large"]}>
          <List listStyle="insetGroup" navigationTitle="添加脚本" navigationBarTitleDisplayMode="inline"
            toolbar={{topBarTrailing:<Button title="完成" action={()=>setShowAdd(false)} />}}>
            <Section>
              <HStack spacing={9}>
                <Image systemName="magnifyingglass" foregroundStyle="secondaryLabel" font={16} />
                <TextField title="搜索脚本" prompt="搜索名称" value={query} onChanged={setQuery} />
              </HStack>
              <HStack>
                <Text font="subheadline" foregroundStyle="secondaryLabel">{filtered.length} 个可添加脚本</Text>
                <Spacer />
                <Text font="subheadline" fontWeight="medium" foregroundStyle="secondaryLabel">{names.length}/{MAX_WIDGET_ITEMS}</Text>
              </HStack>
              {error ? <Text font="caption" foregroundStyle="systemRed">{error}</Text> : null}
            </Section>
            <Section>
              {filtered.length === 0 ? <VStack spacing={8} alignment="center" padding={16} frame={{maxWidth:"infinity"}}>
                <Image systemName="magnifyingglass" font={26} foregroundStyle="secondaryLabel" />
                <Text font="subheadline" foregroundStyle="secondaryLabel">没有匹配的脚本</Text>
              </VStack> : filtered.map(item => <Button key={item.name} buttonStyle="plain" disabled={!canEdit || names.length>=MAX_WIDGET_ITEMS}
                action={()=>apply([...names,item.name])}>
                <HStack spacing={12} frame={{minHeight:40}}>
                  <VStack frame={{width:34,height:34}}><ScriptIcon key={item.name+":"+iconRevision} item={item} size={34} /></VStack>
                  <Text font="body" lineLimit={1}>{item.name}</Text>
                  <Spacer />
                  <Image systemName="plus.circle" font={21} foregroundStyle={names.length>=MAX_WIDGET_ITEMS ? "tertiaryLabel" : "systemBlue"} />
                </HStack>
              </Button>)}
            </Section>
          </List>
        </NavigationStack>},
        {isPresented:showSettings,onChanged:(shown:boolean)=>{setShowSettings(shown);if(!shown)setShowCache(false)},content:<NavigationStack presentationDetents={["large"]}>
          {showCache?<IconCacheManager onBack={()=>setShowCache(false)} onChanged={iconChanged}/>:<List listStyle="insetGroup" navigationTitle="组件设置" navigationBarTitleDisplayMode="inline"
            toolbar={{topBarTrailing:<Button title="完成" action={()=>setShowSettings(false)} />}}>
            <Section title="预览">
              {previews.map(x=><Button key={x.family} buttonStyle="plain" action={()=>{void preview(x.family)}}>
                <HStack spacing={12}>
                  <Image systemName={x.symbol} font={22} foregroundStyle="label" frame={{width:32,height:32}} />
                  <Text font="body">{x.title}</Text><Spacer />
                  <Text font="subheadline" foregroundStyle="secondaryLabel">{x.detail}</Text>
                  <Image systemName="chevron.right" font={12} foregroundStyle="tertiaryLabel" />
                </HStack>
              </Button>)}
            </Section>
            <Section header={<Text>分组参数</Text>} footer={<Text>添加桌面组件后，参数留空使用默认组，或填写 A、B、C 选择对应分组。</Text>}>
              <HStack><Text>当前分组</Text><Spacer /><Text foregroundStyle="secondaryLabel">{PROFILE_LABELS[profile]}</Text></HStack>
              <Button title="同步脚本目录" systemImage="arrow.clockwise" action={refresh} />
              <Button title={refreshingWidget ? "正在请求刷新…" : "刷新桌面组件"} systemImage="arrow.clockwise" disabled={refreshingWidget} action={()=>{void refreshWidget()}} />
              {notice ? <Text font="caption" foregroundStyle="secondaryLabel">{notice}</Text> : null}
            </Section>
            <Section header={<Text>自定义图标</Text>} footer={<Text>每个脚本只保存一张图标，更换直接覆盖。仍被其他分组选用的图片不会被自动清理。</Text>}>
              <Button buttonStyle="plain" disabled={!!pendingRename} action={()=>setShowCache(true)}>
                <HStack spacing={10}><Image systemName="photo.on.rectangle" font={20} foregroundStyle="systemBlue"/><Text>图标缓存管理</Text><Spacer/><Text foregroundStyle="secondaryLabel">{cacheCount===null?"读取失败":cacheCount+" 张"}</Text><Image systemName="chevron.right" font={12} foregroundStyle="tertiaryLabel"/></HStack>
              </Button>
            </Section>
            <Section title="配置">
              <Button title="恢复默认选择" systemImage="arrow.counterclockwise" disabled={!canEdit} action={()=>setConfirmDefaults(true)}
                confirmationDialog={{title:"恢复默认选择并清理不再使用的图片？",isPresented:confirmDefaults,onChanged:setConfirmDefaults,
                  actions:<VStack><Button title="恢复" role="destructive" action={()=>apply(defaultSelection(scan))}/><Button title="取消" role="cancel" action={()=>setConfirmDefaults(false)}/></VStack>}} />
              <Button title="清空本组" systemImage="trash" role="destructive" disabled={!canEdit || !names.length} action={()=>setConfirmClear(true)}
                confirmationDialog={{title:"清空当前分组并清理不再使用的图片？",isPresented:confirmClear,onChanged:setConfirmClear,
                  actions:<VStack><Button title="清空" role="destructive" action={()=>apply([])} /><Button title="取消" role="cancel" action={()=>setConfirmClear(false)} /></VStack>}} />
            </Section>
          </List>}
        </NavigationStack>}
      ]}>
      <Section>
        <VStack alignment="leading" spacing={10} padding={{vertical:4}}>
          <Picker title="分组" value={profile as string} onChanged={(v: string | number)=>{const p=normalizeProfile(v);if(p)choose(p)}} pickerStyle="segmented">
            {PROFILES.map(p=><Text key={p} tag={p}>{PROFILE_LABELS[p]}</Text>)}
          </Picker>
          <HStack spacing={6}>
            <Text font="subheadline" foregroundStyle="secondaryLabel">已选</Text>
            <Text font="subheadline" fontWeight="semibold">{names.length}/{MAX_WIDGET_ITEMS}</Text>
            <Spacer />
            <Text font="caption" foregroundStyle="secondaryLabel">{scan.error?"目录尚未读取":total+" 个可用脚本"}</Text>
          </HStack>
          <ZStack alignment="leading" frame={{height:4}}>
            <RoundedRectangle cornerRadius={2} fill="tertiarySystemFill" />
            <HStack spacing={2}>
              {Array.from({length:MAX_WIDGET_ITEMS},(_,i)=><RoundedRectangle key={i} cornerRadius={2} fill={i<names.length?"systemBlue":"clear"} frame={{maxWidth:"infinity",height:4}} />)}
            </HStack>
          </ZStack>
          {issue ? <HStack spacing={8}><Image systemName="exclamationmark.circle" foregroundStyle="systemOrange" /><Text font="caption" foregroundStyle="secondaryLabel">{issue}</Text></HStack> : null}
          {!canEdit&&!pendingRename?<HStack spacing={8}>
            <Text font="caption" foregroundStyle="systemOrange">暂不能修改分组，请先同步脚本目录。</Text>
            <Spacer/><Button title="同步" action={refresh}/>
          </HStack>:null}
        </VStack>
      </Section>
      {pendingRename?<Section header={<Text>改名迁移待完成</Text>}>
        <Text font="subheadline">{pendingRename.error??(pendingRename.from+" → "+pendingRename.to)}</Text>
        <Text font="caption" foregroundStyle="secondaryLabel">迁移完成前暂停修改分组和图标，保护已有配置。</Text>
        <Button title="重新同步并继续迁移" systemImage="arrow.clockwise" action={refresh}/>
        {notice?<Text font="caption" foregroundStyle="systemOrange">{notice}</Text>:null}
      </Section>:null}
      <Section header={<Text>已选脚本</Text>}
        footer={<Text foregroundStyle="secondaryLabel">点击图标更换图片；改名后点击关联；进入编辑模式后点击左侧减号删除，或拖动排序。最后一个分组移除该脚本时，同时清理图片。小、中、大组件最多显示前 4、10、20 项。</Text>}>
        {!names.length ? <VStack alignment="center" spacing={8} padding={20} frame={{maxWidth:"infinity"}}>
          <Image systemName="square.grid.2x2" font={30} foregroundStyle="secondaryLabel" />
          <Text font="headline">添加常用脚本</Text>
          <Text font="subheadline" foregroundStyle="secondaryLabel">将喜欢的脚本放在桌面上</Text>
          <Button title="添加脚本" buttonStyle="borderedProminent" disabled={!canEdit} action={openAdd} />
        </VStack> : <ForEach data={rows} editActions={canEdit?"all":null}
          builder={(row,i)=>{
            const name=row.name
            const item=byName.get(name)
            const status=isControlScript(name)?"基础服务，不显示":!item?(scan.error||scan.skipped?"尚未核实":"名称未找到"):null
            return <HStack key={row.id} spacing={12} frame={{minHeight:40}}>
              <Button buttonStyle="plain" disabled={!!pendingRename||!item||isControlScript(name)} action={()=>{if(item)setIconTarget(item)}}>
                <VStack frame={{width:34,height:34}}>
                  <ScriptIcon key={name+":"+iconRevision} item={item??{name,icon:"exclamationmark",color:null}} size={34} />
                </VStack>
              </Button>
              <VStack alignment="leading" spacing={3}>
                <Text font="body" lineLimit={1}>{name}</Text>
                {status ? <Text font="caption" foregroundStyle="systemOrange" lineLimit={1}>{status}</Text> : null}
              </VStack>
              <Spacer />
              {!item&&canEdit&&!isControlScript(name)?<Button title="关联改名" buttonStyle="borderless" action={()=>openRename(name)}/>:<Button buttonStyle="borderless" disabled={!!pendingRename||!item||isControlScript(name)} action={()=>{if(item)setIconTarget(item)}}>
                <Image systemName={hasCustomIcon(name)?"photo.fill":"photo"} font={16} foregroundStyle={hasCustomIcon(name)?"systemBlue":"secondaryLabel"} />
              </Button>}
              <Text font="caption" foregroundStyle="secondaryLabel">{String(i+1).padStart(2,"0")}</Text>
            </HStack>
          }} />}
        {names.length>0 ? <Button buttonStyle="plain" disabled={!canEdit||names.length>=MAX_WIDGET_ITEMS} action={openAdd}>
          <HStack spacing={12} padding={{vertical:4}}>
            <Image systemName="plus.circle.fill" font={23} foregroundStyle="systemBlue" frame={{width:34,height:34}} />
            <Text font="body" fontWeight="medium" foregroundStyle="systemBlue">添加脚本</Text><Spacer />
          </HStack>
        </Button> : null}
      </Section>
      {notice && !issue && notice !== "已保存；系统将刷新小组件" && notice !== "已保存，系统将刷新小组件" ? <Section><Text font="caption" foregroundStyle="secondaryLabel">{notice}</Text></Section> : null}
    </List>
  </NavigationStack>
}

async function main() {
  try {
    if (Script.env !== "index" && Script.env !== "home_screen") return
    try { await Script.requestAccess(["fileSystem"]) } catch { /* Present recovery UI even if permission is denied. */ }
    const profile = normalizeProfile(Script.queryParameters?.profile ?? Script.widgetParameter) ?? "default"
    const initial = prepareInitial(profile)
    await Navigation.present({ element: <LauncherSettingsView initialProfile={profile} initial={initial} />, modalPresentationStyle:"fullScreen" })
  }
  finally {
    await closeLauncher()
  }
}
void main()
