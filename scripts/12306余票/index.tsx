import {
  Navigation, NavigationStack, TabView, Tab, Script, ScrollView, LazyVStack, VStack, HStack,
  Text, Button, Spacer, Divider, ProgressView,
  useState, useRef, useObservable, useEffect, type Color
} from "scripting"
import { searchTickets, searchTransfers, trainStops, getStations, searchTrainCode, queryFullRoute, queryStationSale, queryGate, queryDelay, queryFallbackFare, type Train, type Stop } from "./api"
import { todayChina, shiftDate, dateLabel, hasSeat, matches } from "./model"
import { sortJourneys, type Journey, type Sort, type Station } from "./interline"
import { stationMatches, cityMatches, type TrainMatch } from "./details"
import type { SaleRow, TransferSuggestion } from "./services"
import { Icon,Card,IconButton,Action,Header,SectionTitle,ChoiceBar,StationField,DateControl,Status,SeatGrid,TrainCard,TransferCard,StopsCard } from "./components"

const accent: Color = "systemBlue"
const surface: Color = "secondarySystemGroupedBackground"
const background: Color = "systemGroupedBackground"
const muted: Color = "secondaryLabel"
const fill: Color = "tertiarySystemFill"
type Mode = "direct" | "transfer"
type Screen = "home" | "results" | "stops"
type HomeTab = "tickets" | "train" | "station"
type Query = { from: string; to: string; via: string; date: string }
type Result = { query: Query; loading: boolean; transferLoading:boolean; transferLoaded:boolean; directError: string; transferError: string; trains: Train[]; connections: Journey[]; partial: boolean; rejected: number; suggestedStations:TransferSuggestion[] }
type Detail = { train: Train; date: string; loading: boolean; error: string; stops: Stop[] }
const filters = ["全部", "高铁动车", "高铁", "动车", "普速"]
const message = (e: unknown) => e instanceof Error ? e.message : String(e)
const wide = { maxWidth: "infinity" as const, alignment: "leading" as const }
const rounded = { type: "rect" as const, cornerRadius: 16 }

