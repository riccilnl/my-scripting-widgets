import {
  Navigation, NavigationStack, TabView, Tab, Script, ScrollView, LazyVStack, VStack, HStack,
  Text, TextField, Button, Image, Spacer, Divider, DatePicker, ProgressView,
  useState, useRef, useObservable, useEffect, type Color, type VirtualNode
} from "scripting"
import { searchTickets, searchTransfers, trainStops, getStations, searchTrainCode, queryFullRoute, queryStationSale, queryGate, queryDelay, queryFallbackFare, type Train, type Stop } from "./api"
import { todayChina, shiftDate, dateLabel, pickerDate, pickerDay, hasSeat, seatStatus, matches, arrivalDay } from "./model"
import { sortJourneys, durationLabel, type Journey, type Sort, type Station } from "./interline"
import { stationMatches, minimumFare, type TrainMatch } from "./details"
import type { SaleRow } from "./services"

const accent: Color = "systemBlue"
const surface: Color = "secondarySystemGroupedBackground"
const background: Color = "systemGroupedBackground"
const muted: Color = "secondaryLabel"
const fill: Color = "tertiarySystemFill"
type Mode = "direct" | "transfer"
type Screen = "home" | "results" | "stops"
type HomeTab = "tickets" | "train" | "station"
type Query = { from: string; to: string; via: string; date: string }
type Result = { query: Query; loading: boolean; directError: string; transferError: string; trains: Train[]; connections: Journey[]; partial: boolean; rejected: number; suggestedStations:string[] }
type Detail = { train: Train; date: string; loading: boolean; error: string; stops: Stop[] }
type Children = VirtualNode | (VirtualNode | null | undefined | (VirtualNode | null | undefined)[])[]
const filters = ["全部", "高铁动车", "高铁", "动车", "普速"]
const message = (e: unknown) => e instanceof Error ? e.message : String(e)
const wide = { maxWidth: "infinity" as const, alignment: "leading" as const }
const rounded = { type: "rect" as const, cornerRadius: 16 }

