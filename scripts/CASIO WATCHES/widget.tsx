import {Widget,VStack,HStack,ZStack,Spacer,Text,Image,RoundedRectangle} from "scripting"
import {readHealthWidget,type HealthWidgetData} from "./health-widget-data"
import {layout,type WidgetLayout} from "./health-widget-layout"

const now=new Date()
const fmt=(v:number|null)=>v===null?"—":Math.round(v).toLocaleString("zh-CN")
const sleep=(v:number|null)=>v===null?"—":Math.floor(v/60)+"时"+Math.round(v%60)+"分"
const model=(d:HealthWidgetData)=>d.module==="3506"?"GBD-200":d.module==="3516"?"DW-H5600":"CASIO"
const date=(d:Date)=>d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")
const stamp=(n:number|null)=>n===null?"未同步":(date(new Date(n))===date(now)?"同步 ":"同步 "+(new Date(n).getMonth()+1)+"/"+new Date(n).getDate()+" ")+new Date(n).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",hour12:false})
// Reserve actual text width; use conservative 0.72 em per digit and 1 em per CJK glyph.
function fit(text:string,desired:number,width:number){const units=Array.from(text).reduce((n,c)=>n+(/[\u3000-\uffff]/.test(c)?1:.72),0);return Math.max(8,Math.floor(Math.min(desired,width/Math.max(1,units))))}
function Header({d,p}:{d:HealthWidgetData;p:WidgetLayout}){
 return <HStack spacing={4} frame={{width:p.w,height:p.head}}><Image systemName="watch.analog" font={p.label} foregroundStyle="secondaryLabel"/><Text font={p.label} fontWeight="semibold" lineLimit={1}>{model(d)}</Text><Spacer/><Text font={p.label} foregroundStyle="secondaryLabel" lineLimit={1}>健康</Text></HStack>
}
function Footer({d,p}:{d:HealthWidgetData;p:WidgetLayout}){
 const v=stamp(d.updatedAt)
 return <HStack spacing={4} frame={{width:p.w,height:p.foot}}><Image systemName="clock" font={Math.max(9,p.label-1)} foregroundStyle="secondaryLabel"/><Text font={fit(v,p.label-1,p.w-16)} foregroundStyle="secondaryLabel" lineLimit={1}>{v}</Text><Spacer/></HStack>
}
function Goal({d,p,w}:{d:HealthWidgetData;p:WidgetLayout;w:number}){
 const progress=d.steps!==null&&d.goal!==null?Math.max(0,Math.min(1,d.steps/d.goal)):null
 const caption=progress!==null&&d.steps!==null&&d.goal!==null?Math.round(d.steps/d.goal*100)+"% · "+fmt(d.goal):d.steps===null?"今日无记录":"未设目标"
 const barH=Math.max(3,Math.floor(4*p.scale))
 return <VStack alignment="leading" spacing={2} frame={{width:w,height:p.goalH,alignment:"leading"}}>
   {progress!==null?<ZStack alignment="leading" frame={{width:w,height:barH}}><RoundedRectangle cornerRadius={barH/2} fill="systemGray4" frame={{width:w,height:barH}}/>{progress>0?<RoundedRectangle cornerRadius={barH/2} fill="systemGreen" frame={{width:Math.max(1,Math.floor(w*progress)),height:barH}}/>:null}</ZStack>:null}
   <Text font={fit(caption,p.label-1,w)} foregroundStyle="secondaryLabel" lineLimit={1}>{caption}</Text>
 </VStack>
}
function Steps({d,p,w,h,withGoal}:{d:HealthWidgetData;p:WidgetLayout;w:number;h:number;withGoal:boolean}){
 const v=fmt(d.steps),f=fit(v,Math.min(p.hero,Math.max(18,h-(withGoal?p.goalH:0)-p.label-10)),w)
 return <VStack alignment="leading" spacing={2} frame={{width:w,height:h,alignment:"leading"}}>
   <Text font={p.label} foregroundStyle="secondaryLabel" lineLimit={1}>今日步数</Text>
   <Text font={f} fontWeight="bold" lineLimit={1}>{v}</Text>
   {withGoal?<Goal d={d} p={p} w={w}/>:null}
 </VStack>
}
function InlineMetric({label,value,unit,icon,p,w,h}:{label:string;value:string;unit:string;icon:string;p:WidgetLayout;w:number;h:number}){
 const val=unit?value+" "+unit:value
 return <VStack alignment="leading" spacing={3} frame={{width:w,height:h,alignment:"leading"}}>
  <HStack spacing={3}><Image systemName={icon} font={p.label} foregroundStyle="secondaryLabel"/><Text font={fit(label,p.label,w-16)} foregroundStyle="secondaryLabel" lineLimit={1}>{label}</Text><Spacer/></HStack>
  <Text font={fit(val,Math.min(24,Math.max(13,h-p.label-8)),w)} fontWeight="semibold" lineLimit={1}>{val}</Text>
 </VStack>
}
function SevenDays({d,p}:{d:HealthWidgetData;p:WidgetLayout}){
 const rows=d.history,barGap=Math.max(3,p.gap),bw=Math.floor((p.w-barGap*6)/7),labelH=Math.max(11,p.label+2)
 const bh=Math.max(8,p.chartH-labelH*2-p.gap-4)
 const maximum=Math.max(1,...rows.map(r=>r.steps??0))
 return <VStack alignment="leading" spacing={p.gap} frame={{width:p.w,height:p.chartH,alignment:"topLeading"}}>
  <HStack spacing={4}><Text font={p.label} fontWeight="semibold">近七日步数</Text><Spacer/><Text font={p.label-1} foregroundStyle="secondaryLabel">{rows.some(r=>r.steps!==null)?"最高 "+fmt(maximum===1&&rows.every(r=>!r.steps)?0:maximum):"暂无记录"}</Text></HStack>
  {rows.length===7?<HStack alignment="bottom" spacing={barGap}>
   {rows.map((r,i)=><VStack key={r.date} spacing={3} frame={{width:bw}}>
    <VStack spacing={0} frame={{width:bw,height:bh,alignment:"bottom"}}>
     <RoundedRectangle cornerRadius={3} fill={r.steps===null?"systemGray4":i===6?"systemGreen":"systemGray2"} frame={{width:Math.max(4,Math.floor(bw*.58)),height:r.steps===null?2:Math.max(3,Math.floor(bh*r.steps/maximum))}}/>
    </VStack>
    <Text font={Math.max(8,p.label-1)} foregroundStyle={i===6?"label":"secondaryLabel"} lineLimit={1}>{i===6?"今":r.date.slice(8)}</Text>
   </VStack>)}
  </HStack>:<Text font={p.label} foregroundStyle="secondaryLabel">同步后显示历史</Text>}
 </VStack>
}
function HealthWidget({d}:{d:HealthWidgetData}){
 const family=String(Widget.family),size=Widget.displaySize
 if(family==="accessoryInline")return <Text>步数 {fmt(d.steps)}</Text>
 if(family==="accessoryCircular")return <VStack spacing={1}><Image systemName="figure.walk"/><Text font={12} fontWeight="semibold" lineLimit={1}>{fmt(d.steps)}</Text></VStack>
 if(family.startsWith("accessory"))return <VStack alignment="leading" spacing={2}><Text font="caption2">CASIO 今日步数</Text><Text font="headline" lineLimit={1}>{fmt(d.steps)}</Text></VStack>
 const p=layout(family,size.width,size.height)
 if(d.error)return <VStack alignment="leading" spacing={p.gap} frame={{width:p.w,height:p.h}}><Header d={d} p={p}/><Spacer/><Text font={p.label+2} foregroundStyle="secondaryLabel">{d.error}</Text><Spacer/><Footer d={d} p={p}/></VStack>
 if(p.mode==="small")return <VStack alignment="leading" spacing={p.gap} frame={{width:p.w,height:p.h}}>
   <Header d={d} p={p}/>
   <VStack alignment="leading" spacing={p.gap} frame={{width:p.w,height:p.body}}>
     <Steps d={d} p={p} w={p.w} h={p.smallMain} withGoal={false}/>
     <Goal d={d} p={p} w={p.w}/>
     <HStack spacing={4} frame={{width:p.w,height:Math.floor(15*p.scale)}}><Image systemName="flame" font={p.label} foregroundStyle="secondaryLabel"/><Text font={fit(fmt(d.kcal)+" kcal",p.label,p.w-18)} fontWeight="semibold" lineLimit={1}>{fmt(d.kcal)} kcal</Text><Spacer/></HStack>
   </VStack>
   <Footer d={d} p={p}/>
 </VStack>
 if(p.mode==="medium")return <VStack alignment="leading" spacing={p.gap} frame={{width:p.w,height:p.h}}>
   <Header d={d} p={p}/>
   <HStack spacing={p.colGap} frame={{width:p.w,height:p.body}}>
     <Steps d={d} p={p} w={p.left} h={p.body} withGoal={true}/>
     <VStack alignment="leading" spacing={3} frame={{width:p.right,height:p.body}}>
       <InlineMetric label="今日消耗" value={fmt(d.kcal)} unit="kcal" icon="flame" p={p} w={p.right} h={d.module==="3516"?Math.floor((p.body-3)/2):p.body}/>
       {d.module==="3516"?<HStack spacing={4}><Image systemName="heart.fill" font={p.label} foregroundStyle="systemRed"/><Text font={fit(fmt(d.heartRate)+" bpm",p.label+3,p.right-16)} fontWeight="semibold" lineLimit={1}>{fmt(d.heartRate)} bpm</Text><Spacer/></HStack>:null}
     </VStack>
   </HStack>
   <Footer d={d} p={p}/>
 </VStack>
 const count=d.module==="3516"?3:2,w=Math.floor((p.w-p.gap*(count-1))/count)
 return <VStack alignment="leading" spacing={p.gap} frame={{width:p.w,height:p.h}}>
   <Header d={d} p={p}/>
   <VStack alignment="leading" spacing={p.gap} frame={{width:p.w,height:p.body}}>
    <HStack spacing={p.colGap} frame={{width:p.w,height:p.heroH}}><Steps d={d} p={p} w={p.left} h={p.heroH} withGoal={true}/><InlineMetric label="今日消耗" value={fmt(d.kcal)} unit="kcal" icon="flame" p={p} w={p.right} h={p.heroH}/></HStack>
    <HStack spacing={p.gap} frame={{width:p.w,height:p.metricH}}>
     {d.module==="3516"?<><InlineMetric label="今日心率" value={fmt(d.heartRate)} unit="bpm" icon="heart" p={p} w={w} h={p.metricH}/><InlineMetric label="静息心率" value={fmt(d.resting)} unit="bpm" icon="heart.text.square" p={p} w={w} h={p.metricH}/><InlineMetric label={d.sleepDate?"睡眠 "+d.sleepDate.slice(5):"最近睡眠"} value={sleep(d.sleepMinutes)} unit="" icon="moon.zzz" p={p} w={w} h={p.metricH}/></>:<><InlineMetric label="步数目标" value={fmt(d.goal)} unit="步" icon="target" p={p} w={w} h={p.metricH}/><InlineMetric label="已记录天数" value={String(d.history.filter(r=>r.steps!==null).length)} unit="/ 7" icon="calendar" p={p} w={w} h={p.metricH}/></>}
    </HStack>
    <SevenDays d={d} p={p}/>
   </VStack>
   <Footer d={d} p={p}/>
 </VStack>
}
let d:HealthWidgetData
try{d=readHealthWidget(key=>Storage.get(key,{shared:true}),Widget.parameter,now)}
catch(_){d=readHealthWidget(()=>null,null,now);d.error="读取缓存失败"}
Widget.present(<HealthWidget d={d}/>,{policy:"after",date:new Date(now.getTime()+15*60*1000)})
