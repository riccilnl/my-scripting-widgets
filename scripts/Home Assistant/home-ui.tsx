import {
  ui,
  IconTile,
  EmptyState,
  StatusChip,
  SectionTitle,
  roomSymbol,
  deviceTone,
  toneStyle,
  flatRow,
  ClearRow,
  MenuRow,
  layout,
} from "./ui-common";
import {
  List,
  Section,
  HStack,
  VStack,
  Spacer,
  Text,
  Image,
  Button,
  Navigation,
  NavigationStack,
  useState,
  useEffect,
  useRef,
} from "scripting";
import {
  Snapshot,
  Entity,
  Action,
  domain,
  name,
  kind,
  stateText,
  unavailable,
  stateFor,
} from "./api";
import {
  dashboardModel,
  deviceName,
  metricValue,
  metricNumber,
  applianceValue,
  controlActive,
  quickAction,
  controlSymbol,
  controlToneDomain,
  summaryCounts,
  HomeFilter,
  selectedControls,
  matchesEntity,
  applianceIdle,
  metricLabel,
  deviceClass,
  Metric,
  deviceAttributeMetrics,
  controlMetricText,
  fullWidthControl,
  fullWidthAppliance,
  cardRows,
} from "./dashboard";
import { DisplayPrefs } from "./visibility";
import { SyncStatus } from "./sync";
import { HomeStore, makeHomeStore } from "./home-store";
type Props = {
  s: Snapshot;
  prefs: DisplayPrefs;
  stars: string[];
  busy: boolean;
  blocked: boolean;
  detail: (e: Entity) => void;
  quick: (e: Entity, a: Action) => Promise<boolean | void> | void;
  openRoom: (id: string) => void;
  openRooms: () => void;
  openEntities: () => void;
  openAppliance?: (id: string) => void;
  sync?: SyncStatus;
  time?: string;
  store?: HomeStore;
  canStart?: () => boolean;
  query?: string;
  showRoomHeader?: boolean;
  filter?: HomeFilter;
};
export function QuickControl({
  entityId,
  disabled = false,
  icon,
  color,
  action,
  canStart,
  label,
  activeState = false,
}: {
  entityId: string;
  disabled?: boolean;
  icon: string;
  color: any;
  action: () => Promise<boolean | void>;
  canStart?: () => boolean;
  label?: string;
  activeState?: boolean;
}) {
  const [pending, setPending] = useState(false),
    active = useRef(false),
    mounted = useRef(true),
    waitTimer = useRef<any>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(waitTimer.current);
    };
  }, []);
  async function press() {
    if (disabled || active.current || waitTimer.current !== null) return;
    if (canStart && !canStart()) {
      if (mounted.current) {
        setPending(true);
        waitTimer.current = setTimeout(() => {
          waitTimer.current = null;
          if (mounted.current && !active.current) setPending(false);
        }, 700);
      }
      return;
    }
    active.current = true;
    setPending(true);
    try {
      await action();
    } finally {
      active.current = false;
      if (mounted.current) setPending(false);
    }
  }
  return (
    <Button
      key={entityId + "-quick"}
      buttonStyle="borderless"
      disabled={disabled || pending}
      accessibilityLabel={label || "设备控制"}
      accessibilityValue={pending ? "操作中" : ""}
      action={press}
    >
      <Image
        systemName={pending ? "hourglass" : icon}
        font="title3"
        foregroundStyle={pending ? ui.muted : color}
        frame={{ width: layout.controlSize, height: layout.controlSize }}
        background={activeState ? ui.surface : ui.raised}
        clipShape={{ type: "rect", cornerRadius: layout.controlSize / 2 }}
      />
    </Button>
  );
}

