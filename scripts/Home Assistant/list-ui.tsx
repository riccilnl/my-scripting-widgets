import {
  quickAction,
  controlActive,
  controlSymbol,
  controlToneDomain,
  roomCounts,
  metricValue,
} from "./dashboard";
import {
  ui,
  IconTile,
  StatusChip,
  roomSymbol,
  deviceTone,
  toneStyle,
  flatRow,
  ClearRow,
  layout,
} from "./ui-common";
import { Section, HStack, VStack, Spacer, Text, Image, Button } from "scripting";
import {
  Entity,
  Action,
  domain,
  name,
  kind,
  stateText,
  visible,
  unavailable,
  stateFor,
  areaFor,
} from "./api";
import { daily, DisplayPrefs } from "./visibility";
import { HomeStore } from "./home-store";
import { useScope, QuickControl, DeviceCard, ApplianceCard } from "./home-ui";
import { caption, bad, spin } from "./ui-common";
type Props = {
  store: HomeStore;
  id: string;
  busy: boolean;
  error: string;
  operationError: string;
  canStart: () => boolean;
  quick: (e: Entity, a: Action) => Promise<boolean | void>;
  detail: (e: Entity) => void;
  stars: string[];
  prefs: DisplayPrefs;
  category: string;
  editAutomation: (e: Entity) => void;
  setChoice: (id: string, choice: "show" | "hide" | "auto") => void;
};
export function RoomTile({
  store,
  id,
  open,
}: {
  store: HomeStore;
  id: string;
  open: (id: string) => void;
  prefs: DisplayPrefs;
  stars: string[];
}) {
  const data = useScope(store, "room-tile:" + id);
  if (!data) return null;
  const s = data.snapshot,
    a = { id, title: areaFor(s, id)?.name || "未分配区域" };
  const room = data.rooms.find((r) => r.id === id),
    counts = roomCounts(room);
  return (
    <Button
      key={id || "none"}
      buttonStyle="plain"
      action={() => open(id)}
      accessibilityLabel={a.title}
    >
      <VStack
        alignment="leading"
        spacing={6}
        padding={layout.cardPadding}
        frame={{ maxWidth: "infinity", minHeight: 132, alignment: "topLeading" }}
        background={counts.active ? ui.accentBg : ui.surface}
        clipShape={{ type: "rect", cornerRadius: 18 }}
      >
        <HStack>
          <IconTile
            icon={roomSymbol(a.title)}
            tone={counts.active ? "accent" : "neutral"}
            size={36}
          />
          <Spacer />
          {counts.offline ? (
            <StatusChip label={counts.offline + " 不可用"} tone="warn" />
          ) : (
            <Image systemName="chevron.right" font="caption" foregroundStyle={ui.subtle} />
          )}
        </HStack>
        <Text font="headline" foregroundStyle={ui.ink} lineLimit={2}>
          {a.title}
        </Text>
        <Text font="caption" foregroundStyle={ui.muted} lineLimit={1}>
          {counts.total
            ? counts.active + " / " + counts.total + " 已开启"
            : room
              ? "环境与监测"
              : "暂无常用设备"}
        </Text>
        {room?.environment.length ? (
          <Text font="caption" foregroundStyle={ui.muted} lineLimit={1}>
            {room.environment
              .slice(0, 2)
              .map((x) => metricValue(x.entity))
              .join(" · ")}
          </Text>
        ) : null}
      </VStack>
    </Button>
  );
}
export function EntityTile({
  store,
  id,
  busy,
  error,
  operationError,
  canStart,
  quick,
  detail,
}: Props) {
  const data = useScope(store, "entity:" + id);
  if (!data) return null;
  const s = data.snapshot,
    e = stateFor(s, id);
  if (!e) return null;
  return (
    <DeviceCard
      s={s}
      e={e}
      busy={busy}
      blocked={!!error || !!operationError}
      detail={detail}
      quick={quick}
      canStart={canStart}
      metrics={data.model.controlMetrics[e.entity_id]}
    />
  );
}
export function EntityRow({
  store,
  id,
  busy,
  error,
  operationError,
  canStart,
  quick,
  detail,
  stars,
  prefs,
  category,
  editAutomation,
  setChoice,
}: Props) {
  const data = useScope(store, "entity:" + id);
  if (!data) return null;
  const s = data.snapshot,
    e = stateFor(s, id);
  if (!e) return null;
  const a = quickAction(s, e);
  const excluded = !!s && !daily(s, e, prefs, stars);
  return (
    <HStack
      key={e.entity_id}
      spacing={10}
      padding={{ top: 7, bottom: 7, leading: 11, trailing: 10 }}
      frame={{ minHeight: 62 }}
      background={ui.surface}
      clipShape={{ type: "rect", cornerRadius: 16 }}
    >
      <Button buttonStyle="borderless" disabled={busy} action={() => detail(e)}>
        <HStack spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <IconTile
            icon={controlSymbol(s, e) || kind(e)[1]}
            tone={deviceTone(controlToneDomain(s, e), controlActive(e), unavailable(e))}
            size={38}
          />
          <VStack alignment="leading" spacing={4}>
            <Text font="subheadline" fontWeight="semibold" foregroundStyle={ui.ink} lineLimit={2}>
              {name(e)}
            </Text>
            <Text font="caption" foregroundStyle={unavailable(e) ? ui.warn : ui.muted}>
              {stateText(e, s)}
            </Text>
          </VStack>
          <Spacer />
          <Image systemName="chevron.right" font="caption" foregroundStyle={ui.subtle} />
        </HStack>
      </Button>
      {domain(e) === "automation" && category === "automation" ? (
        <Button
          title="编辑"
          buttonStyle="borderless"
          disabled={busy}
          action={() => editAutomation(e)}
        />
      ) : excluded && s && visible(s, e) ? (
        <Button
          buttonStyle="borderless"
          disabled={busy}
          accessibilityLabel={"恢复显示" + name(e)}
          action={() => setChoice(e.entity_id, "show")}
        >
          <Image
            systemName="eye"
            foregroundStyle={ui.accent}
            font="title3"
            frame={{ width: 44, height: 44 }}
          />
        </Button>
      ) : a && !excluded ? (
        <QuickControl
          canStart={canStart}
          entityId={e.entity_id}
          disabled={busy || !!error || !!operationError}
          action={() => quick(e, a)}
          icon={
            a.service === "media_pause"
              ? "pause.fill"
              : a.service === "media_play"
                ? "play.fill"
                : "power"
          }
          color={
            controlActive(e)
              ? toneStyle(deviceTone(controlToneDomain(s, e), true, false))[0]
              : ui.muted
          }
          label={name(e) + " · " + a.label}
          activeState={controlActive(e)}
        />
      ) : null}
    </HStack>
  );
}
export function SyncBanner({
  store,
  busy,
  error,
  operationError,
  sync,
  registryError,
  refresh,
}: {
  store: HomeStore;
  busy: boolean;
  error: string;
  operationError: string;
  sync: string;
  registryError?: string;
  refresh: () => Promise<void>;
}) {
  const data = useScope(store, "time"),
    time = data?.time || "",
    issue = !!(error || operationError || registryError);
  if (!issue && !busy && sync === "live" && data) return null;
  return (
    <Section {...flatRow} listRowBackground={<ClearRow />}>
      <VStack
        alignment="leading"
        spacing={9}
        padding={12}
        frame={{ maxWidth: "infinity", alignment: "leading" }}
        background={ui.surface}
        clipShape={{ type: "rect", cornerRadius: 16 }}
      >
        <HStack spacing={8}>
          <StatusChip
            label={
              error
                ? "连接异常"
                : time
                  ? sync === "live"
                    ? "实时在线"
                    : sync === "polling"
                      ? "轮询同步"
                      : "恢复连接"
                  : "连接中"
            }
            tone={issue ? "warn" : sync === "live" ? "ok" : "neutral"}
            icon="circle.fill"
          />
          <Spacer />
          {caption(time)}
        </HStack>
        {busy ? spin() : null}
        {error ? bad(error + " · 操作暂停，请刷新") : null}
        {operationError ? (
          <VStack alignment="leading">
            {bad(operationError)}
            <Button title="确认并刷新" disabled={busy} action={refresh} />
          </VStack>
        ) : null}
        {registryError ? caption(registryError) : null}
      </VStack>
    </Section>
  );
}

export function ApplianceTile({
  store,
  id,
  busy,
  detail,
  open,
}: {
  store: HomeStore;
  id: string;
  busy: boolean;
  detail: (e: Entity) => void;
  open: (id: string) => void;
}) {
  const d = useScope(store, "appliance:" + id),
    a = d?.model.appliances.find((x) => x.id === id);
  if (!d || !a) return null;
  return <ApplianceCard a={a} s={d.snapshot} busy={busy} detail={detail} openAppliance={open} />;
}
