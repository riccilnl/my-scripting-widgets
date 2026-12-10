import { VStack,HStack,Text,TextField,Button,Image,Spacer,Divider,DatePicker,ProgressView,type Color,type VirtualNode } from "scripting"
import type { Train, Stop } from "./api"
import { todayChina,dateLabel,pickerDate,pickerDay,seatStatus,arrivalDay } from "./model"
import { durationLabel,type Journey } from "./interline"
import { minimumFare } from "./details"
const accent:Color="systemBlue",surface:Color="secondarySystemGroupedBackground",muted:Color="secondaryLabel",fill:Color="tertiarySystemFill"
const wide={maxWidth:"infinity" as const,alignment:"leading" as const}
const rounded={type:"rect" as const,cornerRadius:16}
type Children=VirtualNode | (VirtualNode|null|undefined|(VirtualNode|null|undefined)[])[]
type Detail={train:Train;date:string;loading:boolean;error:string;stops:Stop[]}
export function Icon({ name, color = muted, size = 17 }: { name: string; color?: Color; size?: number }) {
  return <Image systemName={name} resizable scaleToFit frame={{ width: size, height: size }} foregroundStyle={color} />
}
export function Card({ children }: { children: Children }) {
  return <VStack alignment="leading" spacing={12} padding={16} frame={wide}
    background={surface} clipShape={rounded}>{children}</VStack>
}
export function IconButton({ icon, label, action, disabled = false }: { icon: string; label: string; action: () => void; disabled?: boolean }) {
  return <Button action={action} disabled={disabled} buttonStyle="plain" accessibilityLabel={label}>
    <VStack frame={{ width: 44, height: 44 }} background={fill} clipShape={{ type: "circle" }}>
      <Icon name={icon} color={disabled ? muted : accent} />
    </VStack>
  </Button>
}
export function Action({ title, action, disabled = false, loading = false }: { title: string; action: () => void; disabled?: boolean; loading?: boolean }) {
  return <Button action={action} disabled={disabled || loading} buttonStyle="plain">
    <HStack spacing={9} frame={{ maxWidth: "infinity", minHeight: 50 }}
      background={disabled || loading ? fill : accent} clipShape={{ type: "rect", cornerRadius: 14 }}>
      {loading ? <ProgressView progressViewStyle="circular" /> : null}
      <Text font="headline" fontWeight="semibold" foregroundStyle={disabled || loading ? muted : "white"}>{title}</Text>
    </HStack>
  </Button>
}
export function Header({ title, back, close, refresh, busy }: { title: string; back?: () => void; close: () => void; refresh?: () => void; busy: boolean }) {
  return <HStack spacing={8} padding={{ horizontal: 16, vertical: 6 }} frame={{ maxWidth: "infinity", minHeight: 56 }}>
    {back ? <IconButton icon="chevron.left" label="返回" action={back} /> : null}
    <Text font={back ? "title2" : "largeTitle"} fontWeight="bold" lineLimit={1} frame={wide}>{title}</Text>
    {refresh ? <IconButton icon="arrow.clockwise" label="刷新查询" action={refresh} disabled={busy} /> : null}
    {!back ? <IconButton icon="xmark" label="关闭" action={close} /> : null}
  </HStack>
}
export function SectionTitle({ title }: { title: string }) {
  return <Text font="headline" fontWeight="semibold" frame={wide}>{title}</Text>
}
export function ChoiceBar({ values, value, change }: { values: string[]; value: string; change: (v: string) => void }) {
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
export function StationField({ title, value, change }: { title: string; value: string; change: (v: string) => void }) {
  return <VStack alignment="leading" spacing={6} frame={wide}>
    <Text font="caption" foregroundStyle={muted}>{title}</Text>
    <TextField title="输入站名" value={value} onChanged={change} font="title2"
      frame={{ maxWidth: "infinity", minHeight: 44, alignment: "leading" }} />
  </VStack>
}
export function DateControl({ date, change }: { date: string; change: (d: string) => void }) {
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
export function Status({ icon, title, detail, retry, loading = false }: { icon: string; title: string; detail?: string; retry?: () => void; loading?: boolean }) {
  return <Card>
    <VStack spacing={10} padding={{ vertical: 20 }} frame={{ maxWidth: "infinity" }}>
      {loading ? <ProgressView progressViewStyle="circular" /> : <Icon name={icon} size={29} color={muted} />}
      <Text font="headline" fontWeight="semibold">{title}</Text>
      {detail ? <Text font="subheadline" foregroundStyle={muted} multilineTextAlignment="center">{detail}</Text> : null}
      {retry ? <Button title="重新查询" action={retry} tint={accent} buttonStyle="bordered" /> : null}
    </VStack>
  </Card>
}
export function SeatGrid({ train }: { train: Train }) {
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
export function TimeStation({ time, station, trailing = false, nextDay = 0 }: { time: string; station: string; trailing?: boolean; nextDay?: number }) {
  return <VStack alignment={trailing ? "trailing" : "leading"} spacing={3}
    frame={{ maxWidth: "infinity", alignment: trailing ? "trailing" : "leading" }}>
    <HStack spacing={3}>
      <Text font="title2" fontWeight="bold" lineLimit={1}>{time}</Text>
      {nextDay > 0 ? <Text font="caption2" foregroundStyle="systemOrange">{"+" + nextDay}</Text> : null}
    </HStack>
    <Text font="subheadline" lineLimit={2}>{station}</Text>
  </VStack>
}
export function TrainBody({ train, open, busy }: { train: Train; open: () => void; busy: boolean }) {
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
    {train.canBuy === false || train.saleStatus || train.waitlist ? <Text font="caption" foregroundStyle="systemOrange">{[train.canBuy === false ? "暂不可购" : "", train.saleStatus, train.saleTime && train.canBuy === false ? train.saleTime + " 起售" : "", train.waitlist ? "支持候补" : ""].filter(Boolean).join(" · ")}</Text> : null}
    <SeatGrid train={train} />
  </VStack>
}
export function TrainCard({ train, open, busy }: { train: Train; open: () => void; busy: boolean }) {
  return <Card><TrainBody train={train} open={open} busy={busy} /></Card>
}
export function TransferCard({ connection, number, open, busy }: { connection: Journey; number: number; open: (t: Train, date: string) => void; busy: boolean }) {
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
export function StopsCard({ detail }: { detail: Detail }) {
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