export function useScope(store: HomeStore, key: string) {
  const [, setRevision] = useState(0);
  const seen = store.signature(key);
  useEffect(() => {
    let last = seen;
    const notify = () => {
      const next = store.signature(key);
      if (next !== last) {
        last = next;
        setRevision((x) => x + 1);
      }
    };
    const stop = store.subscribe(key, notify);
    notify();
    return stop;
  }, [store, key]);
  return store.get();
}
const small = (t: string) => (
  <Text font="caption" foregroundStyle={ui.muted}>
    {t}
  </Text>
);
function readers(busy: boolean, detail: Props["detail"], sForRow: Snapshot) {
  const reading = (e: Entity | undefined, label: string, icon: string, color: any) =>
    e ? (
      <Button key={e.entity_id} buttonStyle="borderless" disabled={busy} action={() => detail(e)}>
        <HStack spacing={5} frame={{ maxWidth: "infinity", minHeight: 44, alignment: "leading" }}>
          <Image systemName={icon} foregroundStyle={color} font="subheadline" />
          <VStack alignment="leading" spacing={2}>
            <Text font="caption" foregroundStyle={ui.muted} lineLimit={1}>
              {label}
            </Text>
            <Text font="headline" foregroundStyle={unavailable(e) ? ui.warn : ui.ink} lineLimit={1}>
              {metricValue(e)}
            </Text>
          </VStack>
        </HStack>
      </Button>
    ) : null;
  const dataRow = (e: Entity, label: string, value?: string, color?: any) => (
    <Button key={e.entity_id} buttonStyle="borderless" disabled={busy} action={() => detail(e)}>
      <HStack
        spacing={10}
        padding={{ top: 8, bottom: 8, leading: 12, trailing: 12 }}
        frame={{ minHeight: 48 }}
        background={ui.surface}
        clipShape={{ type: "rect", cornerRadius: 14 }}
      >
        <IconTile
          icon={
            deviceClass(sForRow, e) === "battery"
              ? "battery.100"
              : deviceClass(sForRow, e) === "illuminance"
                ? "sun.max"
                : kind(e)[1]
          }
          size={30}
        />
        <Text font="subheadline" foregroundStyle={ui.ink} lineLimit={2}>
          {label}
        </Text>
        <Spacer />
        <Text
          font="subheadline"
          fontWeight="medium"
          foregroundStyle={color || (unavailable(e) ? ui.muted : ui.ink)}
          lineLimit={1}
        >
          {value ??
            (domain(e) === "sensor" && metricNumber(e) !== null ? metricValue(e) : stateText(e))}
        </Text>
        <Image systemName="chevron.right" foregroundStyle={ui.subtle} font="caption2" />
      </HStack>
    </Button>
  );

  return { reading, dataRow };
}
function HomeHeader({
  store: storeArg,
  filter,
  select,
  ...props
}: Props & {
  store: HomeStore;
  filter: HomeFilter;
  select: (value: HomeFilter) => void;
}) {
  const data = useScope(storeArg, "header");
  if (!data) return null;
  const { snapshot: s, model: m } = data,
    { busy, blocked, detail, sync = "live" } = props,
    weather = m.weather,
    condition = weather?.state || "";
  const weatherLabels: Record<string, string> = {
    sunny: "晴",
    "clear-night": "晴夜",
    cloudy: "阴",
    partlycloudy: "多云",
    rainy: "雨",
    pouring: "大雨",
    snowy: "雪",
    "snowy-rainy": "雨夹雪",
    fog: "雾",
    hail: "冰雹",
    lightning: "雷电",
    "lightning-rainy": "雷雨",
    windy: "大风",
    "windy-variant": "有风",
    exceptional: "异常",
    unavailable: "不可用",
    unknown: "未知",
  };
  const weatherIcons: Record<string, string> = {
    sunny: "sun.max.fill",
    "clear-night": "moon.stars.fill",
    cloudy: "cloud.fill",
    partlycloudy: "cloud.sun.fill",
    rainy: "cloud.rain.fill",
    pouring: "cloud.heavyrain.fill",
    snowy: "cloud.snow.fill",
    fog: "cloud.fog.fill",
    lightning: "cloud.bolt.fill",
    "lightning-rainy": "cloud.bolt.rain.fill",
    windy: "wind",
  };
  const temp = m.outdoor.temperature,
    tempNumber = metricNumber(temp),
    weatherNumber =
      weather &&
      !unavailable(weather) &&
      typeof weather.attributes.temperature === "number" &&
      Number.isFinite(weather.attributes.temperature)
        ? weather.attributes.temperature
        : null,
    value = tempNumber ?? weatherNumber,
    unit =
      tempNumber !== null
        ? String(temp?.attributes.unit_of_measurement || "")
        : String(weather?.attributes.temperature_unit || s.config?.unit_system?.temperature || ""),
    tempText = value === null ? "—" : String(Math.round(value * 10) / 10) + unit;
  const counts = summaryCounts(m);
  const filters: { id: HomeFilter; label: string; count: number }[] = [
    { id: "all", label: "全屋", count: counts.total },
    { id: "active", label: "已开启", count: counts.active },
    { id: "offline", label: "不可用", count: counts.offline },
  ];
  const outside = [
    { item: m.outdoor.humidity, label: "湿度" },
    { item: m.outdoor.feels, label: "体感" },
    { item: m.outdoor.rain, label: "雨量" },
  ].filter((x) => !!x.item);
  const target = tempNumber !== null ? temp : weather || temp;
  return (
    <Section {...flatRow} listRowBackground={<ClearRow />}>
      <VStack alignment="leading" spacing={10}>
        <HStack spacing={8}>
          <Text font="title" fontWeight="bold" foregroundStyle={ui.ink} lineLimit={2}>
            {String(s.config?.location_name || "我的家")}
          </Text>
          <Spacer minLength={0} />
          {!busy && !blocked && !s.registryError ? (
            <StatusChip
              label={sync === "live" ? "实时在线" : sync === "polling" ? "轮询同步" : "连接中"}
              tone={sync === "live" ? "ok" : "neutral"}
              icon="circle.fill"
            />
          ) : null}
        </HStack>
        {target || outside.length ? (
          <HStack spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            {target ? (
              <Button
                buttonStyle="borderless"
                disabled={busy}
                action={() => detail(target)}
                accessibilityLabel={
                  "室外 " + tempText + " " + (weatherLabels[condition] || condition)
                }
              >
                <HStack spacing={7} frame={{ minHeight: 44 }}>
                  <Image
                    systemName={weatherIcons[condition] || "thermometer"}
                    font="title2"
                    foregroundStyle={condition === "sunny" ? ui.warn : ui.blue}
                  />
                  <VStack alignment="leading" spacing={2}>
                    <Text font="headline" foregroundStyle={ui.ink} lineLimit={1}>
                      {tempText}
                    </Text>
                    {small(
                      weather
                        ? "室外 · " + (weatherLabels[condition] || stateText(weather))
                        : "室外温度",
                    )}
                  </VStack>
                </HStack>
              </Button>
            ) : null}
            {outside.length ? <Spacer minLength={0} /> : null}
            {outside.map(({ item, label }) => (
              <Button
                key={item!.entity_id}
                buttonStyle="borderless"
                disabled={busy}
                action={() => detail(item!)}
              >
                <VStack spacing={3} frame={{ minHeight: 44 }}>
                  <Text
                    font="subheadline"
                    fontWeight="medium"
                    foregroundStyle={ui.ink}
                    lineLimit={1}
                  >
                    {metricValue(item!)}
                  </Text>
                  {small(label)}
                </VStack>
              </Button>
            ))}
          </HStack>
        ) : null}
        <HStack
          spacing={4}
          padding={4}
          background={ui.surface}
          clipShape={{ type: "rect", cornerRadius: 18 }}
        >
          {filters.map(({ id, label, count }) => (
            <Button
              key={id}
              buttonStyle="plain"
              action={() => select(id)}
              accessibilityLabel={label + " " + count + " 个控制项"}
              accessibilityValue={filter === id ? "已选中" : "未选中"}
            >
              <HStack
                spacing={5}
                frame={{ maxWidth: "infinity", minHeight: 44 }}
                background={filter === id ? ui.accentBg : "clear"}
                clipShape={{ type: "rect", cornerRadius: 14 }}
              >
                <Text
                  font="subheadline"
                  fontWeight="medium"
                  lineLimit={1}
                  foregroundStyle={filter === id ? ui.accent : ui.muted}
                >
                  {label}
                </Text>
                <Text
                  font="subheadline"
                  fontWeight="bold"
                  lineLimit={1}
                  foregroundStyle={
                    id === "offline" && count ? ui.warn : filter === id ? ui.accent : ui.ink
                  }
                >
                  {String(count)}
                </Text>
              </HStack>
            </Button>
          ))}
        </HStack>
        {filter !== "all" && counts[filter] === 0 ? (
          <Button buttonStyle="plain" action={() => select("all")}>
            <HStack
              padding={12}
              frame={{ minHeight: 48 }}
              background={ui.surface}
              clipShape={{ type: "rect", cornerRadius: 16 }}
            >
              <Text font="subheadline" foregroundStyle={ui.muted}>
                {filter === "active" ? "暂无已开启的设备" : "暂无不可用的设备"}
              </Text>
              <Spacer />
              <Text font="subheadline" foregroundStyle={ui.accent}>
                查看全屋
              </Text>
            </HStack>
          </Button>
        ) : null}
      </VStack>
    </Section>
  );
}

