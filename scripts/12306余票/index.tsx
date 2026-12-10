import {
  Navigation, NavigationStack, Script, ScrollView, LazyVStack, VStack, HStack,
  Text, TextField, Button, Image, Spacer, Divider, DatePicker, ProgressView,
  useState, useRef, type Color, type VirtualNode
} from "scripting"
import { searchTickets, trainStops, combineTransfers, type Train, type Stop, type Connection } from "./api"
import { todayChina, shiftDate, dateLabel, pickerDate, pickerDay, hasSeat, seatStatus, matches, arrivalDay } from "./model"

const accent: Color = "systemBlue"
const surface: Color = "secondarySystemGroupedBackground"
const background: Color = "systemGroupedBackground"
const muted: Color = "secondaryLabel"
const fill: Color = "tertiarySystemFill"
type Mode = "direct" | "transfer"
type Screen = "home" | "results" | "stops"
type Query = { mode: Mode; from: string; to: string; via: string; date: string }
type Result = { query: Query; loading: boolean; error: string; trains: Train[]; connections: Connection[] }
type Detail = { train: Train; date: string; loading: boolean; error: string; stops: Stop[] }
type Children = VirtualNode | (VirtualNode | null | undefined | (VirtualNode | null | undefined)[])[]
const filters = ["全部", "高铁", "动车", "城际", "普速"]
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
    <SeatGrid train={train} />
  </VStack>
}
function TrainCard({ train, open, busy }: { train: Train; open: () => void; busy: boolean }) {
  return <Card><TrainBody train={train} open={open} busy={busy} /></Card>
}
function TransferCard({ connection, number, open, busy }: { connection: Connection; number: number; open: (t: Train) => void; busy: boolean }) {
  return <Card>
    <HStack>
      <Text font="headline" fontWeight="semibold">{"方案 " + number}</Text>
      <Spacer /><Text font="caption" foregroundStyle={accent}>{"换乘 " + connection.waitMinutes + " 分钟"}</Text>
    </HStack>
    <TrainBody train={connection.first} open={() => open(connection.first)} busy={busy} />
    <HStack spacing={8} padding={10} frame={wide} background={fill} clipShape={{ type: "rect", cornerRadius: 10 }}>
      <Icon name="arrow.triangle.swap" color={accent} />
      <Text font="subheadline" foregroundStyle={muted}>{connection.first.to + " · 同站换乘"}</Text>
    </HStack>
    <TrainBody train={connection.second} open={() => open(connection.second)} busy={busy} />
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
        <Text font="subheadline" fontWeight={s.station === detail.train.from || s.station === detail.train.to ? "bold" : "regular"} frame={wide}>{s.station}</Text>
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
  const [mode, setMode] = useState<Mode>("direct")
  const [from, setFrom] = useState("广州南")
  const [to, setTo] = useState("深圳北")
  const [via, setVia] = useState("广州东")
  const [date, setDate] = useState(todayChina())
  const [type, setType] = useState("全部")
  const [availableOnly, setAvailableOnly] = useState(false)
  const [formError, setFormError] = useState("")
  const [result, setResult] = useState<Result | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  function changeField(setter: (v: string) => void, value: string) { setter(value); setFormError("") }
  async function query(q: Query) {
    if (pending.current) return
    const snapshot = { ...q, from: q.from.trim(), to: q.to.trim(), via: q.via.trim() }
    const error = !snapshot.from || !snapshot.to ? "请输入出发站和到达站"
      : snapshot.from === snapshot.to ? "出发站与到达站不能相同"
      : snapshot.date < todayChina() ? "请选择今天或之后的日期"
      : snapshot.mode === "transfer" && (!snapshot.via || [snapshot.from, snapshot.to].includes(snapshot.via)) ? "请输入不同的中转站" : ""
    if (error) {
      setFormError(error); setScreen("home"); return
    }
    pending.current = true; setBusy(true); setFormError("")
    const initial: Result = { query: snapshot, loading: true, error: "", trains: [], connections: [] }
    setResult(initial); setScreen("results")
    try {
      if (snapshot.mode === "direct") {
        const trains = await searchTickets(snapshot.date, snapshot.from, snapshot.to)
        setResult({ ...initial, loading: false, trains })
      } else {
        const first = await searchTickets(snapshot.date, snapshot.from, snapshot.via)
        const second = await searchTickets(snapshot.date, snapshot.via, snapshot.to)
        setResult({ ...initial, loading: false, connections: combineTransfers(first, second) })
      }
    } catch (e) { setResult({ ...initial, loading: false, error: message(e) }) }
    finally { pending.current = false; setBusy(false) }
  }
  async function openStops(train: Train, travelDate: string) {
    if (pending.current) return
    pending.current = true; setBusy(true)
    const initial: Detail = { train, date: travelDate, loading: true, error: "", stops: [] }
    setDetail(initial); setScreen("stops")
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
  const q = result?.query
  const trains = result?.trains.filter(t => matches(t, type) && (!availableOnly || hasSeat(t))) ?? []
  const connections = result?.connections.filter(c => !availableOnly || (hasSeat(c.first) && hasSeat(c.second))) ?? []
  const back = screen === "stops" ? () => setScreen("results") : screen === "results" ? () => setScreen("home") : undefined
  return <NavigationStack>
    <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background={background}
      toolbarVisibility={{ visibility: "hidden", bars: ["navigationBar"] }}>
      <Header title={screen === "home" ? "12306余票" : screen === "stops" ? "经停站" : q?.mode === "transfer" ? "中转换乘" : "列车余票"}
        back={back} close={dismiss} busy={busy}
        refresh={screen === "results" && q ? () => { void query(q) } : screen === "stops" && detail ? () => { void openStops(detail.train, detail.date) } : undefined} />
      {screen === "home" ? <ScrollView scrollIndicator="hidden" frame={{ maxHeight: "infinity" }}>
        <VStack spacing={16} alignment="leading" padding={{ horizontal: 16, top: 8, bottom: 24 }} frame={{ maxWidth: 660 }}>
          <ChoiceBar values={["直达余票", "中转换乘"]} value={mode === "direct" ? "直达余票" : "中转换乘"}
            change={v => { setMode(v === "直达余票" ? "direct" : "transfer"); setFormError("") }} />
          <Card>
            <HStack spacing={10} alignment="center">
              <StationField title="出发站" value={from} change={v => changeField(setFrom, v)} />
              <IconButton icon="arrow.left.arrow.right" label="交换出发站和到达站" action={() => { setFrom(to); setTo(from); setFormError("") }} />
              <StationField title="到达站" value={to} change={v => changeField(setTo, v)} />
            </HStack>
            {mode === "transfer" ? <VStack alignment="leading" spacing={10}><Divider /><StationField title="中转站（同站换乘）" value={via} change={v => changeField(setVia, v)} /></VStack> : null}
            <Divider />
            <DateControl date={date} change={v => changeField(setDate, v)} />
          </Card>
          {mode === "direct" ? <VStack alignment="leading" spacing={8} frame={wide}>
            <SectionTitle title="车次类型" /><ChoiceBar values={filters} value={type} change={setType} />
          </VStack> : null}
          {formError ? <Text foregroundStyle="systemRed" font="subheadline" frame={wide}>{formError}</Text> : null}
          <Action title={busy ? "查询中…" : mode === "direct" ? "查询余票" : "查询换乘"} disabled={busy} action={() => { void query({ mode, from, to, via, date }) }} />
          <Card>
            <HStack spacing={10}><Icon name="info.circle" color={accent} /><Text font="subheadline" fontWeight="semibold">查询说明</Text></HStack>
            <Text font="subheadline" foregroundStyle={muted} frame={wide}>{mode === "direct" ? "输入准确车站名，查询 12306 实时余票。点击结果中的经停站查看列车时刻。" : "按指定中转站组合当日车次，仅提供同站换乘估算，不保证实际可购票或换乘成功。"}</Text>
          </Card>
        </VStack>
      </ScrollView> : null}
      {screen === "results" && result && q ? <VStack spacing={10} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
        <VStack alignment="leading" spacing={9} padding={{ horizontal: 16, bottom: 6 }}>
          <Text font="headline" lineLimit={2} frame={wide}>{q.from + (q.mode === "transfer" ? " → " + q.via : "") + " → " + q.to}</Text>
          <HStack spacing={8} padding={5} background={surface} clipShape={rounded}>
            <IconButton icon="chevron.left" label="前一天" disabled={busy || q.date <= todayChina()} action={() => changeResultDay(-1)} />
            <Text font="headline" frame={{ maxWidth: "infinity" }}>{dateLabel(q.date)}</Text>
            <IconButton icon="chevron.right" label="后一天" disabled={busy} action={() => changeResultDay(1)} />
          </HStack>
          {q.mode === "direct" ? <ChoiceBar values={filters} value={type} change={setType} /> : null}
          <HStack>
            <Text font="subheadline" foregroundStyle={muted}>{result.loading ? "正在获取数据" : result.error ? "查询失败" : q.mode === "direct" ? trains.length + " 趟车次" : connections.length + " 个方案"}</Text>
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
            {result.loading ? <Status icon="clock" title="正在查询" detail="正在连接 12306，请稍候。" loading /> : null}
            {result.error ? <Status icon="exclamationmark.triangle" title="查询失败" detail={result.error} retry={busy ? undefined : () => { void query(q) }} /> : null}
            {!result.loading && !result.error && (q.mode === "direct" ? trains.length === 0 : connections.length === 0) ?
              <Status icon="tram" title="暂无符合条件的结果" detail={availableOnly || (q.mode === "direct" && type !== "全部") ? "可调整筛选条件或切换日期。" : "可切换日期或修改车站后重新查询。"} /> : null}
            {q.mode === "direct" ? trains.map(t => <TrainCard key={t.trainNo + ":" + t.code + ":" + t.from + ":" + t.to} train={t} busy={busy} open={() => { void openStops(t, q.date) }} />)
              : connections.map((c, i) => <TransferCard key={c.first.trainNo + ":" + c.second.trainNo + ":" + i} connection={c} number={i + 1} busy={busy} open={t => { void openStops(t, q.date) }} />)}
            {!result.loading && !result.error && q.mode === "transfer" ? <Text font="caption" foregroundStyle={muted} multilineTextAlignment="center">仅展示当日同站换乘，等待 30–360 分钟；余票以 12306 实际查询为准。</Text> : null}
          </LazyVStack>
        </ScrollView>
      </VStack> : null}
      {screen === "stops" && detail ? <ScrollView scrollIndicator="hidden" frame={{ maxHeight: "infinity" }}>
        <VStack alignment="leading" spacing={12} padding={{ horizontal: 16, bottom: 24 }} frame={{ maxWidth: 660 }}>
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