function Icon({ name, color = muted, size = 17 }: { name: string; color?: Color; size?: number }) {
  return <Image systemName={name} resizable scaleToFit frame={{ width: size, height: size }} foregroundStyle={color} />
}
function Card({ children }: { children: Children }) {
  return <VStack alignment="leading" spacing={12} padding={16} frame={wide}
    background={surface} clipShape={rounded}>{children}</VStack>
}
function IconButton({ icon, label, action, disabled = false }: { icon: string; label: string; action: () => void; disabled?: boolean }) {
  return <Button action={action} disabled={disabled} buttonStyle="plain" accessibilityLabel={label}>
    <VStack frame={{ width: 44, height: 44 }} background={fill} clipShape={{ type: "circle" }}>
      <Icon name={icon} color={disabled ? muted : accent} />
    </VStack>
  </Button>
}
function Action({ title, action, disabled = false, loading = false }: { title: string; action: () => void; disabled?: boolean; loading?: boolean }) {
  return <Button action={action} disabled={disabled || loading} buttonStyle="plain">
    <HStack spacing={9} frame={{ maxWidth: "infinity", minHeight: 50 }}
      background={disabled || loading ? fill : accent} clipShape={{ type: "rect", cornerRadius: 14 }}>
      {loading ? <ProgressView progressViewStyle="circular" /> : null}
      <Text font="headline" fontWeight="semibold" foregroundStyle={disabled || loading ? muted : "white"}>{title}</Text>
    </HStack>
  </Button>
}
function Header({ title, back, close, refresh, busy }: { title: string; back?: () => void; close: () => void; refresh?: () => void; busy: boolean }) {
  return <HStack spacing={8} padding={{ horizontal: 16, vertical: 6 }} frame={{ maxWidth: "infinity", minHeight: 56 }}>
    {back ? <IconButton icon="chevron.left" label="返回" action={back} /> : null}
    <Text font={back ? "title2" : "largeTitle"} fontWeight="bold" lineLimit={1} frame={wide}>{title}</Text>
    {refresh ? <IconButton icon="arrow.clockwise" label="刷新查询" action={refresh} disabled={busy} /> : null}
    {!back ? <IconButton icon="xmark" label="关闭" action={close} /> : null}
  </HStack>
}
function SectionTitle({ title }: { title: string }) {
  return <Text font="headline" fontWeight="semibold" frame={wide}>{title}</Text>
}
function ChoiceBar({ values, value, change }: { values: string[]; value: string; change: (v: string) => void }) {
  return <HStack spacing={4} padding={4} frame={{ maxWidth: "infinity" }} background={fill}
    clipShape={{ type: "rect", cornerRadius: 13 }}>
    {values.map(v => <Button key={v} action={() => change(v)} buttonStyle="plain">
      <VStack frame={{ maxWidth: "infinity", minHeight: 40 }} background={v === value ? surface : "clear"}
        clipShape={{ type: "rect", cornerRadius: 10 }}>
        <Text font="subheadline" fontWeight={v === value ? "semibold" : "regular"}
          foregroundStyle={v === value ? accent : muted} lineLimit={1}>{v}</Text>
      </VStack>
    </Button>)}
  </HStack>
}
function StationField({ title, value, change }: { title: string; value: string; change: (v: string) => void }) {
  return <VStack alignment="leading" spacing={6} frame={wide}>
    <Text font="caption" foregroundStyle={muted}>{title}</Text>
    <TextField title="输入站名" value={value} onChanged={change} font="title2"
      frame={{ maxWidth: "infinity", minHeight: 44, alignment: "leading" }} />
  </VStack>
}
function DateControl({ date, change }: { date: string; change: (d: string) => void }) {
  return <HStack spacing={10} frame={{ maxWidth: "infinity", minHeight: 44 }}>
    <Icon name="calendar" color={accent} />
    <VStack spacing={3} alignment="leading">
      <Text font="caption" foregroundStyle={muted}>出发日期（中国时间）</Text>
      <Text font="subheadline" fontWeight="semibold">{dateLabel(date)}</Text>
    </VStack>
    <Spacer />
    <DatePicker title="出发日期" value={pickerDate(date)} onChanged={v => change(pickerDay(v))}
      startDate={pickerDate(todayChina(), 0)} displayedComponents={["date"]} datePickerStyle="compact" labelsHidden />
  </HStack>
}
function Status({ icon, title, detail, retry, loading = false }: { icon: string; title: string; detail?: string; retry?: () => void; loading?: boolean }) {
  return <Card>
    <VStack spacing={10} padding={{ vertical: 20 }} frame={{ maxWidth: "infinity" }}>
      {loading ? <ProgressView progressViewStyle="circular" /> : <Icon name={icon} size={29} color={muted} />}
      <Text font="headline" fontWeight="semibold">{title}</Text>
      {detail ? <Text font="subheadline" foregroundStyle={muted} multilineTextAlignment="center">{detail}</Text> : null}
      {retry ? <Button title="重新查询" action={retry} tint={accent} buttonStyle="bordered" /> : null}
    </VStack>
  </Card>
}
function SeatGrid({ train }: { train: Train }) {
  const seats = train.seats.filter(s => s.count !== "--" && s.count.trim() !== "")
  const rows = Array.from({ length: Math.ceil(seats.length / 3) }, (_, i) => seats.slice(i * 3, i * 3 + 3))
  return <VStack alignment="leading" spacing={6} frame={wide}>
    {rows.length ? rows.map((row, i) => <HStack key={i} spacing={6} frame={{ maxWidth: "infinity" }}>
      {row.map(s => {
        const status = seatStatus(s.count)
        return <VStack key={s.name} spacing={4} padding={{ vertical: 8, horizontal: 3 }}
          frame={{ maxWidth: "infinity" }} background={fill} clipShape={{ type: "rect", cornerRadius: 9 }}>
          <Text font="caption" foregroundStyle={muted} lineLimit={1}>{s.name}</Text>
          <Text font="subheadline" fontWeight="semibold" lineLimit={1}
            foregroundStyle={status === "available" ? "systemGreen" : status === "waitlist" ? "systemOrange" : muted}>{s.count}</Text>
          {s.price !== undefined ? <Text font="caption" foregroundStyle={muted}>{"¥" + s.price.toFixed(1)}</Text> : null}
          {s.discount !== undefined ? <Text font="caption2" foregroundStyle="systemOrange">{s.discount + "折"}</Text> : null}
        </VStack>
      })}
      {Array.from({ length: 3 - row.length }, (_, n) => <Spacer key={n} frame={{ maxWidth: "infinity" }} />)}
    </HStack>) : <Text font="caption" foregroundStyle={muted}>暂无席位数据</Text>}
  </VStack>
}
function TimeStation({ time, station, trailing = false, nextDay = 0 }: { time: string; station: string; trailing?: boolean; nextDay?: number }) {
  return <VStack alignment={trailing ? "trailing" : "leading"} spacing={3}
    frame={{ maxWidth: "infinity", alignment: trailing ? "trailing" : "leading" }}>
    <HStack spacing={3}>
      <Text font="title2" fontWeight="bold" lineLimit={1}>{time}</Text>
      {nextDay > 0 ? <Text font="caption2" foregroundStyle="systemOrange">{"+" + nextDay}</Text> : null}
    </HStack>
    <Text font="subheadline" lineLimit={2}>{station}</Text>
  </VStack>
}
function TrainBody({ train, open, busy }: { train: Train; open: () => void; busy: boolean }) {
  return <VStack alignment="leading" spacing={10} frame={wide}>
    <HStack spacing={8}>
      <Text font="subheadline" fontWeight="semibold" foregroundStyle={accent}>{train.code}</Text>
      <Spacer />
      <Button action={open} disabled={busy} buttonStyle="plain" accessibilityLabel={train.code + " 经停站"}>
        <HStack spacing={5} frame={{ minHeight: 44 }}>
          <Text font="subheadline" foregroundStyle={accent}>经停站</Text><Icon name="chevron.right" color={accent} size={12} />
        </HStack>
      </Button>
    </HStack>
    <HStack alignment="top" spacing={6}>
      <TimeStation time={train.depart} station={train.from} />
      <VStack spacing={5} frame={{ minWidth: 62 }}>
        <Text font="caption" foregroundStyle={muted}>{train.duration}</Text>
        <Icon name="arrow.right" size={18} />
      </VStack>
      <TimeStation time={train.arrive} station={train.to} trailing nextDay={arrivalDay(train) ?? 0} />
    </HStack>
    {train.features?.length ? <Text font="caption" foregroundStyle={muted}>{train.features.join(" · ")}</Text> : null}
    {train.canBuy === false || train.saleStatus || train.saleTime || train.waitlist ? <Text font="caption" foregroundStyle="systemOrange">{[train.canBuy === false ? "暂不可购" : "", train.saleStatus, train.saleTime ? train.saleTime + " 起售" : "", train.waitlist ? "支持候补" : ""].filter(Boolean).join(" · ")}</Text> : null}
    <SeatGrid train={train} />
  </VStack>
}
function TrainCard({ train, open, busy }: { train: Train; open: () => void; busy: boolean }) {
  return <Card><TrainBody train={train} open={open} busy={busy} /></Card>
}
function TransferCard({ connection, number, open, busy }: { connection: Journey; number: number; open: (t: Train, date: string) => void; busy: boolean }) {
  return <Card>
    <HStack>
      <Text font="headline" fontWeight="semibold">{"方案 " + number}</Text>
      <Spacer /><VStack alignment="trailing" spacing={2}><Text font="caption" foregroundStyle={accent}>{durationLabel(connection.totalMinutes)}</Text>{minimumFare(connection.first) !== undefined && minimumFare(connection.second) !== undefined ? <Text font="caption" foregroundStyle={muted}>{"¥" + (minimumFare(connection.first)! + minimumFare(connection.second)!).toFixed(1) + " 起（两段）"}</Text> : null}</VStack>
    </HStack>
    <Text font="caption" foregroundStyle={muted}>{connection.firstDate + " · 第一程"}</Text>
    <TrainBody train={connection.first} open={() => open(connection.first, connection.firstDate)} busy={busy} />
    <HStack spacing={8} padding={10} frame={wide} background={fill} clipShape={{ type: "rect", cornerRadius: 10 }}>
      <Icon name="arrow.triangle.swap" color={accent} />
      <Text font="subheadline" foregroundStyle={muted}>{(connection.transferKind === "sameTrain" ? "同车换乘" : connection.transferKind === "sameStation" ? connection.first.to + " · 同站换乘" : connection.first.to + " → " + connection.second.from + " · 跨站换乘") + " · " + durationLabel(connection.waitMinutes)}</Text>
    </HStack>
    <Text font="caption" foregroundStyle={muted}>{connection.secondDate + " · 第二程" + (connection.arrivalDate !== connection.secondDate ? " · " + connection.arrivalDate + " 到达" : "")}</Text>
    <TrainBody train={connection.second} open={() => open(connection.second, connection.secondDate)} busy={busy} />
  </Card>
}
function StopsCard({ detail }: { detail: Detail }) {
  return <Card>
    <HStack>
      <Text font="title2" fontWeight="bold" foregroundStyle={accent}>{detail.train.code}</Text>
      <Spacer /><Text font="subheadline" foregroundStyle={muted}>{dateLabel(detail.date)}</Text>
    </HStack>
    <Text font="headline" frame={wide}>{detail.train.from + " → " + detail.train.to}</Text>
    <Divider />
    <HStack>
      <Text font="caption" foregroundStyle={muted} frame={wide}>车站</Text>
      <Text font="caption" foregroundStyle={muted} frame={{ width: 55 }}>到达</Text>
      <Text font="caption" foregroundStyle={muted} frame={{ width: 55 }}>出发</Text>
      <Text font="caption" foregroundStyle={muted} frame={{ width: 40 }}>停留</Text>
    </HStack>
    {detail.stops.map((s, i) => <VStack key={i} spacing={9}>
      <Divider />
      <HStack spacing={5} frame={{ minHeight: 38 }}>
        <Icon name={i === 0 || i === detail.stops.length - 1 ? "circle.fill" : "circle"} color={accent} size={10} />
        <Text font="subheadline" fontWeight={s.station === detail.train.from || s.station === detail.train.to ? "bold" : "regular"} frame={wide}>{s.station + (s.dayOffset && s.dayOffset > 0 ? " +" + s.dayOffset : "")}</Text>
        <Text font="subheadline" frame={{ width: 55 }}>{s.arrive}</Text>
        <Text font="subheadline" frame={{ width: 55 }}>{s.depart}</Text>
        <Text font="caption" foregroundStyle={muted} frame={{ width: 40 }}>{s.stay}</Text>
      </HStack>
    </VStack>)}
  </Card>
}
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
    if(!detail||farePending.current)return
    const snapshot=detail
    farePending.current=true;setFareBusy(true);setFareError("")
    try {
      const seats=await queryFallbackFare(snapshot.train,snapshot.date)
      if(!seats.some((s,i)=>s.price!==undefined&&snapshot.train.seats[i]?.price===undefined))setFareError("暂无新增票价")
      setDetail(old=>old&&old.train.trainNo===snapshot.train.trainNo&&old.train.fromCode===snapshot.train.fromCode&&old.train.toCode===snapshot.train.toCode&&old.date===snapshot.date?{...old,train:{...old.train,seats}}:old)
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
  async function query(q: Query) {
    if (pending.current) return
    const snapshot = { ...q, from: q.from.trim(), to: q.to.trim(), via: q.via.trim() }
    const error = !snapshot.from || !snapshot.to ? "请输入出发站和到达站"
      : snapshot.from === snapshot.to ? "出发站与到达站不能相同"
      : snapshot.date < todayChina() ? "请选择今天或之后的日期"
      : snapshot.via && [snapshot.from, snapshot.to].includes(snapshot.via) ? "请输入不同的中转站" : ""
    if (error) {
      setFormError(error); setScreen("home"); return
    }
    pending.current = true; setBusy(true); setFormError("")
    const initial: Result = { query: snapshot, loading: true, directError: "", transferError: "", trains: [], connections: [], partial: false, rejected: 0, suggestedStations: [] }
    setResult(initial); setMode("direct"); setScreen("results")
    let next = initial
    try {
      try { next = { ...next, trains: await searchTickets(snapshot.date, snapshot.from, snapshot.to) } }
      catch (e) { next = { ...next, directError: message(e) } }
      const eligible = next.trains.some(t => matches(t, type) && (!availableOnly || hasSeat(t)))
      if (!eligible && !next.directError) setMode("transfer")
      setResult(next)
      try {
        const transfers = await searchTransfers(snapshot.date, snapshot.from, snapshot.to, snapshot.via)
        next = { ...next, connections: transfers.journeys, partial: transfers.partial, rejected: transfers.rejected, suggestedStations:transfers.suggestedStations }
      } catch (e) { next = { ...next, transferError: message(e) } }
      setResult({ ...next, loading: false })
    } finally { pending.current = false; setBusy(false) }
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
    if (!result || pending.current) return
    const next = shiftDate(result.query.date, offset)
    if (next < todayChina()) return
    setDate(next); void query({ ...result.query, date: next })
  }
  const suggestions = stationMatches(directory, stationQuery)
  const q = result?.query
  const trains = result?.trains.filter(t => matches(t, type) && (!availableOnly || hasSeat(t))) ?? []
  const connections = sortJourneys(result?.connections.filter(c => matches(c.first, type) && matches(c.second, type) && (!availableOnly || (hasSeat(c.first) && hasSeat(c.second)))) ?? [], sort)
  const resultError = mode === "direct" ? result?.directError : result?.transferError
  const back = screen === "stops" ? () => setScreen("results") : screen === "results" ? () => setScreen("home") : undefined
  return <NavigationStack>
    <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background={background}
      toolbarVisibility={{ visibility: "hidden", bars: ["navigationBar"] }}>
      <Header title={screen === "home" ? homeTab === "train" ? "车次查询" : homeTab === "station" ? "车站查询" : "12306余票" : screen === "stops" ? "经停站" : "出行方案"}
        back={back} close={dismiss} busy={busy}
        refresh={screen === "results" && q ? () => { void query(q) } : screen === "stops" && detail ? () => { void openStops(detail.train, detail.date) } : undefined} />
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
            {suggestions.slice(0,8).map(s=><Button key={s.code} action={()=>selectStation(s.name+"站")} buttonStyle="plain"><HStack frame={{minHeight:40}}><Text>{s.name}</Text><Spacer/><Text font="caption" foregroundStyle={muted}>{s.city}</Text></HStack></Button>)}
          </Card> : null}
          <VStack alignment="leading" spacing={8} frame={wide}>
            <SectionTitle title="车次类型" /><ChoiceBar values={filters} value={type} change={setType} />
          </VStack>
          {formError ? <Text foregroundStyle="systemRed" font="subheadline" frame={wide}>{formError}</Text> : null}
          <Action title={busy ? "查询中…" : "查询出行方案"} disabled={busy} action={() => { void query({ from, to, via, date }) }} />
          <Card>
            <HStack spacing={10}><Icon name="info.circle" color={accent} /><Text font="subheadline" fontWeight="semibold">查询说明</Text></HStack>
            <Text font="subheadline" foregroundStyle={muted} frame={wide}>输入城市或具体车站，同时查询直达和自动中转。留空中转地即可自动推荐；跨站换乘请预留交通时间。</Text>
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
            <Card><SectionTitle title="车站起售时间"/><DateControl date={saleDate} change={v=>{if(!salePending.current){setSaleDate(v);setSaleRows([]);setSaleError("")}}}/><Action title="查询起售时间" disabled={!stationQuery.trim()} loading={saleBusy} action={()=>void loadSale()}/>
              {saleLabel&&saleRows.length?<Text font="caption" foregroundStyle={muted}>{saleLabel}</Text>:null}
              {saleError?<Text foregroundStyle="systemRed" font="caption">{saleError}</Text>:null}
              {saleRows.map(s=><HStack key={s.code} frame={{minHeight:32}}><Text>{s.name}</Text><Spacer/><Text fontWeight="semibold" foregroundStyle={s.time?accent:muted}>{s.time??"暂无"}</Text></HStack>)}
              {saleLabel&&!saleBusy&&!saleError&&!saleRows.length?<Text font="caption" foregroundStyle={muted}>暂无起售时间数据</Text>:null}
            </Card>
            {stationLoading?<Status icon="clock" title="正在加载车站" loading/>:null}
            {stationError?<Status icon="exclamationmark.triangle" title="加载失败" detail={stationError} retry={()=>void loadDirectory()}/>:null}
            {suggestions.slice(0,80).map(s=><Card key={s.code}><HStack><VStack alignment="leading" spacing={5} frame={wide}><Text font="headline">{s.name}</Text><Text font="caption" foregroundStyle={muted}>{[s.city,s.pinyin,s.code].filter(Boolean).join(" · ")}</Text></VStack><Button title="出发" action={()=>{setFrom(s.name+"站");setHomeTab("tickets")}}/><Button title="到达" action={()=>{setTo(s.name+"站");setHomeTab("tickets")}}/></HStack></Card>)}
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
            <IconButton icon="chevron.left" label="前一天" disabled={busy || q.date <= todayChina()} action={() => changeResultDay(-1)} />
            <Text font="headline" frame={{ maxWidth: "infinity" }}>{dateLabel(q.date)}</Text>
            <IconButton icon="chevron.right" label="后一天" disabled={busy} action={() => changeResultDay(1)} />
          </HStack>
          <ChoiceBar values={["直达", "中转"]} value={mode === "direct" ? "直达" : "中转"} change={v => setMode(v === "直达" ? "direct" : "transfer")} />
          <ChoiceBar values={filters} value={type} change={setType} />
          {mode === "transfer" ? <ChoiceBar values={["总历时", "出发最早", "到达最早"]} value={sort} change={v => setSort(v as Sort)} /> : null}
          <HStack>
            <Text font="subheadline" foregroundStyle={muted}>{result.loading ? "正在获取数据" : resultError ? "查询失败" : mode === "direct" ? trains.length + " 趟车次" : connections.length + " 个方案"}</Text>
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
            {mode==="transfer"&&result.suggestedStations.length?<Card><Text font="subheadline" fontWeight="semibold">12306 推荐中转地</Text><Text font="caption" foregroundStyle={muted}>选择后按指定中转地重新查询</Text>{result.suggestedStations.slice(0,12).map(s=><Button key={s} disabled={busy} buttonStyle="plain" action={()=>{setVia(s);void query({...q,via:s})}}><HStack frame={{minHeight:36}}><Text>{s}</Text><Spacer/><Icon name="chevron.right"/></HStack></Button>)}</Card>:null}
            {result.loading ? <Status icon="clock" title="正在查询" detail="正在连接 12306，请稍候。" loading /> : null}
            {resultError ? <Status icon="exclamationmark.triangle" title="查询失败" detail={resultError} retry={busy ? undefined : () => { void query(q) }} /> : null}
            {!result.loading && !resultError && (mode === "direct" ? trains.length === 0 : connections.length === 0) ?
              <Status icon="tram" title="暂无符合条件的结果" detail={mode === "direct" ? "可切换至中转查看换乘方案，或调整筛选条件。" : result.partial || result.rejected ? "部分候选未获取或未通过核验，不能确认没有可用方案。" : "可调整筛选条件、日期或中转地。"} /> : null}
            {mode === "direct" ? trains.map(t => <TrainCard key={t.trainNo + ":" + t.code + ":" + t.from + ":" + t.to} train={t} busy={busy} open={() => { void openStops(t, q.date) }} />)
              : connections.map((c, i) => <TransferCard key={c.first.trainNo + ":" + c.second.trainNo + ":" + i} connection={c} number={i + 1} busy={busy} open={(t, legDate) => { void openStops(t, legDate) }} />)}
            {!result.loading && mode === "transfer" ? <Text font="caption" foregroundStyle={muted} multilineTextAlignment="center">{(result.partial ? "仅获取部分候选；" : "") + (result.rejected ? result.rejected + " 条候选未通过车站或时刻核验；" : "") + "方案来自 12306，跨站换乘需自行核实交通时间，余票以实际购票为准。"}</Text> : null}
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
