import {
  ui,
  IconTile,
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
  actions,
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
  roomCounts,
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
        clipShape={{ type: "rect", cornerRadius: 15 }}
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
        <VStack
          alignment="leading"
          spacing={5}
          frame={{ maxWidth: "infinity", alignment: "leading" }}
        >
          <HStack spacing={4}>
            <Image systemName={icon} foregroundStyle={color} font="caption" />
            {small(label)}
          </HStack>
          <Text
            font="title2"
            fontWeight="semibold"
            foregroundStyle={unavailable(e) ? ui.muted : ui.ink}
            lineLimit={1}
          >
            {metricValue(e)}
          </Text>
        </VStack>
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
function HomeHeader({ store: storeArg, ...props }: Props & { store: HomeStore }) {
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
  return (
    <Section {...flatRow} listRowBackground={<ClearRow />}>
      <VStack alignment="leading" spacing={8}>
        <HStack>
          <Text font="title2" fontWeight="bold" foregroundStyle={ui.ink} lineLimit={1}>
            {String(s.config?.location_name || "我的家")}
          </Text>
          <Spacer />
          <StatusChip
            label={
              blocked || s.registryError
                ? "需检查"
                : sync === "live"
                  ? "实时在线"
                  : sync === "polling"
                    ? "轮询同步"
                    : "连接中"
            }
            tone={blocked || s.registryError ? "warn" : sync === "live" ? "ok" : "neutral"}
            icon="circle.fill"
          />
        </HStack>
        <VStack
          alignment="leading"
          spacing={12}
          padding={14}
          background={ui.surface}
          clipShape={{ type: "rect", cornerRadius: 20 }}
        >
          {weather || Object.values(m.outdoor).some(Boolean) ? (
            <HStack spacing={12}>
              <Button
                buttonStyle="borderless"
                disabled={busy || (!temp && !weather)}
                action={() => {
                  const target = temp || weather;
                  if (target) detail(target);
                }}
                accessibilityLabel="室外天气"
              >
                <HStack spacing={10}>
                  <Image
                    systemName={weatherIcons[condition] || "cloud.fill"}
                    font={28}
                    foregroundStyle={condition === "sunny" ? ui.warn : ui.blue}
                  />
                  <VStack alignment="leading" spacing={3}>
                    <Text font={25} fontWeight="semibold" foregroundStyle={ui.ink} lineLimit={1}>
                      {tempText}
                    </Text>
                    <Text font="caption" foregroundStyle={ui.muted}>
                      {"室外 · " +
                        (weather ? weatherLabels[condition] || stateText(weather) : "温度")}
                    </Text>
                  </VStack>
                </HStack>
              </Button>
              <Spacer />
              <VStack alignment="leading" spacing={5}>
                {m.outdoor.feels ? (
                  <Button
                    buttonStyle="borderless"
                    disabled={busy}
                    action={() => detail(m.outdoor.feels!)}
                  >
                    {small("体感 " + metricValue(m.outdoor.feels))}
                  </Button>
                ) : null}
                {m.outdoor.humidity ? (
                  <Button
                    buttonStyle="borderless"
                    disabled={busy}
                    action={() => detail(m.outdoor.humidity!)}
                  >
                    {small("湿度 " + metricValue(m.outdoor.humidity))}
                  </Button>
                ) : null}
                {m.outdoor.rain ? (
                  <Button
                    buttonStyle="borderless"
                    disabled={busy}
                    action={() => detail(m.outdoor.rain!)}
                  >
                    {small("雨量 " + metricValue(m.outdoor.rain))}
                  </Button>
                ) : null}
              </VStack>
            </HStack>
          ) : null}
          <HStack spacing={8}>
            {[
              { label: "可用项", value: counts.available + "/" + counts.total, color: ui.ink },
              { label: "活动项", value: String(counts.active), color: ui.accent },
              {
                label: "不可用",
                value: String(counts.offline),
                color: counts.offline ? ui.warn : ui.ink,
              },
            ].map((x) => (
              <VStack
                key={x.label}
                alignment="leading"
                spacing={4}
                padding={8}
                frame={{ maxWidth: "infinity", alignment: "leading" }}
                background={ui.raised}
                clipShape={{ type: "rect", cornerRadius: 10 }}
              >
                <Text font="title3" fontWeight="semibold" foregroundStyle={x.color}>
                  {x.value}
                </Text>
                <Text font="caption2" foregroundStyle={ui.muted} lineLimit={1}>
                  {x.label}
                </Text>
              </VStack>
            ))}
          </HStack>
        </VStack>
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
          <SectionTitle
            title="需要关注"
            icon="exclamationmark.triangle.fill"
            subtitle="告警与低电量"
          />
          {m.alerts.map((e) => dataRow(e, deviceName(s, e) + " · 告警", "已触发", ui.danger))}
          {m.lowBattery.map((x) =>
            dataRow(x.entity, x.label + " · 低电量", metricValue(x.entity), ui.warn),
          )}
          {m.alarmUnknown.map((e) =>
            dataRow(e, deviceName(s, e) + " · 告警状态未知", undefined, "systemOrange"),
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
      <HStack spacing={4}>
        <Button
          buttonStyle="borderless"
          disabled={busy}
          action={() => detail(e)}
          accessibilityLabel={title + "，" + status}
        >
          <HStack spacing={5} frame={{ maxWidth: "infinity", minHeight: 44, alignment: "leading" }}>
            <Image systemName={icon} font="subheadline" foregroundStyle={active ? fg : ui.muted} />
            <Text
              font="subheadline"
              fontWeight="semibold"
              foregroundStyle={ui.ink}
              multilineTextAlignment="leading"
              lineLimit={3}
              layoutPriority={1}
            >
              {title}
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
      <Text
        font="subheadline"
        fontWeight="medium"
        foregroundStyle={off ? ui.warn : active ? fg : ui.muted}
        lineLimit={2}
      >
        {status}
      </Text>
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
      <HStack spacing={4}>
        <Button
          buttonStyle="borderless"
          disabled={busy || (!openAppliance && !a.status && !a.power)}
          action={() => {
            if (openAppliance) openAppliance(a.id);
            else if (a.status || a.power) detail((a.status || a.power)!);
          }}
          accessibilityLabel={a.title + "，" + status}
        >
          <HStack spacing={5} frame={{ maxWidth: "infinity", minHeight: 44, alignment: "leading" }}>
            <Image systemName={a.icon} font="subheadline" foregroundStyle={tone} />
            <Text
              font="subheadline"
              fontWeight="semibold"
              foregroundStyle={ui.ink}
              multilineTextAlignment="leading"
              lineLimit={3}
              layoutPriority={1}
            >
              {a.title}
            </Text>
            <Spacer minLength={0} />
          </HStack>
        </Button>
        {!a.offline &&
        a.power &&
        !unavailable(a.power) &&
        actions(s, a.power).some((x) => x.service === "turn_on" || x.service === "turn_off") ? (
          <Button
            buttonStyle="borderless"
            disabled={busy}
            action={() => detail(a.power!)}
            accessibilityLabel={a.title + " · 电源控制"}
          >
            <Image
              systemName="power"
              font="title3"
              foregroundStyle={active ? ui.accent : ui.muted}
              frame={{ width: layout.controlSize, height: layout.controlSize }}
              background={active ? ui.surface : ui.raised}
              clipShape={{ type: "rect", cornerRadius: 15 }}
            />
          </Button>
        ) : (
          <Image
            systemName={a.offline ? "exclamationmark.circle" : "chevron.right"}
            font="caption"
            foregroundStyle={a.offline ? ui.warn : ui.subtle}
            frame={{ width: 24, height: layout.controlSize }}
          />
        )}
      </HStack>
      <Text font="subheadline" fontWeight="medium" foregroundStyle={tone} lineLimit={2}>
        {status}
      </Text>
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
}: {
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
      subtitle={
        roomCounts(room).total +
        " 个控制项" +
        (room.offline ? " · " + room.offline + " 不可用" : "")
      }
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
  const data = useScope(storeArg, "room-layout:" + id);
  if (!data) return null;
  const { snapshot: s, model: m } = data,
    originalRoom = data.rooms.find((r) => r.id === id);
  if (!originalRoom) return null;
  const q = (props.query || "").trim().toLowerCase(),
    matches = (e: Entity) =>
      !q ||
      [deviceName(s, e), name(e), e.entity_id, metricLabel(s, e)].some((v) =>
        v.toLowerCase().includes(q),
      ),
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
    ...room.controls.map((e) => ({
      id: e.entity_id,
      view: control(e),
      fullWidth: fullWidthControl(s, e),
    })),
    ...room.appliances.map((a) => ({
      id: "appliance:" + a.id,
      view: applianceCard(a),
      fullWidth: fullWidthAppliance(a),
    })),
  ];

  return (
    <Section key={room.id || "unassigned"} {...flatRow} listRowBackground={<ClearRow />}>
      {props.showRoomHeader !== false ? (
        <RoomHeading store={storeArg} id={room.id} busy={busy} openRoom={openRoom} />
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
      {room.environment.length ? (
        <VStack
          alignment="leading"
          spacing={8}
          padding={12}
          frame={{ maxWidth: "infinity", alignment: "leading" }}
          background={ui.surface}
          clipShape={{ type: "rect", cornerRadius: 16 }}
        >
          <HStack spacing={14}>
            {room.environment.map((x) =>
              reading(
                x.entity,
                x.label,
                x.label === "温度" ? "thermometer" : "drop.fill",
                x.label === "温度" ? ui.warn : ui.blue,
              ),
            )}
          </HStack>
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
      {room.pinned.map((e) => dataRow(e, name(e)))}
      {room.power.map((x) => dataRow(x.entity, x.label))}
      {room.battery.map((x) =>
        dataRow(
          x.entity,
          x.label + " · 电量",
          metricValue(x.entity),
          metricNumber(x.entity) !== null && metricNumber(x.entity)! <= 20 ? ui.warn : undefined,
        ),
      )}
      {room.other.map((e) => dataRow(e, metricLabel(s, e)))}
      {room.alarms.map((e) =>
        dataRow(
          e,
          deviceName(s, e) + " · " + (e.entity_id.includes("overheat") ? "温度告警" : "告警"),
          e.state === "off" ? "未触发" : e.state === "on" ? "已触发" : stateText(e),
          e.state === "on" ? ui.danger : e.state === "off" ? ui.ok : undefined,
        ),
      )}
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
      <HomeHeader {...props} store={store} />
      <HomeAlerts {...props} store={store} />
      {(data?.rooms || []).map((room) => (
        <HomeRoom key={room.id || "unassigned"} {...props} store={store} id={room.id} />
      ))}
      <HomeFooter {...props} store={store} />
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
          ? small("设备不可用。可查看上报状态；控制仍需通过实体状态核实。")
          : small("点击控制或参数进入详细操作。所有写入均保留原有核实与确认机制。")}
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