function HomeAlerts({ store: storeArg, ...props }: Props & { store: HomeStore }) {
  const data = useScope(storeArg, "alerts");
  if (!data) return null;
  const { snapshot: s, model: m } = data,
    { busy, detail } = props,
    { dataRow } = readers(busy, detail, s);
  return (
    <>
      {m.alerts.length || m.lowBattery.length || m.alarmUnknown.length ? (
        <Section {...flatRow} listRowBackground={<ClearRow />}>
          <SectionTitle title="需要关注" icon="exclamationmark.triangle.fill" />
          {m.alerts.map((e) => dataRow(e, deviceName(s, e) + " · 告警", "已触发", ui.danger))}
          {m.lowBattery.map((x) =>
            dataRow(x.entity, x.label + " · 低电量", metricValue(x.entity), ui.warn),
          )}
          {m.alarmUnknown.map((e) =>
            dataRow(e, deviceName(s, e) + " · 告警状态未知", undefined, ui.warn),
          )}
        </Section>
      ) : null}
    </>
  );
}
type CardParameter = {
  id: string;
  label: string;
  value: string;
  color?: typeof ui.ink;
  action?: () => void;
};
function ParameterRows({
  items,
  wide,
  busy,
}: {
  items: CardParameter[];
  wide: boolean;
  busy: boolean;
}) {
  const cell = (x: CardParameter) => {
    const content = wide ? (
      <VStack
        alignment="leading"
        spacing={3}
        padding={8}
        frame={{ maxWidth: "infinity", minHeight: 48, alignment: "topLeading" }}
        background={ui.raised}
        clipShape={{ type: "rect", cornerRadius: 10 }}
      >
        <Text font="caption" foregroundStyle={ui.muted} lineLimit={2}>
          {x.label}
        </Text>
        <Text
          font="subheadline"
          fontWeight="semibold"
          foregroundStyle={x.color || ui.ink}
          lineLimit={2}
        >
          {x.value}
        </Text>
      </VStack>
    ) : (
      <HStack
        spacing={4}
        frame={{ maxWidth: "infinity", minHeight: x.action ? 28 : 20, alignment: "leading" }}
      >
        <Text font="caption" foregroundStyle={ui.muted} lineLimit={2}>
          {x.label}
        </Text>
        <Spacer minLength={0} />
        <Text
          font="caption"
          fontWeight="medium"
          foregroundStyle={x.color || ui.ink}
          multilineTextAlignment="trailing"
          lineLimit={2}
          layoutPriority={1}
        >
          {x.value}
        </Text>
      </HStack>
    );
    return x.action ? (
      <Button
        key={x.id}
        buttonStyle="borderless"
        disabled={busy}
        action={x.action}
        accessibilityLabel={x.label + " " + x.value}
      >
        {content}
      </Button>
    ) : (
      <VStack key={x.id} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        {content}
      </VStack>
    );
  };
  return (
    <>
      {wide
        ? Array.from({ length: Math.ceil(items.length / 2) }, (_, i) =>
            items.slice(i * 2, i * 2 + 2),
          ).map((pair) => (
            <HStack key={pair.map((x) => x.id).join("|")} spacing={layout.cardGap} alignment="top">
              {pair.map(cell)}
              {pair.length === 1 ? <Spacer frame={{ maxWidth: "infinity" }} /> : null}
            </HStack>
          ))
        : items.map(cell)}
    </>
  );
}
export function DeviceCard({
  s,
  e,
  busy,
  blocked,
  detail,
  quick,
  canStart,
  label,
  metrics = [],
}: {
  s: Snapshot;
  e: Entity;
  busy: boolean;
  blocked: boolean;
  detail: Props["detail"];
  quick: Props["quick"];
  canStart?: () => boolean;
  label?: string;
  metrics?: Metric[];
}) {
  const off = unavailable(e),
    active = controlActive(e),
    a = quickAction(s, e),
    tone = deviceTone(controlToneDomain(s, e), active, off),
    [fg, bg] = toneStyle(tone),
    title = label || deviceName(s, e),
    icon = controlSymbol(s, e) || kind(e)[1],
    status = stateText(e, s),
    attributes = deviceAttributeMetrics(s, e),
    wide = fullWidthControl(s, e),
    parameters: CardParameter[] = [
      ...attributes.map((x) => ({ id: "attribute:" + x.label, label: x.label, value: x.value })),
      ...metrics.map((x) => ({
        id: x.entity.entity_id,
        label: x.label,
        value: controlMetricText(s, x.entity),
        color:
          domain(x.entity) === "binary_sensor" && x.entity.state === "on"
            ? ui.danger
            : unavailable(x.entity)
              ? ui.warn
              : ui.ink,
        action: () => detail(x.entity),
      })),
    ];
  return (
    <VStack
      alignment="leading"
      spacing={6}
      padding={layout.cardPadding}
      frame={{ maxWidth: "infinity", minHeight: layout.cardMinHeight, alignment: "topLeading" }}
      background={active ? bg : ui.surface}
      clipShape={{ type: "rect", cornerRadius: 16 }}
    >
      <HStack spacing={6}>
        <Button
          buttonStyle="plain"
          disabled={busy}
          action={() => detail(e)}
          accessibilityLabel={title + "，" + status + "，查看详情"}
        >
          <HStack spacing={6} frame={{ maxWidth: "infinity", minHeight: 44, alignment: "leading" }}>
            <Image systemName={icon} font="title3" foregroundStyle={off ? ui.warn : fg} />
            <Text
              font="subheadline"
              fontWeight="medium"
              foregroundStyle={off ? ui.warn : fg}
              multilineTextAlignment="leading"
              lineLimit={2}
            >
              {status}
            </Text>
            <Spacer minLength={0} />
          </HStack>
        </Button>
        {a ? (
          <QuickControl
            canStart={canStart}
            entityId={e.entity_id}
            disabled={busy || blocked}
            action={async () => quick(e, a)}
            icon={
              a.service === "media_pause"
                ? "pause.fill"
                : a.service === "media_play"
                  ? "play.fill"
                  : "power"
            }
            color={fg}
            label={title + " · " + a.label}
            activeState={active}
          />
        ) : (
          <Image
            systemName={off ? "exclamationmark.circle" : "chevron.right"}
            font="caption"
            foregroundStyle={off ? ui.warn : ui.subtle}
            frame={{ width: 24, height: layout.controlSize }}
          />
        )}
      </HStack>
      <Button buttonStyle="plain" disabled={busy} action={() => detail(e)}>
        <Text
          font="headline"
          foregroundStyle={ui.ink}
          multilineTextAlignment="leading"
          frame={{ maxWidth: "infinity", minHeight: 32, alignment: "leading" }}
          lineLimit={3}
        >
          {title}
        </Text>
      </Button>
      {parameters.length ? <ParameterRows items={parameters} wide={wide} busy={busy} /> : null}
    </VStack>
  );
}
export function ApplianceCard({
  a,
  s,
  busy,
  detail,
  openAppliance,
  expanded = false,
}: {
  a: ReturnType<typeof dashboardModel>["appliances"][number];
  s: Snapshot;
  busy: boolean;
  detail: Props["detail"];
  openAppliance?: Props["openAppliance"];
  expanded?: boolean;
}) {
  const active = !a.offline && a.power?.state === "on",
    status = a.offline
      ? "不可用"
      : a.status && !unavailable(a.status)
        ? applianceValue(a.status, s)
        : a.power && !unavailable(a.power)
          ? stateText(a.power, s)
          : a.connection?.state === "on"
            ? "在线"
            : "部分状态可用",
    tone = a.offline ? ui.warn : active ? ui.accent : ui.muted;
  const fields = [
    { e: a.program, label: "程序" },
    { e: a.remaining, label: applianceIdle(a) ? "报告时长" : "剩余时间" },
    { e: a.door, label: "门状态" },
    { e: a.power, label: "电源" },
    { e: a.start, label: "启停" },
  ];
  const parameters: CardParameter[] = fields.flatMap(({ e, label }) => {
    if (!e) return [];
    const value =
      label === "门状态" && !unavailable(e)
        ? e.state === "on"
          ? "打开"
          : e.state === "off"
            ? "关闭"
            : applianceValue(e, s)
        : applianceValue(e, s);
    return [
      {
        id: e.entity_id,
        label,
        value,
        color: unavailable(e) ? ui.muted : ui.ink,
        action: () => detail(e),
      },
    ];
  });
  return (
    <VStack
      alignment="leading"
      spacing={6}
      padding={layout.cardPadding}
      frame={{ maxWidth: "infinity", minHeight: layout.cardMinHeight, alignment: "topLeading" }}
      background={active ? ui.accentBg : ui.surface}
      clipShape={{ type: "rect", cornerRadius: 16 }}
    >
      <Button
        buttonStyle="plain"
        disabled={busy || (!openAppliance && !a.status && !a.power)}
        action={() => {
          if (openAppliance) openAppliance(a.id);
          else if (a.status || a.power) detail((a.status || a.power)!);
        }}
        accessibilityLabel={a.title + "，" + status + "，查看详情"}
      >
        <VStack
          alignment="leading"
          spacing={6}
          frame={{ maxWidth: "infinity", alignment: "leading" }}
        >
          <HStack spacing={6} frame={{ minHeight: 44 }}>
            <Image systemName={a.icon} font="title3" foregroundStyle={tone} />
            <Text font="subheadline" fontWeight="medium" foregroundStyle={tone} lineLimit={2}>
              {status}
            </Text>
            <Spacer minLength={0} />
            {openAppliance || a.status || a.power ? (
              <Image systemName="chevron.right" font="caption" foregroundStyle={ui.subtle} />
            ) : null}
          </HStack>
          <Text
            font="headline"
            foregroundStyle={ui.ink}
            multilineTextAlignment="leading"
            frame={{ maxWidth: "infinity", minHeight: 32, alignment: "leading" }}
            lineLimit={3}
          >
            {a.title}
          </Text>
        </VStack>
      </Button>
      {(!a.offline || expanded) && parameters.length ? (
        <ParameterRows items={parameters} wide={expanded || fullWidthAppliance(a)} busy={busy} />
      ) : null}
    </VStack>
  );
}
function RoomDeviceCard({
  store,
  id,
  busy,
  blocked,
  detail,
  quick,
  canStart,
}: {
  store: HomeStore;
  id: string;
  busy: boolean;
  blocked: boolean;
  detail: Props["detail"];
  quick: Props["quick"];
  canStart?: () => boolean;
}) {
  const data = useScope(store, "entity:" + id);
  if (!data) return null;
  const s = data.snapshot,
    e = stateFor(s, id);
  if (!e) return null;
  return (
    <DeviceCard
      s={s}
      e={e}
      metrics={data.model.controlMetrics[id]}
      busy={busy}
      blocked={blocked}
      detail={detail}
      quick={quick}
      canStart={canStart}
    />
  );
}
function RoomApplianceCard({
  store,
  id,
  busy,
  detail,
  openAppliance,
}: {
  store: HomeStore;
  id: string;
  busy: boolean;
  detail: Props["detail"];
  openAppliance?: Props["openAppliance"];
}) {
  const data = useScope(store, "appliance:" + id),
    a = data?.model.appliances.find((x) => x.id === id);
  if (!data || !a) return null;
  return (
    <ApplianceCard
      a={a}
      s={data.snapshot}
      busy={busy}
      detail={detail}
      openAppliance={openAppliance}
    />
  );
}
function RoomHeading({
  store,
  id,
  busy,
  openRoom,
  overview,
}: {
  overview: boolean;
  store: HomeStore;
  id: string;
  busy: boolean;
  openRoom: Props["openRoom"];
}) {
  const data = useScope(store, "room-heading:" + id),
    room = data?.rooms.find((r) => r.id === id);
  if (!room) return null;
  return (
    <SectionTitle
      title={room.title}
      icon={roomSymbol(room.title)}
      subtitle={overview && room.offline ? room.offline + " 项不可用" : undefined}
      action={() => openRoom(room.id)}
      disabled={busy}
    />
  );
}
export function HomeRoom({
  store: storeArg,
  id,
  ...props
}: Props & { store: HomeStore; id: string }) {
  const filter = props.filter || "all";
  const [showMetrics, setShowMetrics] = useState(false);
  const data = useScope(storeArg, (filter === "all" ? "room-layout" : filter) + ":" + id);
  if (!data) return null;
  const { snapshot: s, model: m } = data,
    originalRoom = data.rooms.find((r) => r.id === id);
  if (!originalRoom) return null;
  const q = (props.query || "").trim().toLowerCase(),
    matches = (e: Entity) => matchesEntity(s, e, q),
    room = q
      ? {
          ...originalRoom,
          controls: originalRoom.controls.filter(
            (e) =>
              matches(e) ||
              (originalRoom.controlMetrics[e.entity_id] || []).some((x) => matches(x.entity)),
          ),
          appliances: originalRoom.appliances.filter(
            (a) => a.title.toLowerCase().includes(q) || a.items.some(matches),
          ),
          environment: originalRoom.environment.filter(
            (x) =>
              matches(x.entity) || originalRoom.environmentBattery.some((b) => matches(b.entity)),
          ),
          environmentBattery: originalRoom.environmentBattery.filter(
            (x) => matches(x.entity) || originalRoom.environment.some((e) => matches(e.entity)),
          ),
          power: originalRoom.power.filter((x) => matches(x.entity)),
          battery: originalRoom.battery.filter((x) => matches(x.entity)),
          pinned: originalRoom.pinned.filter(matches),
          other: originalRoom.other.filter(matches),
          alarms: originalRoom.alarms.filter(matches),
        }
      : originalRoom;
  const selected = selectedControls(room, filter);
  const overview = filter === "all";
  if (!overview && !selected.controls.length && !selected.appliances.length) return null;
  const extraCount = room.battery.length + room.power.length + room.other.length;
  const collapsible =
    props.showRoomHeader !== false &&
    !q &&
    !!(room.controls.length || room.appliances.length || room.environment.length);
  const { busy, blocked, detail, quick, openRoom, openAppliance, canStart } = props,
    { reading, dataRow } = readers(busy, detail, s);

  const control = (e: Entity) => (
    <RoomDeviceCard
      key={e.entity_id}
      store={storeArg}
      id={e.entity_id}
      busy={busy}
      blocked={blocked}
      detail={detail}
      quick={quick}
      canStart={canStart}
    />
  );
  const applianceCard = (a: (typeof m.appliances)[number]) => (
    <RoomApplianceCard
      key={a.id}
      store={storeArg}
      id={a.id}
      busy={busy}
      detail={detail}
      openAppliance={openAppliance}
    />
  );
  const cards = [
    ...selected.controls.map((e) => ({
      id: e.entity_id,
      view: control(e),
      fullWidth: fullWidthControl(s, e),
    })),
    ...selected.appliances.map((a) => ({
      id: "appliance:" + a.id,
      view: applianceCard(a),
      fullWidth: fullWidthAppliance(a),
    })),
  ];

  return (
    <Section key={room.id || "unassigned"} {...flatRow} listRowBackground={<ClearRow />}>
      {props.showRoomHeader !== false ? (
        <RoomHeading
          overview={overview}
          store={storeArg}
          id={room.id}
          busy={busy}
          openRoom={openRoom}
        />
      ) : null}
      {q &&
      !room.controls.length &&
      !room.appliances.length &&
      !room.environment.length &&
      !room.power.length &&
      !room.battery.length &&
      !room.pinned.length &&
      !room.other.length &&
      !room.alarms.length ? (
        <VStack padding={16} background={ui.surface} clipShape={{ type: "rect", cornerRadius: 16 }}>
          {small("没有匹配的设备或监测项")}
        </VStack>
      ) : null}
      {overview && room.environment.length ? (
        <VStack
          alignment="leading"
          spacing={8}
          padding={12}
          frame={{ maxWidth: "infinity", alignment: "leading" }}
          background={ui.surface}
          clipShape={{ type: "rect", cornerRadius: 16 }}
        >
          {cardRows(room.environment.map((x) => ({ ...x, fullWidth: false }))).map((pair) => (
            <HStack key={pair.map((x) => x.entity.entity_id).join("|")} spacing={12}>
              {pair.map((x) =>
                reading(
                  x.entity,
                  room.environment.filter((y) => y.label === x.label).length > 1
                    ? name(x.entity)
                    : x.label,
                  x.label === "温度" ? "thermometer" : "drop.fill",
                  x.label === "温度" ? ui.warn : ui.blue,
                ),
              )}
            </HStack>
          ))}
          {room.environmentBattery.map((x) => (
            <Button
              key={x.entity.entity_id}
              buttonStyle="borderless"
              disabled={busy}
              action={() => detail(x.entity)}
              accessibilityLabel={x.label + " 电量 " + metricValue(x.entity)}
            >
              <HStack
                spacing={6}
                frame={{ maxWidth: "infinity", minHeight: 28, alignment: "leading" }}
              >
                <Image systemName="battery.100" font="caption" foregroundStyle={ui.muted} />
                <Text font="caption" foregroundStyle={ui.muted} lineLimit={1}>
                  {room.environmentBattery.length === 1 ? "温湿度计电量" : x.label + " · 电量"}
                </Text>
                <Spacer minLength={0} />
                <Text
                  font="caption"
                  fontWeight="medium"
                  foregroundStyle={
                    unavailable(x.entity) || (metricNumber(x.entity) ?? 101) <= 20
                      ? ui.warn
                      : ui.ink
                  }
                >
                  {metricValue(x.entity)}
                </Text>
              </HStack>
            </Button>
          ))}
        </VStack>
      ) : null}
      {cardRows(cards).map((pair) => (
        <HStack key={pair.map((x) => x.id).join("|")} alignment="top" spacing={8}>
          {pair.map((x) => x.view)}
          {pair.length === 1 && !pair[0].fullWidth ? (
            <Spacer frame={{ maxWidth: "infinity" }} />
          ) : null}
        </HStack>
      ))}
      {overview ? (
        <>
          {room.pinned.map((e) => dataRow(e, name(e)))}
          {collapsible && extraCount ? (
            <Button buttonStyle="plain" action={() => setShowMetrics(!showMetrics)}>
              <HStack spacing={8} frame={{ minHeight: 44 }}>
                <Image systemName="chart.bar" font="subheadline" foregroundStyle={ui.muted} />
                <Text font="subheadline" foregroundStyle={ui.muted}>
                  {"更多读数 · " + extraCount}
                </Text>
                <Spacer />
                <Image
                  systemName={showMetrics ? "chevron.up" : "chevron.down"}
                  font="caption"
                  foregroundStyle={ui.subtle}
                />
              </HStack>
            </Button>
          ) : null}
          {!collapsible || showMetrics ? (
            <>
              {room.power.map((x) => dataRow(x.entity, x.label))}
              {room.battery.map((x) =>
                dataRow(
                  x.entity,
                  x.label + " · 电量",
                  metricValue(x.entity),
                  metricNumber(x.entity) !== null && metricNumber(x.entity)! <= 20
                    ? ui.warn
                    : undefined,
                ),
              )}
              {room.other.map((e) => dataRow(e, metricLabel(s, e)))}
            </>
          ) : null}
          {room.alarms.map((e) =>
            dataRow(
              e,
              deviceName(s, e) + " · " + (e.entity_id.includes("overheat") ? "温度告警" : "告警"),
              e.state === "off" ? "未触发" : e.state === "on" ? "已触发" : stateText(e),
              e.state === "on" ? ui.danger : e.state === "off" ? ui.ok : undefined,
            ),
          )}
        </>
      ) : null}
    </Section>
  );
}
function HomeFooter({ store, openEntities }: Props & { store: HomeStore }) {
  const data = useScope(store, "time"),
    time = data?.time || "";
  return (
    <Section {...flatRow} listRowBackground={<ClearRow />}>
      <Button buttonStyle="borderless" action={openEntities}>
        <HStack padding={14} background={ui.surface} clipShape={{ type: "rect", cornerRadius: 15 }}>
          <IconTile icon="list.bullet" tone="accent" size={30} />
          <Text foregroundStyle={ui.ink} fontWeight="medium">
            查看全部常用实体
          </Text>
          <Spacer />
          <Image systemName="chevron.right" foregroundStyle={ui.subtle} font="caption" />
        </HStack>
      </Button>
      {time ? small("状态更新时间 " + time) : null}
    </Section>
  );
}
export function HomeDashboard(props: Props) {
  const [filter, select] = useState<HomeFilter>("all");
  const ref = useRef<HomeStore | null>(null);
  if (!props.store && !ref.current) {
    ref.current = makeHomeStore();
    ref.current.configure(props.prefs, props.stars);
    ref.current.update(props.s, props.time);
  }
  const store = (props.store || ref.current)!;
  const data = useScope(store, "rooms");
  useEffect(() => {
    store.configure(props.prefs, props.stars);
    if (!props.store) store.update(props.s, props.time);
  }, [store, props.prefs, props.stars, props.s, props.time]);
  return (
    <>
      <HomeHeader {...props} store={store} filter={filter} select={select} />
      <HomeAlerts {...props} store={store} />
      {filter === "all" && data && !data.rooms.length ? (
        <Section {...flatRow} listRowBackground={<ClearRow />}>
          <EmptyState
            icon="house"
            title="暂无可显示的设备"
            message="在全部实体中查找设备，或在管理页调整显示范围。"
          />
        </Section>
      ) : null}
      {(data?.rooms || []).map((room) => (
        <HomeRoom
          key={room.id || "unassigned"}
          {...props}
          store={store}
          id={room.id}
          filter={filter}
        />
      ))}
      {filter === "all" ? <HomeFooter {...props} store={store} /> : null}
    </>
  );
}