function App() {
  const dismiss = Navigation.useDismiss()
  const [screen, setScreen] = useState<Screen>("home")
  const [homeTab, setHomeTabState] = useState<HomeTab>("tickets")
  const tabSelection = useObservable<string>("tickets")
  function setHomeTab(value:HomeTab) { tabSelection.setValue(value); setHomeTabState(value) }
  useEffect(() => {
    const listener = (v:string) => { if(v==="tickets"||v==="train"||v==="station"){setHomeTabState(v);setEditing(null)} }
    tabSelection.subscribe(listener)
    return () => { tabSelection.unsubscribe(listener) }
  }, [])
  const [directory, setDirectory] = useState<Station[]>([])
  const [stationLoading, setStationLoading] = useState(false)
  const [stationError, setStationError] = useState("")
  const [stationQuery, setStationQuery] = useState("")
  const [editing, setEditing] = useState<"from" | "to" | "via" | null>(null)
  const [trainCode, setTrainCode] = useState("")
  const [trainDate, setTrainDate] = useState(todayChina())
  const [trainMatches, setTrainMatches] = useState<TrainMatch[]>([])
  const [route, setRoute] = useState<{ train: TrainMatch; date: string; stops: Stop[] } | null>(null)
  const [trainError, setTrainError] = useState("")
  const [trainBusy, setTrainBusy] = useState(false)
  const [trainSearched, setTrainSearched] = useState(false)
  const [serviceStation,setServiceStation]=useState("")
  const [serviceMode,setServiceMode]=useState("检票口")
  const [serviceDirection,setServiceDirection]=useState("出发")
  const [serviceText,setServiceText]=useState("")
  const [serviceBusy,setServiceBusy]=useState(false)
  const [saleDate,setSaleDate]=useState(todayChina())
  const [saleRows,setSaleRows]=useState<SaleRow[]>([])
  const [saleLabel,setSaleLabel]=useState("")
  const [saleError,setSaleError]=useState("")
  const [saleBusy,setSaleBusy]=useState(false)
  const [fareError,setFareError]=useState("")
  const [fareBusy,setFareBusy]=useState(false)
  const servicePending=useRef(false),salePending=useRef(false),farePending=useRef(false)
  const stationPending = useRef(false)
  const routePending = useRef(false)
  const [mode, setMode] = useState<Mode>("direct")
  const [from, setFrom] = useState("广州")
  const [to, setTo] = useState("重庆")
  const [via, setVia] = useState("")
  const [date, setDate] = useState(todayChina())
  const [type, setType] = useState("高铁动车")
  const [sort, setSort] = useState<Sort>("总历时")
  const [availableOnly, setAvailableOnly] = useState(false)
  const [expandSuggestions,setExpandSuggestions]=useState(false)
  const transferPending=useRef(false)
  const [formError, setFormError] = useState("")
  const [result, setResult] = useState<Result | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  async function loadSale() {
    if(salePending.current)return
    salePending.current=true;setSaleBusy(true);setSaleRows([]);setSaleError("")
    const place=stationQuery.trim(),day=saleDate
    setSaleLabel(place+" · "+day)
    try {setSaleRows(await queryStationSale(day,place))}
    catch(e){setSaleError(message(e))}
    finally{salePending.current=false;setSaleBusy(false)}
  }
  async function loadService() {
    if(servicePending.current)return
    servicePending.current=true;setServiceBusy(true);setServiceText("")
    const code=trainCode.trim().toUpperCase(), station=serviceStation.trim(), day=trainDate, mode=serviceMode
    try {
      const r=mode==="检票口"?await queryGate(day,code,station):await queryDelay(code,station,serviceDirection==="出发")
      setServiceText([code,station,mode==="检票口"?day:"当日 "+serviceDirection,r.text].join(" · "))
    }catch(e){setServiceText(message(e))}
    finally{servicePending.current=false;setServiceBusy(false)}
  }
  async function loadFare() {
    if(!detail||farePending.current||pending.current)return
    const snapshot=detail
    farePending.current=true;setFareBusy(true);setFareError("")
    try {
      const seats=await queryFallbackFare(snapshot.train,snapshot.date)
      if(!seats.some((s,i)=>s.price!==undefined&&snapshot.train.seats[i]?.price===undefined))setFareError("暂无新增票价")
      const same=(t:Train,day:string)=>day===snapshot.date&&t.trainNo===snapshot.train.trainNo&&t.fromCode===snapshot.train.fromCode&&t.toCode===snapshot.train.toCode
      const update=(t:Train,day:string)=>same(t,day)?{...t,seats}:t
      setDetail(old=>old&&same(old.train,old.date)?{...old,train:{...old.train,seats}}:old)
      setResult(old=>old?{...old,trains:old.trains.map(t=>update(t,old.query.date)),connections:old.connections.map(c=>({...c,first:update(c.first,c.firstDate),second:update(c.second,c.secondDate)}))}:old)
    }catch(e){setFareError(message(e))}
    finally{farePending.current=false;setFareBusy(false)}
  }
  async function loadDirectory() {
    if(stationPending.current || directory.length) return
    stationPending.current=true;setStationLoading(true);setStationError("")
    try { setDirectory(await getStations()) } catch(e) { setStationError(message(e)) }
    finally { stationPending.current=false;setStationLoading(false) }
  }
  useEffect(() => { if(homeTab==="station") void loadDirectory() }, [homeTab])
  function editStation(field:"from"|"to"|"via",value:string) {
    setEditing(field);setStationQuery(value);setFormError("")
    if(field==="from")setFrom(value);else if(field==="to")setTo(value);else setVia(value)
    void loadDirectory()
  }
  function selectStation(value:string) {
    if(editing==="from")setFrom(value);else if(editing==="to")setTo(value);else if(editing==="via")setVia(value)
    setEditing(null);setFormError("")
  }
  async function loadRoute(train:TrainMatch,date:string) {
    if(routePending.current)return
    routePending.current=true;setTrainBusy(true);setTrainError("");setRoute(null)
    try {setRoute({train,date,stops:await queryFullRoute(date,train.no)})}
    catch(e){setTrainError(message(e))}
    finally{routePending.current=false;setTrainBusy(false)}
  }
  async function searchCode() {
    if(routePending.current)return
    routePending.current=true;setTrainBusy(true);setTrainError("");setTrainMatches([]);setRoute(null);setTrainSearched(false)
    const snapshot=trainDate
    let list:TrainMatch[]=[]
    try{list=await searchTrainCode(snapshot,trainCode);setTrainMatches(list);setTrainSearched(true)}
    catch(e){setTrainError(message(e))}
    finally{routePending.current=false;setTrainBusy(false)}
    if(list.length===1)await loadRoute(list[0],snapshot)
  }
  function changeField(setter: (v: string) => void, value: string) { setter(value); setFormError("") }
  async function query(q: Query, preferTransfer=false) {
    if (pending.current || transferPending.current || farePending.current) return
    const snapshot = { ...q, from: q.from.trim(), to: q.to.trim(), via: q.via.trim() }
    const error = !snapshot.from || !snapshot.to ? "请输入出发站和到达站"
      : snapshot.from === snapshot.to ? "出发站与到达站不能相同"
      : snapshot.date < todayChina() ? "请选择今天或之后的日期"
      : snapshot.via && [snapshot.from, snapshot.to].includes(snapshot.via) ? "请输入不同的中转站" : ""
    if (error) {
      setFormError(error); setScreen("home"); return
    }
    pending.current = true; setBusy(true); setFormError("")
    const initial: Result = { query: snapshot, loading: true, transferLoading:false, transferLoaded:false, directError: "", transferError: "", trains: [], connections: [], partial: false, rejected: 0, suggestedStations: [] }
    setExpandSuggestions(false);setResult(initial); setMode("direct"); setScreen("results")
    let next = initial
    try {
      try { next = { ...next, trains: await searchTickets(snapshot.date, snapshot.from, snapshot.to) } }
      catch (e) { next = { ...next, directError: message(e) } }
      next={...next,loading:false}
      setResult(next)
    } finally { pending.current = false; setBusy(false) }
    const eligible = next.trains.some(t => matches(t, type) && hasSeat(t))
    if(preferTransfer||snapshot.via||(!eligible&&!next.directError)){
      setMode("transfer")
      await loadTransfers(next)
    }
  }
  async function loadTransfers(snapshot:Result) {
    if(transferPending.current||pending.current)return
    transferPending.current=true
    const q=snapshot.query
    setResult(old=>old&&old.query.date===q.date&&old.query.from===q.from&&old.query.to===q.to&&old.query.via===q.via?{...old,transferLoading:true,transferError:""}:old)
    try{
      const data=await searchTransfers(q.date,q.from,q.to,q.via)
      setResult(old=>old&&old.query.date===q.date&&old.query.from===q.from&&old.query.to===q.to&&old.query.via===q.via?{...old,transferLoading:false,transferLoaded:true,connections:data.journeys,partial:data.partial,rejected:data.rejected,suggestedStations:data.suggestedStations}:old)
    }catch(e){
      setResult(old=>old&&old.query.date===q.date&&old.query.from===q.from&&old.query.to===q.to&&old.query.via===q.via?{...old,transferLoading:false,transferLoaded:false,transferError:message(e)}:old)
    }finally{transferPending.current=false}
  }
  function switchMode(value:Mode) {
    if(pending.current||!result)return
    setMode(value)
    if(value==="transfer"&&!result.transferLoaded&&!result.transferLoading)void loadTransfers(result)
  }
  async function openStops(train: Train, travelDate: string) {
    if (pending.current || farePending.current) return
    pending.current = true; setBusy(true)
    const initial: Detail = { train, date: travelDate, loading: true, error: "", stops: [] }
    setFareError("");setDetail(initial); setScreen("stops")
    try {
      const stops = await trainStops(train, travelDate)
      setDetail({ ...initial, loading: false, stops })
    } catch (e) { setDetail({ ...initial, loading: false, error: message(e) }) }
    finally { pending.current = false; setBusy(false) }
  }
  function changeResultDay(offset: number) {
    if (!result || pending.current || transferPending.current || farePending.current) return
    const next = shiftDate(result.query.date, offset)
    if (next < todayChina()) return
    setDate(next); void query({ ...result.query, date: next },mode==="transfer")
  }
  const suggestions = stationMatches(directory, stationQuery)
  const cities = cityMatches(directory, stationQuery)
  const q = result?.query
  const trains = result?.trains.filter(t => matches(t, type) && (!availableOnly || hasSeat(t))) ?? []
  const connections = sortJourneys(result?.connections.filter(c => matches(c.first, type) && matches(c.second, type) && (!availableOnly || (hasSeat(c.first) && hasSeat(c.second)))) ?? [], sort)
  const resultError = mode === "direct" ? result?.directError : result?.transferError
  const resultLoading = mode==="direct"?result?.loading:result?.transferLoading
  const back = screen === "stops" ? () => setScreen("results") : screen === "results" ? () => setScreen("home") : undefined
  return <NavigationStack>
    <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background={background}
      toolbarVisibility={{ visibility: "hidden", bars: ["navigationBar"] }}>
      <Header title={screen === "home" ? homeTab === "train" ? "车次查询" : homeTab === "station" ? "车站查询" : "12306余票" : screen === "stops" ? "经停站" : "出行方案"}
        back={back} close={dismiss} busy={busy||!!result?.transferLoading||fareBusy}
        refresh={screen === "results" && q ? () => { void query(q,mode==="transfer") } : screen === "stops" && detail ? () => { void openStops(detail.train, detail.date) } : undefined} />
      {screen === "home" ? <TabView selection={tabSelection} tint={accent} frame={{maxWidth:"infinity",maxHeight:"infinity"}}>
      <Tab title="余票" systemImage="tram.fill" value="tickets"><ScrollView scrollIndicator="hidden" frame={{ maxHeight: "infinity" }}>
        <VStack spacing={16} alignment="leading" padding={{ horizontal: 16, top: 8, bottom: 24 }} frame={{ maxWidth: 660 }}>
          <Card>
            <HStack spacing={10} alignment="center">
              <StationField title="出发城市 / 车站" value={from} change={v => editStation("from",v)} />
              <IconButton icon="arrow.left.arrow.right" label="交换出发站和到达站" action={() => { setFrom(to); setTo(from); setFormError("") }} />
              <StationField title="到达城市 / 车站" value={to} change={v => editStation("to",v)} />
            </HStack>
            <VStack alignment="leading" spacing={10}><Divider /><StationField title="指定中转地（可选，留空自动推荐）" value={via} change={v => editStation("via",v)} /></VStack>
            <Divider />
            <DateControl date={date} change={v => changeField(setDate, v)} />
          </Card>
          {editing ? <Card>
            <HStack><Text font="headline">选择城市 / 车站</Text><Spacer/><Button title="收起" action={()=>setEditing(null)}/></HStack>
            {stationLoading ? <ProgressView/> : null}
            {stationError ? <Button title="加载失败，重试" action={()=>void loadDirectory()}/> : null}
            {cities.map(c=><Button key={"city:"+c} action={()=>selectStation(c)} buttonStyle="plain"><HStack frame={{minHeight:40}}><Text>{c}</Text><Spacer/><Text font="caption" foregroundStyle={muted}>全部车站</Text></HStack></Button>)}
            {suggestions.slice(0,8).map(s=><Button key={s.code} action={()=>selectStation(directory.filter(x=>x.name.replace(/\s+/g,"")===s.name.replace(/\s+/g,"")).length>1?s.code:s.name+"站")} buttonStyle="plain"><HStack frame={{minHeight:40}}><Text>{s.name}</Text><Spacer/><Text font="caption" foregroundStyle={muted}>{s.city}</Text></HStack></Button>)}
          </Card> : null}
          <VStack alignment="leading" spacing={8} frame={wide}>
            <SectionTitle title="车次类型" /><ChoiceBar values={filters} value={type} change={setType} />
          </VStack>
          {formError ? <Text foregroundStyle="systemRed" font="subheadline" frame={wide}>{formError}</Text> : null}
          <Action title={busy ? "查询中…" : "查询出行方案"} disabled={busy||!!result?.transferLoading} action={() => { void query({ from, to, via, date }) }} />
          <Card>
            <HStack spacing={10}><Icon name="info.circle" color={accent} /><Text font="subheadline" fontWeight="semibold">查询说明</Text></HStack>
            <Text font="subheadline" foregroundStyle={muted} frame={wide}>输入城市或具体车站。没有合适的有票直达车次时自动查询中转，也可切换中转主动查询。跨站换乘请预留交通时间。</Text>
          </Card>
        </VStack>
      </ScrollView></Tab>
      <Tab title="车次" systemImage="list.bullet.rectangle" value="train">
        <ScrollView scrollIndicator="hidden" frame={{maxHeight:"infinity"}}>
          <VStack alignment="leading" spacing={14} padding={16} frame={{maxWidth:660}}>
            <Card>
              <StationField title="车次号" value={trainCode} change={v=>{if(routePending.current||servicePending.current)return;setServiceText("");setTrainCode(v);setTrainMatches([]);setRoute(null);setTrainSearched(false);setTrainError("")}}/>
              <Divider/><DateControl date={trainDate} change={v=>{if(routePending.current||servicePending.current)return;setServiceText("");setTrainDate(v);setTrainMatches([]);setRoute(null);setTrainSearched(false);setTrainError("")}}/>
              <Action title="查询完整时刻表" loading={trainBusy} disabled={!trainCode.trim()} action={()=>void searchCode()}/>
            </Card>
            {trainError ? <Status icon="exclamationmark.triangle" title="查询失败" detail={trainError} retry={()=>void searchCode()}/> : null}
            {trainSearched&&!trainMatches.length&&!trainBusy ? <Status icon="tram" title="未找到该车次"/> : null}
            {trainMatches.length>1 ? <Card>{trainMatches.map(t=><Button key={t.no} disabled={trainBusy} action={()=>void loadRoute(t,trainDate)} buttonStyle="plain"><HStack frame={{minHeight:44}}><Text fontWeight="semibold">{t.code}</Text><Spacer/><Text font="caption">{t.from+" → "+t.to}</Text><Icon name="chevron.right"/></HStack></Button>)}</Card> : null}
            <Card>
              <SectionTitle title="乘车信息"/><ChoiceBar values={["检票口","正晚点"]} value={serviceMode} change={v=>{if(servicePending.current)return;setServiceMode(v);setServiceText("")}}/>
              <StationField title="具体乘车站" value={serviceStation} change={v=>{if(!servicePending.current){setServiceStation(v);setServiceText("")}}}/>
              {serviceMode==="正晚点"?<ChoiceBar values={["出发","到达"]} value={serviceDirection} change={v=>{if(!servicePending.current){setServiceDirection(v);setServiceText("")}}}/>:null}
              <Action title={"查询"+serviceMode} disabled={!trainCode.trim()||!serviceStation.trim()} loading={serviceBusy} action={()=>void loadService()}/>
              {serviceText?<Text font="subheadline" frame={wide}>{serviceText}</Text>:null}
              <Text font="caption" foregroundStyle={muted}>正晚点仅查询当日；检票口使用上方乘车日期。若官网要求验证码，请在铁路12306查询。</Text>
            </Card>
            {route ? <Card>
              <Text font="title2" fontWeight="bold">{route.train.code}</Text><Text foregroundStyle={muted}>{route.date+" · "+route.train.from+" → "+route.train.to}</Text>
              <Divider/>
              <HStack><Text font="caption" foregroundStyle={muted} frame={wide}>车站</Text><Text font="caption" foregroundStyle={muted} frame={{width:60}}>到达</Text><Text font="caption" foregroundStyle={muted} frame={{width:60}}>出发</Text></HStack>
              {route.stops.map((s,i)=><VStack key={i} spacing={8}><Divider/><HStack spacing={6} frame={{minHeight:36}}><Text font="caption" foregroundStyle={muted}>{s.stationNo||String(i+1)}</Text><VStack alignment="leading" frame={wide}><Text fontWeight="semibold">{s.station}</Text>{s.day||s.dayOffset ? <Text font="caption2" foregroundStyle={muted}>{s.day||"+"+s.dayOffset}</Text>:null}</VStack><Text frame={{width:60}}>{s.arrive}</Text><Text frame={{width:60}}>{s.depart}</Text></HStack></VStack>)}
              {!route.stops.length?<Text foregroundStyle={muted}>暂无时刻表</Text>:null}
            </Card>:null}
          </VStack>
        </ScrollView>
      </Tab>
      <Tab title="车站" systemImage="building.2" value="station">
        <ScrollView scrollIndicator="hidden" frame={{maxHeight:"infinity"}}>
          <LazyVStack spacing={10} padding={16} frame={{maxWidth:660}}>
            <Card><StationField title="城市、车站、拼音或代码" value={stationQuery} change={v=>{if(salePending.current)return;setSaleRows([]);setSaleLabel("");setSaleError("");setStationQuery(v);void loadDirectory()}}/><Text font="caption" foregroundStyle={muted}>{directory.length ? "已加载 "+directory.length+" 个车站" : "查询 12306 车站目录"}</Text></Card>
            <Card><SectionTitle title="车站起售时间"/><DateControl date={saleDate} change={v=>{if(!salePending.current){setSaleDate(v);setSaleRows([]);setSaleLabel("");setSaleError("")}}}/><Action title="查询起售时间" disabled={!stationQuery.trim()} loading={saleBusy} action={()=>void loadSale()}/>
              {saleLabel&&saleRows.length?<Text font="caption" foregroundStyle={muted}>{saleLabel}</Text>:null}
              {saleError?<Text foregroundStyle="systemRed" font="caption">{saleError}</Text>:null}
              {saleRows.map(s=><HStack key={s.code} frame={{minHeight:32}}><Text>{s.name}</Text><Spacer/><Text fontWeight="semibold" foregroundStyle={s.time?accent:muted}>{s.time??"暂无"}</Text></HStack>)}
              {saleLabel&&!saleBusy&&!saleError&&!saleRows.length?<Text font="caption" foregroundStyle={muted}>暂无起售时间数据</Text>:null}
            </Card>
            {stationLoading?<Status icon="clock" title="正在加载车站" loading/>:null}
            {stationError?<Status icon="exclamationmark.triangle" title="加载失败" detail={stationError} retry={()=>void loadDirectory()}/>:null}
            {suggestions.slice(0,80).map(s=><Card key={s.code}><HStack><VStack alignment="leading" spacing={5} frame={wide}><Text font="headline">{s.name}</Text><Text font="caption" foregroundStyle={muted}>{[s.city,s.pinyin,s.code].filter(Boolean).join(" · ")}</Text></VStack><Button title="出发" action={()=>{setFrom(directory.filter(x=>x.name.replace(/\s+/g,"")===s.name.replace(/\s+/g,"")).length>1?s.code:s.name+"站");setHomeTab("tickets")}}/><Button title="到达" action={()=>{setTo(directory.filter(x=>x.name.replace(/\s+/g,"")===s.name.replace(/\s+/g,"")).length>1?s.code:s.name+"站");setHomeTab("tickets")}}/></HStack></Card>)}
            {stationQuery.trim()&&!stationLoading&&!stationError&&!suggestions.length?<Status icon="magnifyingglass" title="未找到匹配车站"/>:null}
            {suggestions.length>80?<Text font="caption" foregroundStyle={muted}>显示前80项，请缩小搜索范围。</Text>:null}
          </LazyVStack>
        </ScrollView>
      </Tab>
      </TabView> : null}
      {screen === "results" && result && q ? <VStack spacing={10} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
        <VStack alignment="leading" spacing={9} padding={{ horizontal: 16, bottom: 6 }}>
          <Text font="headline" lineLimit={2} frame={wide}>{q.from + " → " + q.to}</Text>
          <HStack spacing={8} padding={5} background={surface} clipShape={rounded}>
            <IconButton icon="chevron.left" label="前一天" disabled={busy || result.transferLoading || q.date <= todayChina()} action={() => changeResultDay(-1)} />
            <Text font="headline" frame={{ maxWidth: "infinity" }}>{dateLabel(q.date)}</Text>
            <IconButton icon="chevron.right" label="后一天" disabled={busy||result.transferLoading} action={() => changeResultDay(1)} />
          </HStack>
          <ChoiceBar values={["直达", "中转"]} value={mode === "direct" ? "直达" : "中转"} change={v => switchMode(v === "直达" ? "direct" : "transfer")} />
          <ChoiceBar values={filters} value={type} change={setType} />
          {mode === "transfer" ? <ChoiceBar values={["总历时", "出发最早", "到达最早"]} value={sort} change={v => setSort(v as Sort)} /> : null}
          <HStack>
            <Text font="subheadline" foregroundStyle={muted}>{resultLoading ? "正在获取数据" : resultError ? "查询失败" : mode === "direct" ? trains.length + " 趟车次" : connections.length + " 个方案"}</Text>
            <Spacer />
            <Button action={() => setAvailableOnly(!availableOnly)} buttonStyle="plain" accessibilityLabel="仅显示有余票">
              <HStack spacing={5} frame={{ minHeight: 44 }}>
                <Icon name={availableOnly ? "checkmark.circle.fill" : "circle"} color={availableOnly ? accent : muted} />
                <Text font="subheadline" foregroundStyle={availableOnly ? accent : muted}>仅有票</Text>
              </HStack>
            </Button>
          </HStack>
        </VStack>
        <ScrollView scrollIndicator="hidden" frame={{ maxHeight: "infinity" }}>
          <LazyVStack spacing={10} padding={{ horizontal: 16, bottom: 24 }} frame={{ maxWidth: 660 }}>
            {mode==="transfer"&&result.suggestedStations.length?<Card><Text font="subheadline" fontWeight="semibold">12306 推荐中转地</Text><Text font="caption" foregroundStyle={muted}>选择后按指定中转地重新查询</Text>{result.suggestedStations.slice(0,expandSuggestions?result.suggestedStations.length:6).map(s=><Button key={s.code} disabled={busy||result.transferLoading} buttonStyle="plain" action={()=>{setVia(s.code);void query({...q,via:s.code},true)}}><HStack frame={{minHeight:36}}><Text>{s.name}</Text><Spacer/><Icon name="chevron.right"/></HStack></Button>)}{result.suggestedStations.length>6?<Button title={expandSuggestions?"收起":"展开全部 "+result.suggestedStations.length+" 个中转站"} action={()=>setExpandSuggestions(!expandSuggestions)}/>:null}</Card>:null}
            {resultLoading ? <Status icon="clock" title="正在查询" detail="正在连接 12306，请稍候。" loading /> : null}
            {resultError ? <Status icon="exclamationmark.triangle" title="查询失败" detail={resultError} retry={busy||result.transferLoading ? undefined : () => { if(mode==="transfer")void loadTransfers(result);else void query(q) }} /> : null}
            {!resultLoading && !resultError && (mode === "direct" ? trains.length === 0 : connections.length === 0) ?
              <Status icon="tram" title="暂无符合条件的结果" detail={mode === "direct" ? "可切换至中转查看换乘方案，或调整筛选条件。" : result.partial || result.rejected ? "部分候选未获取或未通过核验，不能确认没有可用方案。" : "可调整筛选条件、日期或中转地。"} /> : null}
            {mode === "direct" ? trains.map(t => <TrainCard key={t.trainNo + ":" + t.code + ":" + t.from + ":" + t.to} train={t} busy={busy} open={() => { void openStops(t, q.date) }} />)
              : connections.map((c, i) => <TransferCard key={c.first.trainNo + ":" + c.second.trainNo + ":" + i} connection={c} number={i + 1} busy={busy} open={(t, legDate) => { void openStops(t, legDate) }} />)}
            {!resultLoading && mode === "transfer" ? <Text font="caption" foregroundStyle={muted} multilineTextAlignment="center">{(result.partial ? "仅获取部分候选；" : "") + (result.rejected ? result.rejected + " 条候选未通过车站或时刻核验；" : "") + "方案来自 12306，跨站换乘需自行核实交通时间，余票以实际购票为准。"}</Text> : null}
          </LazyVStack>
        </ScrollView>
      </VStack> : null}
      {screen === "stops" && detail ? <ScrollView scrollIndicator="hidden" frame={{ maxHeight: "infinity" }}>
        <VStack alignment="leading" spacing={12} padding={{ horizontal: 16, bottom: 24 }} frame={{ maxWidth: 660 }}>
          {detail.train.seats.length?<Card><SectionTitle title="席别与票价"/><SeatGrid train={detail.train}/>{detail.train.seats.some(s=>s.price===undefined)?<Action title="补查票价" loading={fareBusy} disabled={busy||!detail.train.fromNo||!detail.train.toNo||!detail.train.seatTypes} action={()=>void loadFare()}/>:null}{fareError?<Text font="caption" foregroundStyle={muted}>{fareError}</Text>:null}</Card>:null}
          {detail.loading ? <Status icon="clock" title="正在获取经停站" loading /> : detail.error ?
            <Status icon="exclamationmark.triangle" title="经停站查询失败" detail={detail.error} retry={busy ? undefined : () => { void openStops(detail.train, detail.date) }} /> :
            detail.stops.length ? <StopsCard detail={detail} /> : <Status icon="tram" title="暂无经停站数据" />}
        </VStack>
      </ScrollView> : null}
    </VStack>
  </NavigationStack>
}
async function main() {
  try { await Navigation.present({ element: <App />, modalPresentationStyle: "fullScreen" }) }
  finally { Script.exit() }
}
main().catch(e => console.error("12306: " + String(e)))
