import {Widget,VStack,HStack,Spacer,Text,Image,ProgressView} from "scripting"
import {readHealthWidget,type HealthWidgetData} from "./health-widget-data"

const now=new Date()
const fmt=(n:number|null)=>n===null?"—":Math.round(n).toLocaleString("zh-CN")
const sleep=(n:number|null)=>n===null?"—":Math.floor(n/60)+"时 "+Math.round(n%60)+"分"
const clock=(n:number|null)=>n===null?"尚未同步":new Date(n).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false})
function Metric({label,value,unit,icon}:{label:string;value:string;unit:string;icon:string}){
 return <VStack alignment="leading" spacing={3} frame={{maxWidth:"infinity"}}>
  <HStack spacing={4}><Image systemName={icon} foregroundStyle="secondaryLabel"/><Text font="caption2" foregroundStyle="secondaryLabel">{label}</Text><Spacer/></HStack>
  <Text font="title3" fontWeight="semibold" lineLimit={1}>{value}</Text>
  <Text font="caption2" foregroundStyle="secondaryLabel">{unit}</Text>
 </VStack>
}
function Header({d}:{d:HealthWidgetData}){
 return <HStack spacing={5}><Image systemName="watch.analog" foregroundStyle="secondaryLabel"/><Text font="caption" fontWeight="semibold">{d.module==="3506"?"GBD-200":d.module==="3516"?"DW-H5600":"CASIO"}</Text><Spacer/><Text font="caption2" foregroundStyle="secondaryLabel">健康</Text></HStack>
}
function Goal({d}:{d:HealthWidgetData}){
 return d.goal!==null&&d.steps!==null?<VStack alignment="leading" spacing={3}>
  <ProgressView value={Math.min(d.steps,d.goal)} total={d.goal} progressViewStyle="linear"/>
  <HStack><Text font="caption2" foregroundStyle="secondaryLabel">目标 {fmt(d.goal)} 步</Text><Spacer/><Text font="caption2">{Math.round(d.steps/d.goal*100)}%</Text></HStack>
 </VStack>:<Text font="caption2" foregroundStyle="secondaryLabel">{d.steps===null?"今日无同步记录":"未设置步数目标"}</Text>
}
function Footer({d}:{d:HealthWidgetData}){return <Text font="caption2" foregroundStyle="secondaryLabel" lineLimit={1}>{d.updatedAt===null?"尚未同步": "同步 "+clock(d.updatedAt)}</Text>}
function HealthWidget({d}:{d:HealthWidgetData}){
 const family=Widget.family,small=family==="systemSmall",large=family==="systemLarge"||String(family).startsWith("systemExtraLarge"),accessory=String(family).startsWith("accessory")
 if(accessory)return <VStack alignment="leading" spacing={2}><Text font="caption2">CASIO 步数</Text><Text font="headline">{fmt(d.steps)}</Text></VStack>
 if(d.error)return <VStack alignment="leading" spacing={8}><Header d={d}/><Spacer/><Image systemName="watch.analog" font="title2" foregroundStyle="secondaryLabel"/><Text font="subheadline" foregroundStyle="secondaryLabel">{d.error}</Text><Spacer/></VStack>
 if(small)return <VStack alignment="leading" spacing={6}>
   <Header d={d}/><Spacer/>
   <Text font="caption2" foregroundStyle="secondaryLabel">今日步数</Text>
   <Text font="largeTitle" fontWeight="semibold" lineLimit={1}>{fmt(d.steps)}</Text>
   <Goal d={d}/><Spacer/>
   <HStack spacing={5}><Image systemName="flame" foregroundStyle="secondaryLabel"/><Text font="caption" fontWeight="medium">{fmt(d.kcal)} kcal</Text><Spacer/></HStack>
   <Footer d={d}/>
 </VStack>
 return <VStack alignment="leading" spacing={8}>
   <Header d={d}/>
   <HStack spacing={14}>
     <VStack alignment="leading" spacing={4} frame={{maxWidth:"infinity"}}><Text font="caption" foregroundStyle="secondaryLabel">今日步数</Text><Text font="largeTitle" fontWeight="semibold" lineLimit={1}>{fmt(d.steps)}</Text><Goal d={d}/></VStack>
     <VStack alignment="leading" spacing={7} frame={{maxWidth:"infinity"}}>
       <Metric label="今日消耗" value={fmt(d.kcal)} unit="kcal" icon="flame"/>
       {d.module==="3516"?<HStack spacing={4}><Image systemName="heart" foregroundStyle="secondaryLabel"/><Text font="caption">{fmt(d.heartRate)} bpm</Text></HStack>:null}
     </VStack>
   </HStack>
   {large?<><HStack spacing={10}>
     {d.module==="3516"?<><Metric label="静息心率" value={fmt(d.resting)} unit="bpm" icon="heart.text.square"/><Metric label="最近睡眠" value={sleep(d.sleepMinutes)} unit={d.sleepDate??"无记录"} icon="moon.zzz"/></>:<Text font="caption" foregroundStyle="secondaryLabel">活动记录 · 近七日</Text>}
   </HStack>
   <Text font="caption" fontWeight="semibold">近七日步数</Text>
   {d.history.length?<VStack spacing={3}>{d.history.map(row=><HStack key={row.date} spacing={6}><Text font="caption2" foregroundStyle="secondaryLabel">{row.date.slice(5)}</Text><Spacer/><Text font="caption2">{fmt(row.steps)} 步</Text></HStack>)}</VStack>:<Text font="caption" foregroundStyle="secondaryLabel">尚无活动记录</Text>}
   </>:null}
   <Spacer/><Footer d={d}/>
 </VStack>
}
let d:HealthWidgetData
try{d=readHealthWidget(key=>Storage.get(key,{shared:true}),Widget.parameter,now)}
catch(_){d=readHealthWidget(()=>null,null,now);d.error="读取缓存失败"}
Widget.present(<HealthWidget d={d}/>,{policy:"after",date:new Date(now.getTime()+15*60*1000)})