export function AppliancePage({
  store,
  id,
  onEntity,
  onAll,
}: {
  store: HomeStore;
  id: string;
  onEntity: (e: Entity) => void;
  onAll: () => void;
}) {
  const dismiss = Navigation.useDismiss();
  return (
    <NavigationStack>
      <ApplianceContent
        store={store}
        id={id}
        onEntity={(e) => {
          onEntity(e);
          dismiss();
        }}
        onAll={() => {
          onAll();
          dismiss();
        }}
        close={dismiss}
      />
    </NavigationStack>
  );
}
export function ApplianceContent({
  store,
  id,
  onEntity,
  onAll,
  close,
  preview = false,
}: {
  store: HomeStore;
  id: string;
  onEntity: (e: Entity) => void;
  onAll: () => void;
  close: () => void;
  preview?: boolean;
}) {
  const data = useScope(store, "appliance:" + id),
    a = data?.model.appliances.find((x) => x.id === id);
  if (!data || !a)
    return (
      <List
        navigationTitle="家电详情"
        toolbar={{ topBarLeading: [<Button title="返回" action={close} />] }}
      >
        <Section>{small("设备当前不可用，请返回刷新。")}</Section>
      </List>
    );
  const s = data.snapshot,
    { dataRow } = readers(false, onEntity, s),
    primaryIds = new Set(
      [a.connection, a.status, a.program, a.remaining, a.door, a.power, a.start]
        .filter(Boolean)
        .map((e) => e!.entity_id),
    ),
    controls = a.items.filter(
      (e) =>
        !primaryIds.has(e.entity_id) &&
        ["switch", "select", "number", "lock", "button", "input_select", "input_number"].includes(
          domain(e),
        ),
    ),
    sensors = a.items.filter((e) => !primaryIds.has(e.entity_id) && !controls.includes(e));
  return (
    <List
      frame={preview ? { width: 390, height: 844 } : undefined}
      listStyle="plain"
      listSectionSpacing={layout.sectionGap}
      scrollContentBackground="hidden"
      background={ui.canvas}
      tint={ui.accent}
      navigationTitle={a.title}
      toolbar={{ topBarLeading: [<Button title="返回" action={close} />] }}
    >
      <Section {...flatRow} listRowBackground={<ClearRow />}>
        <ApplianceCard a={a} s={s} busy={false} detail={onEntity} expanded={true} />
        {a.offline
          ? small("设备不可用，当前显示最近上报的状态。")
          : small("点电源、程序或其他参数查看可用操作。")}
      </Section>
      {controls.length ? (
        <Section {...flatRow} listRowBackground={<ClearRow />}>
          <SectionTitle title="设备设置" />
          {controls.map((e) => dataRow(e, name(e), applianceValue(e, s)))}
        </Section>
      ) : null}
      {sensors.length ? (
        <Section {...flatRow} listRowBackground={<ClearRow />}>
          <SectionTitle title="设备监测" />
          {sensors.map((e) => dataRow(e, metricLabel(s, e), applianceValue(e, s)))}
        </Section>
      ) : null}
      <Section {...flatRow} listRowBackground={<ClearRow />}>
        <MenuRow label="查看全部实体与高级设置" icon="list.bullet" action={onAll} />
      </Section>
    </List>
  );
}
