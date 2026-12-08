import { Button, HStack, VStack, List, Section, NavigationStack, Navigation, Text, Image, Spacer, Toolbar, ToolbarItem, ProgressView, useState, useEffect, useRef, Script } from "scripting"
import { REPO, Item, Catalog, Local, Status, loadCatalog, readCache, scanLocal, resolve, rawURL, packageName, compareVersions } from "./catalog"

const labels:Record<Status,string>={install:"获取",update:"更新",open:"打开",newer:"打开",unknown:"查看",ambiguous:"查看",renamed:"查看"}
const title=(item:Item)=>item.meta?.title||packageName(item.file)
const symbol=(item:Item)=>{
 try{const s=item.meta?.icon;return s&&UIImage.fromSFSymbol(s)?s:"shippingbox.fill"}catch{return "shippingbox.fill"}
}
function Icon({item,size=48}:{item:Item;size?:number}){
 return <VStack frame={{width:size,height:size}} background="rgba(0,122,255,0.12)" clipShape={{type:"rect",cornerRadius:12}}><Image systemName={symbol(item)} font={size*0.48} foregroundStyle="systemBlue"/></VStack>
}
function summary(item:Item,local:Local|null,status:Status){
 const remote=item.meta?.version
 if(item.error)return "安装包信息读取失败"
 if(status==="ambiguous")return "多个本地脚本匹配"
 if(status==="renamed")return "本地已改名，需确认更新方式"
 if(status==="unknown")return "版本或本地状态未确认"
 if(status==="update")return (local?.version||"未知")+" → "+remote
 if(status==="newer")return "本地 "+local?.version+" · 仓库 "+remote
 return remote?"v"+remote+(status==="open"?" · 已安装":""):"版本未提供"
}
async function handoff(item:Item){
 // 系统负责导入确认及覆盖策略，不直接修改本地脚本文件。
 // Use the stable URL so future remote-resource updates are not pinned to a commit.
 const url=Script.createImportScriptsURLScheme([rawURL(item.file)])
 const result:unknown=await Promise.resolve(Safari.openURL(url))
 if(result===false)throw Error("无法打开 Scripting 导入页面")
}
function Store(){
 const [catalog,setCatalog]=useState<Catalog|null>(readCache())
 const [locals,setLocals]=useState<{items:Local[];error:string}>({items:[],error:"等待文件系统授权"})
 const [search,setSearch]=useState("")
 const [filter,setFilter]=useState<"all"|"installed"|"updates">("all")
 const [busy,setBusy]=useState(false)
 const [stale,setStale]=useState(true)
 const [error,setError]=useState("")
 const [progress,setProgress]=useState("")
 const [selected,setSelected]=useState<string|null>(null)
 const [notice,setNotice]=useState("")
 const lock=useRef(false)
 const actionLock=useRef(false)
 async function refresh(){
 if(lock.current)return
 lock.current=true;setBusy(true);setError("");setProgress("正在连接 GitHub")
 try{
 const granted=await Script.requestAccess(["fileSystem"]).catch(()=>[])
 const allowed=granted.includes("fileSystem")
 setLocals(allowed?scanLocal():{items:[],error:"未授权本地文件系统，无法识别安装状态"})
 const data=await loadCatalog((n,total)=>setProgress("正在读取安装包 "+n+"/"+total),allowed);setCatalog(data);setStale(false)
 if(!allowed)setError("文件系统权限未授权，仍可浏览商店并在详情中导入已确认的安装包")
 }
 catch(e){setError(String(e));setStale(true)}
 finally{setBusy(false);setProgress("");lock.current=false}
 }
 useEffect(()=>{void refresh();return Script.onResume(()=>setLocals(scanLocal()))},[])
 const rows=(catalog?.items||[]).map(item=>({item,...resolve(item,locals.items,locals.error)}))
 const installed=rows.filter(x=>x.local).length,updates=rows.filter(x=>x.status==="update").length
 const failed=rows.filter(x=>x.item.error).length
 const query=search.trim().toLowerCase()
 const filtered=rows.filter(x=>(filter==="all"||(filter==="installed"&&!!x.local)||(filter==="updates"&&x.status==="update"))&&(!query||[title(x.item),x.item.file,x.item.meta?.description||""].some(s=>s.toLowerCase().includes(query))))
 const detail=rows.find(x=>x.item.file===selected)
 async function perform(item:Item,status:Status,local:Local|null){
 if(actionLock.current)return
 if(status==="ambiguous"||status==="unknown"||status==="renamed"){setSelected(item.file);return}
 if(status==="open"||status==="newer"){
 if(!local)return
 if(local.folder===Script.name){setNotice("当前已在运行个人脚本商店");return}
 actionLock.current=true
 try{const result:unknown=await Promise.resolve(Safari.openURL(Script.createRunURLScheme(local.folder)));if(result===false)throw Error("无法打开脚本")}
 catch(e){setNotice("打开失败："+String(e))}
 finally{actionLock.current=false;setLocals(scanLocal())}
 return
 }
 if(stale||busy||!item.meta||item.error){setNotice("请先刷新仓库并确认安装包");return}
 // 在导入前再读本地状态，防止缓存状态造成意外覆盖。
 const current=scanLocal(),now=resolve(item,current.items,current.error)
 setLocals(current)
 if(now.status!==status||now.local?.folder!==local?.folder){setNotice("本地状态已变化，请重新确认");return}
 actionLock.current=true
 try{await handoff(item);setNotice("已请求系统导入，完成后返回商店刷新")}
 catch(e){setNotice("无法启动导入："+String(e))}
 finally{actionLock.current=false;setLocals(scanLocal())}
 }
 const action=(x:{item:Item;status:Status;local:Local|null})=><Button title={labels[x.status]} action={()=>void perform(x.item,x.status,x.local)} buttonStyle={x.status==="install"||x.status==="update"?"borderedProminent":"bordered"} controlSize="small" disabled={(x.status==="install"||x.status==="update")&&(stale||busy||!x.item.meta||!!x.item.error)}/>
 return <NavigationStack>
 {detail?<List listStyle="insetGroup" navigationTitle="脚本详情" navigationBarTitleDisplayMode="inline" toolbar={<Toolbar><ToolbarItem placement="cancellationAction"><Button title="返回" systemImage="chevron.left" action={()=>{setSelected(null);setLocals(scanLocal())}}/></ToolbarItem></Toolbar>}>
 <Section><HStack spacing={14}><Icon item={detail.item} size={72}/><VStack alignment="leading" spacing={5}><Text font={22} fontWeight="bold">{title(detail.item)}</Text><Text foregroundStyle="secondaryLabel" font={13}>{summary(detail.item,detail.local,detail.status)}</Text></VStack><Spacer/>{action(detail)}</HStack></Section>
 <Section header={<Text>简介</Text>}><Text>{detail.item.meta?.description||"未提供简介"}</Text></Section>
 <Section header={<Text>版本与安装</Text>}><HStack><Text>仓库版本</Text><Spacer/><Text foregroundStyle="secondaryLabel">{detail.item.meta?.version||"未知"}</Text></HStack><HStack><Text>本地版本</Text><Spacer/><Text foregroundStyle="secondaryLabel">{detail.local?.version|| (detail.local?"未知":"未确认安装")}</Text></HStack><HStack><Text>安装包</Text><Spacer/><Text foregroundStyle="secondaryLabel">{(detail.item.size/1024).toFixed(1)+" KB"}</Text></HStack>{detail.item.error?<Text foregroundStyle="secondaryLabel">{detail.item.error}</Text>:null}{detail.status==="renamed"?<Text foregroundStyle="secondaryLabel">本地脚本已改名，为避免重复安装，请先使用原有远程资源更新。</Text>:null}{notice?<Text foregroundStyle="secondaryLabel">{notice}</Text>:null}{detail.status==="unknown"&&!stale&&!busy&&detail.item.meta&&!detail.item.error?<Button title="导入安装包" systemImage="arrow.down.circle" buttonStyle="bordered" action={async()=>{if(actionLock.current)return;actionLock.current=true;try{await handoff(detail.item);setNotice("已请求系统导入，请在系统页面确认是否覆盖")}catch(e){setNotice("无法启动导入："+String(e))}finally{actionLock.current=false;setLocals(scanLocal())}}}/>:null}<Button title="查看 GitHub 安装包" systemImage="arrow.up.right" action={()=>{void Safari.openURL("https://github.com/"+REPO+"/blob/main/"+encodeURIComponent(detail.item.file))}}/></Section>
 <Section header={<Text>更新日志</Text>}><Text>{detail.item.meta?.changelog||"此安装包未附带更新日志。"}</Text></Section>
 </List>:<List listStyle="insetGroup" navigationTitle="脚本商店" navigationBarTitleDisplayMode="large" searchable={{value:search,onChanged:setSearch,prompt:"搜索脚本"}} refreshable={refresh} toolbar={<Toolbar><ToolbarItem placement="cancellationAction"><Button title="关闭" systemImage="xmark" labelStyle="iconOnly" action={()=>Script.exit()}/></ToolbarItem><ToolbarItem placement="topBarTrailing"><Button title="刷新" systemImage="arrow.clockwise" labelStyle="iconOnly" disabled={busy} action={()=>void refresh()}/></ToolbarItem></Toolbar>}>
 <Section><VStack alignment="leading" spacing={14}>
 <HStack spacing={8}><Image systemName="shippingbox.fill" font={24} foregroundStyle="systemBlue"/><VStack alignment="leading" spacing={2}><Text font={20} fontWeight="bold">我的脚本库</Text><Text font={12} foregroundStyle="secondaryLabel">{REPO}</Text></VStack><Spacer/></HStack>
 <HStack spacing={12}>{([{key:"all",label:"全部",n:rows.length},{key:"installed",label:"已安装",n:locals.error?"—":installed},{key:"updates",label:"可更新",n:locals.error||rows.some(x=>x.item.error)?"—":updates}] as const).map(t=><VStack spacing={4} frame={{maxWidth:"infinity"}}><Text font={25} fontWeight="bold" foregroundStyle={filter===t.key?"systemBlue":"label"}>{String(t.n)}</Text><Button title={t.label} buttonStyle={filter===t.key?"borderedProminent":"bordered"} controlSize="small" action={()=>setFilter(t.key)}/></VStack>)}</HStack>
 {busy?<HStack><ProgressView/><Text font={12} foregroundStyle="secondaryLabel">{progress}</Text></HStack>:<Text font={12} foregroundStyle="secondaryLabel">{catalog?(stale?"缓存 · ":"已同步 · ")+new Date(catalog.checkedAt).toLocaleString():"尚未获取仓库"}</Text>}
 {error?<Text font={12} foregroundStyle="systemRed">{error}</Text>:null}
 {locals.error?<Text font={12} foregroundStyle="secondaryLabel">{locals.error}</Text>:null}
 {failed?<Text font={12} foregroundStyle="secondaryLabel">{failed+" 个安装包信息读取失败，下次刷新重试"}</Text>:null}
 {notice?<Text font={12} foregroundStyle="secondaryLabel">{notice}</Text>:null}
 </VStack></Section>
 <Section header={<Text>{filter==="all"?"全部脚本":filter==="installed"?"已安装":"可更新"}</Text>}>
 {filtered.length?filtered.map(x=><HStack spacing={11}>
 <Button buttonStyle="plain" action={()=>setSelected(x.item.file)}><HStack spacing={11}><Icon item={x.item}/><VStack alignment="leading" spacing={4} frame={{maxWidth:"infinity",alignment:"leading"}}><Text font={16} fontWeight="semibold" lineLimit={1}>{title(x.item)}</Text><Text font={12} foregroundStyle="secondaryLabel" lineLimit={2}>{x.item.meta?.description||"查看脚本详情"}</Text><Text font={11} foregroundStyle="secondaryLabel" lineLimit={1}>{summary(x.item,x.local,x.status)}</Text></VStack></HStack></Button>
 {action(x)}
 </HStack>):<VStack spacing={8} frame={{maxWidth:"infinity"}}><Image systemName={busy?"clock":"tray"} font={24} foregroundStyle="secondaryLabel"/><Text foregroundStyle="secondaryLabel">{busy?"正在加载":query?"没有匹配脚本":filter==="updates"?"没有可确认的更新":"暂无脚本"}</Text></VStack>}
 </Section>
 </List>}
 </NavigationStack>
}
async function main(){
 const q=Script.queryParameters
 if(q?.audit==="1"){
 const tests=[[compareVersions("1.10.0","1.2.0"),1],[compareVersions("1.0.0-rc.2","1.0.0"),-1],[compareVersions("1.0.0-rc.10","1.0.0-rc.2"),1],[compareVersions("1.2","1.2.0"),0],[compareVersions("unknown","1"),null]]
 const granted=await Script.requestAccess(["fileSystem"]).catch(()=>[])
 const catalog=await loadCatalog(()=>{},granted.includes("fileSystem"))
 const local=scanLocal()
 const fsProbe:Record<string,unknown>={granted}
 try{fsProbe.rootCount=(await FileManager.readDirectory(FileManager.scriptsDirectory)).length}catch(e){fsProbe.asyncError=String(e)}
 try{fsProbe.syncCount=FileManager.readDirectorySync(FileManager.scriptsDirectory).length}catch(e){fsProbe.syncError=String(e)}
 const aliasTests=[{file:"IP检测.scripting",alias:"IP"},{file:"财联社.scripting",alias:"财联社"}].map(t=>{const item=catalog.items.find(x=>x.file===t.file);return {file:t.file,pass:!!item&&resolve(item,[{folder:t.alias,name:t.alias,version:item.meta?.version||"",url:""}]).status==="open"}})
 Script.exit({fsProbe,aliasTests,checks:tests.map(([actual,expected])=>({actual,expected,pass:actual===expected})),commit:catalog.commit,count:catalog.items.length,metadata:catalog.items.map(x=>({file:x.file,version:x.meta?.version,error:x.error,status:resolve(x,local.items,local.error).status})),localCount:local.items.length,localError:local.error})
 return
 }
 Script.enableMinimize(false)
 try{await Navigation.present({element:<Store/>,modalPresentationStyle:"fullScreen"})}
 finally{Script.exit()}
}
void main()
