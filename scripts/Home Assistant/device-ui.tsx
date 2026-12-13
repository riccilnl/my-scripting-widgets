import { controlActive, controlSymbol, controlToneDomain } from "./dashboard";
import {
  ui,
  IconTile,
  StatusChip,
  SectionTitle,
  deviceTone,
  toneStyle,
  flatRow,
  ClearRow,
  Stat,
  MenuRow,
} from "./ui-common";
import { journal, deviceGuardMessage, verifyPendingDevice, PendingRecord } from "./guard";
import { displayPrefs, setDisplayChoice } from "./visibility";
import { Chart, LineChart, useRef } from "scripting";
import {
  NavigationStack,
  Navigation,
  List,
  Section,
  HStack,
  VStack,
  Spacer,
  Text,
  Image,
  Button,
  TextField,
  Picker,
  Slider,
  useState,
  useEffect,
} from "scripting";
import { sharedStream, adoptShared, merge, history, HistoryRow } from "./sync";
import {
  Profile,
  Entity,
  Snapshot,
  Range,
  Action,
  isEntity,
  request,
  domain,
  name,
  kind,
  stateText,
  areaID,
  visible,
  unavailable,
  actions,
  ranges,
  rangePayload,
  invoke,
  updateRegistry,
  patchRegistry,
  freshControlSnapshot,
} from "./api";
import { uiRuntime, errorText, caption, bad, spin, Field } from "./ui-common";
import { AutomationEditor } from "./automation-ui";
export function RangeControl({
  r,
  disabled,
  apply,
}: {
  r: Range;
  disabled: boolean;
  apply: (r: Range, v: number) => Promise<boolean>;
}) {
  const [v, setV] = useState(r.value),
    [dirty, setDirty] = useState(false),
    [editing, setEditing] = useState(false),
    [sending, setSending] = useState(false);
  const draft = useRef(r.value),
    gesture = useRef(false),
    changed = useRef(false),
    inflight = useRef(false),
    alive = useRef(true),
    releaseTimer = useRef<any>(null),
    latest = useRef({ r, disabled, apply });
  latest.current = { r, disabled, apply };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(releaseTimer.current);
    };
  }, []);
  useEffect(() => {
    if (
      !gesture.current &&
      !inflight.current &&
      releaseTimer.current === null &&
      (!dirty || draft.current < r.min || draft.current > r.max)
    ) {
      draft.current = r.value;
      changed.current = false;
      setV(r.value);
      setDirty(false);
    }
  }, [r.value, r.min, r.max, dirty, sending, editing]);
  async function submit() {
    clearTimeout(releaseTimer.current);
    releaseTimer.current = null;
    const x = latest.current,
      n = draft.current;
    if (
      !alive.current ||
      inflight.current ||
      x.disabled ||
      !changed.current ||
      !Number.isFinite(n) ||
      n < x.r.min ||
      n > x.r.max
    )
      return;
    if (Math.abs(n - x.r.value) < 1e-6) {
      changed.current = false;
      setDirty(false);
      return;
    }
    try {
      rangePayload(x.r, n);
    } catch {
      return;
    }
    changed.current = false;
    inflight.current = true;
    setSending(true);
    try {
      const accepted = await x.apply(x.r, n);
      if (alive.current) {
        if (accepted) {
          setDirty(false);
        } else {
          changed.current = true;
          setDirty(true);
        }
      }
    } catch {
      if (alive.current) {
        changed.current = true;
        setDirty(true);
      }
    } finally {
      inflight.current = false;
      if (alive.current) setSending(false);
    }
  }
  function edit(active: boolean) {
    if (active) {
      if (latest.current.disabled || inflight.current) return;
      clearTimeout(releaseTimer.current);
      releaseTimer.current = null;
      gesture.current = true;
      setEditing(true);
    } else if (gesture.current) {
      gesture.current = false;
      setEditing(false);
      clearTimeout(releaseTimer.current);
      releaseTimer.current = setTimeout(() => {
        if (!gesture.current) void submit();
      }, 100);
    }
  }
  return (
    <VStack
      alignment="leading"
      spacing={11}
      padding={16}
      background={ui.surface}
      clipShape={{ type: "rect", cornerRadius: 19 }}
    >
      <HStack>
        <Text font="headline" foregroundStyle={ui.ink}>
          {r.label}
        </Text>
        <Spacer />
        <Text font={25} foregroundStyle={ui.accent} fontWeight="semibold">
          {String(Math.round(v * 100) / 100) + (r.unit || "")}
        </Text>
      </HStack>
      <Slider
        min={r.min}
        max={r.max}
        step={r.step}
        value={Math.max(r.min, Math.min(r.max, v))}
        onChanged={(n) => {
          if (latest.current.disabled || inflight.current) return;
          draft.current = n;
          changed.current = true;
          setV(n);
          setDirty(true);
        }}
        onEditingChanged={edit}
        disabled={disabled || sending}
        tint={ui.accent}
      />
      <HStack>
        {caption(String(r.min))}
        <Spacer />
        {sending ? (
          caption("正在应用")
        ) : editing ? (
          caption("松手后应用")
        ) : dirty && Math.abs(v - r.value) > 0.000001 ? (
          <Button title="应用" disabled={disabled || v < r.min || v > r.max} action={submit} />
        ) : (
          caption("拖动调节")
        )}
        <Spacer />
        {caption(String(r.max))}
      </HStack>
    </VStack>
  );
}

export function RegistryEdit({
  p,
  s,
  type,
  id,
  onDone,
  onAttempt,
}: {
  p: Profile;
  s: Snapshot;
  type: "device" | "entity";
  id: string;
  onDone: (record: any) => void;
  onAttempt?: () => void;
}) {
  const dismiss = Navigation.useDismiss(),
    item =
      type === "device"
        ? s.devices.find((x) => x.id === id)
        : s.registry.find((x) => x.entity_id === id);
  const original = String(type === "device" ? item?.name_by_user || "" : item?.name || "");
  const [title, setTitle] = useState(original),
    [area, setArea] = useState(String(item?.area_id || "")),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [disabled, setDisabled] = useState(String(item?.disabled_by || "")),
    [hidden, setHidden] = useState(String(item?.hidden_by || ""));
  async function commit() {
    if (!item || busy || uiRuntime.operation) return;
    const fields: any = {};
    if (title.trim() !== original)
      fields[type === "device" ? "name_by_user" : "name"] = title.trim() || null;
    if (area !== String(item.area_id || "")) fields.area_id = area || null;
    if (type === "entity") {
      if (["", "user"].includes(disabled) && disabled !== String(item.disabled_by || ""))
        fields.disabled_by = disabled || null;
      if (["", "user"].includes(hidden) && hidden !== String(item.hidden_by || ""))
        fields.hidden_by = hidden || null;
    }
    if (!Object.keys(fields).length) {
      dismiss();
      return;
    }
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    try {
      if (
        Object.prototype.hasOwnProperty.call(fields, "disabled_by") &&
        !(await Dialog.confirm({
          title: disabled ? "禁用实体" : "启用实体",
          message: "可能影响自动化、设备状态或集成。启用后部分集成需要重新加载。",
        }))
      )
        return;
      onAttempt?.();
      const record = await updateRegistry(p, type, id, fields, item);
      onDone(record);
      dismiss();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      uiRuntime.operation = false;
      setBusy(false);
    }
  }
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle={type === "device" ? "编辑设备" : "编辑实体"}
        toolbar={{
          topBarLeading: [<Button title="取消" disabled={busy} action={() => dismiss()} />],
          topBarTrailing: [<Button title="保存" disabled={busy || !item} action={commit} />],
        }}
      >
        <Section>
          <TextField title="自定义名称" value={title} onChanged={setTitle} disabled={busy} />
          {caption("留空恢复原始名称")}
          <Picker
            title="区域"
            value={area}
            onChanged={setArea}
            disabled={busy || !!s.registryError}
          >
            <Text tag="">{type === "entity" ? "未指定（继承设备区域）" : "未分配区域"}</Text>
            {s.areas.map((a) => (
              <Text key={a.area_id} tag={a.area_id}>
                {a.name}
              </Text>
            ))}
          </Picker>
          {err ? bad(err) : null}
          {busy ? spin() : null}
        </Section>
        {type === "entity" ? (
          <Section title="实体状态">
            {["", "user"].includes(String(item?.disabled_by || "")) ? (
              <Picker title="可用性" value={disabled} onChanged={setDisabled} disabled={busy}>
                <Text tag="">启用</Text>
                <Text tag="user">禁用</Text>
              </Picker>
            ) : (
              caption("由集成或其他来源禁用，不在此修改")
            )}
            {["", "user"].includes(String(item?.hidden_by || "")) ? (
              <Picker title="显示" value={hidden} onChanged={setHidden} disabled={busy}>
                <Text tag="">显示</Text>
                <Text tag="user">隐藏</Text>
              </Picker>
            ) : (
              caption("由其他来源隐藏，不在此修改")
            )}
          </Section>
        ) : null}
      </List>
    </NavigationStack>
  );
}

export function Trend({ rows, unit }: { rows: HistoryRow[]; unit: string }) {
  const valid = rows.filter((r) => r.state.trim() !== "" && Number.isFinite(Number(r.state)));
  if (valid.length < 2) return caption("有效数值记录不足，暂不绘制曲线");
  const marks =
    valid.length <= 360
      ? valid
      : valid.filter(
          (_, i) => i === 0 || i === valid.length - 1 || i % Math.ceil(valid.length / 360) === 0,
        );
  const lo = valid.reduce((n, r) => Math.min(n, Number(r.state)), Infinity),
    hi = valid.reduce((n, r) => Math.max(n, Number(r.state)), -Infinity),
    pad = Math.max((hi - lo) * 0.1, Math.abs(hi) * 0.01, 0.01);
  return (
    <VStack alignment="leading" spacing={8}>
      <Chart
        frame={{ height: 180 }}
        chartXAxis="visible"
        chartYAxis="visible"
        chartLegend="hidden"
        chartYScale={{ domain: { from: lo - pad, to: hi + pad }, type: "linear" }}
      >
        <LineChart
          marks={marks.map((r) => ({ label: new Date(r.time), value: Number(r.state) }))}
        />
      </Chart>
      {caption(
        unit +
          (valid.length !== rows.length ? " · 已省略非数值记录，曲线不代表缺失期间的状态" : "") +
          (marks.length < valid.length ? " · 曲线已抽样，统计使用全部有效记录" : ""),
      )}
    </VStack>
  );
}

export function History({ p, e, s }: { p: Profile; e: Entity; s?: Snapshot }) {
  const dismiss = Navigation.useDismiss(),
    [hours, setHours] = useState("24"),
    [rows, setRows] = useState<HistoryRow[]>([]),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    setBusy(true);
    setErr("");
    setRows([]);
    history(p, e.entity_id, Number(hours))
      .then((r) => {
        if (alive) setRows(r);
      })
      .catch((x) => {
        if (alive) setErr(errorText(x));
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [hours]);
  const nums = rows
      .map((r) => Number(r.state))
      .filter((n, i) => rows[i].state.trim() !== "" && Number.isFinite(n)),
    unit = e.attributes?.unit_of_measurement || "";
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle="历史记录"
        toolbar={{ topBarLeading: [<Button title="返回" action={() => dismiss()} />] }}
      >
        <Section>
          <Text font="headline">{name(e)}</Text>
          <Picker title="时间范围" pickerStyle="segmented" value={hours} onChanged={setHours}>
            <Text tag="6">6 小时</Text>
            <Text tag="24">24 小时</Text>
            <Text tag="168">7 天</Text>
          </Picker>
          {busy ? spin() : null}
          {err ? bad(err) : null}
          {caption("记录 " + rows.length + " 条")}
        </Section>
        {nums.length ? (
          <Section title="数值趋势">
            <Trend rows={rows} unit={unit} />
            <Field
              label="最低"
              value={nums.reduce((n, v) => Math.min(n, v), Infinity) + " " + unit}
            />
            <Field
              label="最高"
              value={nums.reduce((n, v) => Math.max(n, v), -Infinity) + " " + unit}
            />
            <Field label="最新有效记录" value={nums[nums.length - 1] + " " + unit} />
          </Section>
        ) : null}
        <Section title="状态变化（最近 200 条）">
          {rows
            .slice(-200)
            .reverse()
            .map((r, i) => (
              <Field
                key={r.time + ":" + i}
                label={new Date(r.time).toLocaleString()}
                value={stateText({ ...e, state: r.state }, s)}
              />
            ))}
          {!busy && !err && !rows.length ? caption("暂无记录，实体可能未被 Recorder 记录") : null}
        </Section>
      </List>
    </NavigationStack>
  );
}

export function ControlPanel({
  e,
  controls,
  busy,
  perform,
}: {
  e: Entity;
  controls: Action[];
  busy: boolean;
  perform: (a: Action) => Promise<boolean>;
}) {
  const a = e.attributes || {};
  const group = (service: string) => controls.filter((c) => c.service === service);
  const options = [
    "set_hvac_mode",
    "set_fan_mode",
    "set_preset_mode",
    "set_operation_mode",
    "select_option",
    "select_source",
  ];
  const transport = controls.filter((c) =>
    [
      "media_previous_track",
      "media_play",
      "media_pause",
      "media_stop",
      "media_next_track",
    ].includes(c.service),
  );
  const other = controls.filter((c) => !options.includes(c.service) && !transport.includes(c));
  const icons: Record<string, string> = {
    turn_on: "power",
    turn_off: "power",
    media_previous_track: "backward.end.fill",
    media_play: "play.fill",
    media_pause: "pause.fill",
    media_stop: "stop.fill",
    media_next_track: "forward.end.fill",
    volume_mute: "speaker.slash.fill",
    open_cover: "chevron.up",
    close_cover: "chevron.down",
    stop_cover: "stop.fill",
    start: "play.fill",
    pause: "pause.fill",
    stop: "stop.fill",
    return_to_base: "house.fill",
    lock: "lock.fill",
    unlock: "lock.open.fill",
    trigger: "bolt.fill",
  };
  const selected: Record<string, any> = {
    set_hvac_mode: e.state,
    set_fan_mode: a.fan_mode,
    set_preset_mode: a.preset_mode,
    set_operation_mode: e.state,
    select_option: e.state,
    select_source: a.source,
  };
  const titles: Record<string, string> = {
    set_hvac_mode: "运行模式",
    set_fan_mode: "风速模式",
    set_preset_mode: "预设",
    set_operation_mode: "运行模式",
    select_option: "选项",
    select_source: "音源",
  };
  const pairs = <T,>(rows: T[]): T[][] =>
    Array.from({ length: Math.ceil(rows.length / 2) }, (_, i) => rows.slice(i * 2, i * 2 + 2));
  return (
    <>
      {transport.length ? (
        <Section {...flatRow} listRowBackground={<ClearRow />}>
          <SectionTitle title="播放控制" />
          <HStack
            spacing={8}
            padding={12}
            background={ui.surface}
            clipShape={{ type: "rect", cornerRadius: 20 }}
          >
            {transport.map((c) => (
              <Button
                key={c.service}
                buttonStyle="borderless"
                disabled={busy}
                action={() => perform(c)}
              >
                <VStack spacing={6} frame={{ maxWidth: "infinity", minHeight: 56 }}>
                  <IconTile
                    icon={icons[c.service]}
                    tone={
                      c.service === "media_play" || c.service === "media_pause"
                        ? "accent"
                        : "neutral"
                    }
                    size={40}
                  />
                  {caption(c.label)}
                </VStack>
              </Button>
            ))}
          </HStack>
        </Section>
      ) : null}
      {other.length ? (
        <Section {...flatRow} listRowBackground={<ClearRow />}>
          <SectionTitle title="设备控制" />
          {pairs(other).map((pair, i) => (
            <HStack key={pair.map((c, j) => c.service + ":" + i + ":" + j).join("|")} spacing={8}>
              {pair.map((c, j) => (
                <Button
                  key={c.service + ":" + j}
                  buttonStyle="borderless"
                  disabled={busy}
                  action={() => perform(c)}
                >
                  <HStack
                    spacing={8}
                    padding={12}
                    frame={{ maxWidth: "infinity", minHeight: 58, alignment: "leading" }}
                    background={ui.surface}
                    clipShape={{ type: "rect", cornerRadius: 16 }}
                  >
                    <IconTile
                      icon={icons[c.service] || "bolt.circle"}
                      tone={c.confirm ? "warn" : "accent"}
                      size={32}
                    />
                    <Text
                      font="subheadline"
                      fontWeight="medium"
                      foregroundStyle={ui.ink}
                      lineLimit={2}
                    >
                      {c.label}
                    </Text>
                    <Spacer />
                    {c.confirm ? (
                      <Image
                        systemName="exclamationmark.shield"
                        foregroundStyle={ui.warn}
                        font="caption2"
                      />
                    ) : null}
                  </HStack>
                </Button>
              ))}
              {pair.length === 1 ? <Spacer frame={{ maxWidth: "infinity" }} /> : null}
            </HStack>
          ))}
        </Section>
      ) : null}
      {options
        .filter((k) => group(k).length)
        .map((k) => (
          <Section key={k} {...flatRow} listRowBackground={<ClearRow />}>
            <SectionTitle title={titles[k]} />
            {pairs(group(k)).map((pair, i) => (
              <HStack key={k + ":" + i} spacing={8}>
                {pair.map((c, j) => {
                  const value = Object.values(c.data || {})[0],
                    active = value === selected[k];
                  return (
                    <Button
                      key={k + ":" + j}
                      buttonStyle="borderless"
                      disabled={busy || active}
                      action={() => perform(c)}
                    >
                      <HStack
                        spacing={7}
                        padding={12}
                        frame={{ maxWidth: "infinity", minHeight: 48, alignment: "leading" }}
                        background={active ? ui.accentBg : ui.surface}
                        clipShape={{ type: "rect", cornerRadius: 14 }}
                      >
                        <Text
                          font="subheadline"
                          fontWeight={active ? "semibold" : "medium"}
                          foregroundStyle={active ? ui.accent : ui.ink}
                          lineLimit={2}
                        >
                          {c.label}
                        </Text>
                        <Spacer />
                        {active ? (
                          <Image
                            systemName="checkmark.circle.fill"
                            foregroundStyle={ui.accent}
                            font="caption"
                          />
                        ) : null}
                      </HStack>
                    </Button>
                  );
                })}
                {pair.length === 1 ? <Spacer frame={{ maxWidth: "infinity" }} /> : null}
              </HStack>
            ))}
          </Section>
        ))}
    </>
  );
}

export function Detail({
  p,
  s: initialSnapshot,
  initial,
  fav,
  toggleFav,
  onChange,
  onState,
  onDisplay,
}: {
  p: Profile;
  s: Snapshot;
  initial: Entity;
  fav: boolean;
  toggleFav: () => void;
  onChange: () => void;
  onState?: (e: Entity) => void;
  onDisplay?: () => void;
}) {
  const [s, setS] = useState(initialSnapshot);
  const dismiss = Navigation.useDismiss(),
    [e, setE] = useState(initial),
    [star, setStar] = useState(fav),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [notice, setNotice] = useState(""),
    [fresh, setFresh] = useState(false),
    [showTech, setShowTech] = useState(false);
  const reg = s.registry.find((x) => x.entity_id === e.entity_id);
  const [writeError, setWriteError] = useState(deviceGuardMessage(p, s, initial));
  const [localChoice, setLocalChoice] = useState<"auto" | "show" | "hide">(
    displayPrefs(p)[initial.entity_id] || "auto",
  );
  async function refresh() {
    if (uiRuntime.operation) return false;
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    try {
      const n = await request(p, "/states/" + encodeURIComponent(initial.entity_id));
      if (!isEntity(n) || n.entity_id !== initial.entity_id) throw Error("实体响应不匹配");
      setE((prev) => merge([prev], { id: n.entity_id, next: n })[0]);
      adoptShared(p, n);
      onState?.(n);
      setFresh(true);
      return true;
    } catch (x) {
      setFresh(false);
      setErr(errorText(x));
      return false;
    } finally {
      setBusy(false);
      uiRuntime.operation = false;
    }
  }
  useEffect(() => {
    return sharedStream(
      p,
      (rows) => {
        const n = rows.find((x) => x.entity_id === initial.entity_id);
        if (!n) {
          setFresh(false);
          setErr("实体当前没有可用状态");
          return;
        }
        setE((prev) => merge([prev], { id: n.entity_id, next: n })[0]);
        setFresh(true);
        if (!uiRuntime.operation) setErr("");
      },
      (status) => {
        if (status !== "live") setFresh(false);
      },
      (msg) => {
        if (msg) {
          setFresh(false);
          setErr(msg);
        }
      },
    );
  }, [p, initial.entity_id]);
  async function acknowledge() {
    if (uiRuntime.operation || busy) return;
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    try {
      const pending = journal.device(p, s, e);
      if (pending) {
        const original = await verifyPendingDevice(p, pending);
        if (
          !(await Dialog.confirm({
            title: "确认上次操作",
            message:
              name(original) +
              " · " +
              stateText(original, s) +
              "。请核对实际设备状态；确认后解除本机保护，不会重新发送指令。",
          }))
        )
          return;
        const again = await verifyPendingDevice(p, pending);
        adoptShared(p, again);
        onState?.(again);
        journal.clear(p, pending);
      }
      const current = await request(p, "/states/" + encodeURIComponent(e.entity_id));
      if (!isEntity(current) || current.entity_id !== e.entity_id || unavailable(current))
        throw Error("当前实体不可核实");
      setE((prev) => merge([prev], { id: current.entity_id, next: current })[0]);
      adoptShared(p, current);
      onState?.(current);
      setFresh(true);
      setWriteError("");
    } catch (x) {
      setErr(errorText(x));
      setWriteError(deviceGuardMessage(p, s, e) || writeError || "操作状态尚未核实");
    } finally {
      setBusy(false);
      uiRuntime.operation = false;
    }
  }
  async function perform(a: Action | Range, v?: number): Promise<boolean> {
    if (uiRuntime.operation || !fresh || writeError) return false;
    const pendingError = deviceGuardMessage(p, s, e);
    if (pendingError) {
      setWriteError(pendingError);
      return false;
    }
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    setNotice("");
    let accepted = false,
      record: PendingRecord | undefined;
    try {
      let current: Entity = await request(p, "/states/" + encodeURIComponent(e.entity_id));
      if (!isEntity(current) || current.entity_id !== e.entity_id) throw Error("实体响应不匹配");
      let meta = await freshControlSnapshot(p, s, current);
      setE((prev) => merge([prev], { id: current.entity_id, next: current })[0]);
      let payload: any;
      if ("field" in a) {
        const r = ranges(meta, current).find((x) => x.service === a.service && x.field === a.field);
        if (!r || v === undefined || !Number.isFinite(v) || v < r.min || v > r.max)
          throw Error("设备能力或参数范围已改变，请重试");
        payload = rangePayload(r, v);
      } else {
        const match = actions(meta, current).find(
          (x) =>
            x.service === a.service &&
            JSON.stringify(x.data || {}) === JSON.stringify(a.data || {}),
        );
        if (!match) throw Error("设备状态或能力已改变，请重试");
        if (match.confirm) {
          if (
            !(await Dialog.confirm({
              title: match.label + " · " + name(current),
              message: "将在 Home Assistant 中执行真实操作。",
            }))
          )
            return false;
          current = await request(p, "/states/" + encodeURIComponent(e.entity_id));
          if (!isEntity(current) || current.entity_id !== e.entity_id)
            throw Error("确认期间设备状态已改变");
          meta = await freshControlSnapshot(p, s, current);
          if (
            !actions(meta, current).some(
              (x) =>
                x.service === match.service &&
                JSON.stringify(x.data || {}) === JSON.stringify(match.data || {}),
            )
          )
            throw Error("确认期间设备状态已改变");
          setE((prev) => merge([prev], { id: current.entity_id, next: current })[0]);
        }
        payload = match.data;
      }
      record = journal.beginDevice(p, meta, current);
      await invoke(p, meta, current, a.service, payload);
      accepted = true;
      const after = await request(p, "/states/" + encodeURIComponent(e.entity_id));
      if (!isEntity(after) || after.entity_id !== e.entity_id || unavailable(after))
        throw Error("状态回读异常");
      setE((prev) => merge([prev], { id: after.entity_id, next: after })[0]);
      adoptShared(p, after);
      onState?.(after);
      journal.clear(p, record);
      setFresh(true);
      setNotice("HA 已接受请求，以下为重新读取的设备状态。设备可能需要时间完成动作。");
      return true;
    } catch (x) {
      setFresh(false);
      if (record)
        setWriteError(
          (accepted ? "HA 已接受请求，但后续状态核验未完成：" : "操作结果不确定：") +
            errorText(x) +
            " · 请确认实际设备状态。",
        );
      else {
        const pending = deviceGuardMessage(p, s, e);
        if (pending) setWriteError(pending);
        else setErr(errorText(x));
      }
      return accepted;
    } finally {
      setBusy(false);
      uiRuntime.operation = false;
    }
  }

  const controls = actions(s, e),
    rs = ranges(s, e),
    area = s.areas.find((a) => a.area_id === areaID(s, e))?.name || "未分配区域",
    off = unavailable(e),
    active = controlActive(e),
    tone = deviceTone(controlToneDomain(s, e), active, off),
    primary =
      controls.find(
        (c) =>
          c.service ===
            (e.state === "off" || e.state === "standby"
              ? "turn_on"
              : e.state === "on" ||
                  (domain(e) === "climate" && active) ||
                  (domain(e) === "media_player" && ["playing", "paused", "idle"].includes(e.state))
                ? "turn_off"
                : "") && !c.data,
      ) ||
      controls.find(
        (c) =>
          ["turn_on", "turn_off"].includes(c.service) && !c.data && domain(e) !== "media_player",
      ),
    secondary = controls.filter((c) => c !== primary),
    blocked = busy || !fresh || !!writeError;
  return (
    <NavigationStack>
      <List
        listStyle="plain"
        listSectionSpacing={16}
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle={name(e)}
        refreshable={async () => {
          await refresh();
        }}
        toolbar={{
          topBarLeading: [<Button title="返回" disabled={busy} action={() => dismiss()} />],
          topBarTrailing: [
            <Button disabled={busy} action={refresh} accessibilityLabel="刷新设备状态">
              <Image systemName="arrow.clockwise" />
            </Button>,
            <Button
              accessibilityLabel={star ? "取消收藏" : "加入收藏"}
              disabled={busy}
              action={() => {
                try {
                  toggleFav();
                  setStar(!star);
                } catch (x) {
                  setErr(errorText(x));
                }
              }}
            >
              <Image
                systemName={star ? "star.fill" : "star"}
                foregroundStyle={star ? ui.warn : ui.accent}
              />
            </Button>,
          ],
        }}
      >
        <Section {...flatRow} listRowBackground={<ClearRow />}>
          <VStack
            alignment="leading"
            spacing={12}
            padding={16}
            frame={{ maxWidth: "infinity", alignment: "leading" }}
            background={active ? toneStyle(tone)[1] : ui.surface}
            clipShape={{ type: "rect", cornerRadius: 24 }}
          >
            <HStack>
              <IconTile icon={controlSymbol(s, e) || kind(e)[1]} tone={tone} size={48} />
              <VStack alignment="leading" spacing={4}>
                <Text font="subheadline" foregroundStyle={ui.muted} lineLimit={2}>
                  {area + " · " + kind(e)[0]}
                </Text>
                <Text
                  font="title2"
                  fontWeight="bold"
                  foregroundStyle={off ? ui.warn : ui.ink}
                  lineLimit={3}
                >
                  {stateText(e, s)}
                </Text>
              </VStack>
              <Spacer minLength={0} />
              <StatusChip
                label={off ? "不可用" : fresh ? "已同步" : "核实中"}
                tone={off ? "warn" : fresh ? "ok" : "neutral"}
                icon="circle.fill"
              />
            </HStack>
            {primary ? (
              <Button buttonStyle="borderless" disabled={blocked} action={() => perform(primary)}>
                <HStack
                  spacing={10}
                  padding={12}
                  frame={{ maxWidth: "infinity", minHeight: 48, alignment: "leading" }}
                  background={blocked ? ui.raised : active ? ui.surface : ui.accentBg}
                  clipShape={{ type: "rect", cornerRadius: 15 }}
                >
                  <Image
                    systemName={busy ? "hourglass" : "power"}
                    font="title3"
                    foregroundStyle={blocked ? ui.muted : ui.accent}
                  />
                  <Text font="headline" foregroundStyle={blocked ? ui.muted : ui.accent}>
                    {busy ? "正在操作" : primary.label}
                  </Text>
                  <Spacer />
                  {primary.confirm ? (
                    <Image
                      systemName="exclamationmark.shield"
                      foregroundStyle={ui.warn}
                      font="caption"
                    />
                  ) : null}
                </HStack>
              </Button>
            ) : busy ? (
              spin()
            ) : null}
            {!fresh ? caption("状态未核实，操作暂不可用") : null}
            {err ? bad(err) : null}
            {writeError ? (
              <VStack alignment="leading" spacing={8}>
                {bad(writeError)}
                <Button title="确认并重新读取" disabled={busy} action={acknowledge} />
              </VStack>
            ) : null}
            {notice ? caption(notice) : null}
          </VStack>
        </Section>

        {domain(e) === "climate" ? (
          <Section {...flatRow} listRowBackground={<ClearRow />}>
            <SectionTitle title="温度" />
            <HStack spacing={8}>
              <Stat
                label="室内温度"
                value={
                  typeof e.attributes.current_temperature === "number"
                    ? String(e.attributes.current_temperature) + "°"
                    : "—"
                }
                icon="thermometer"
                tone="blue"
              />
              <Stat
                label="目标温度"
                value={
                  typeof e.attributes.temperature === "number"
                    ? String(e.attributes.temperature) + "°"
                    : "—"
                }
                icon="scope"
                tone="accent"
              />
            </HStack>
          </Section>
        ) : null}
        {domain(e) === "media_player" && e.attributes.media_title ? (
          <Section {...flatRow} listRowBackground={<ClearRow />}>
            <SectionTitle title="正在播放" />
            <HStack
              spacing={12}
              padding={16}
              background={ui.surface}
              clipShape={{ type: "rect", cornerRadius: 18 }}
            >
              <IconTile icon="music.note" tone="purple" size={52} />
              <VStack alignment="leading" spacing={5}>
                <Text font="headline" foregroundStyle={ui.ink} lineLimit={2}>
                  {String(e.attributes.media_title)}
                </Text>
                {caption(String(e.attributes.media_artist || e.attributes.source || ""))}
              </VStack>
              <Spacer />
            </HStack>
          </Section>
        ) : null}
        {domain(e) === "automation" ? (
          <Section>
            <Button
              title="自动化配置"
              disabled={busy}
              action={async () => {
                let changed = false;
                await Navigation.present({
                  element: (
                    <AutomationEditor
                      p={p}
                      s={s}
                      e={e}
                      onAttempt={onChange}
                      onDone={() => {
                        changed = true;
                        onChange();
                      }}
                    />
                  ),
                });
                if (changed) await refresh();
              }}
            />
          </Section>
        ) : null}
        {rs.length ? (
          <Section {...flatRow} listRowBackground={<ClearRow />}>
            <SectionTitle
              title={
                domain(e) === "light"
                  ? "灯光调节"
                  : domain(e) === "climate" || domain(e) === "water_heater"
                    ? "温度调节"
                    : domain(e) === "media_player"
                      ? "音量与播放"
                      : domain(e) === "fan"
                        ? "风速调节"
                        : "参数调节"
              }
            />
            {rs.map((r) => (
              <RangeControl
                key={r.field}
                r={r}
                disabled={busy || !fresh || !!writeError}
                apply={perform}
              />
            ))}
          </Section>
        ) : null}
        {secondary.length ? (
          <ControlPanel e={e} controls={secondary} busy={blocked} perform={perform} />
        ) : !primary &&
          !rs.length &&
          !["sensor", "binary_sensor", "weather"].includes(domain(e)) ? (
          <Section {...flatRow} listRowBackground={<ClearRow />}>
            {caption("当前设备没有可用的快捷操作，或当前状态不允许操作。")}
          </Section>
        ) : null}
        <Section {...flatRow} listRowBackground={<ClearRow />}>
          <MenuRow
            label="历史记录"
            icon="clock.arrow.circlepath"
            disabled={busy}
            action={() => Navigation.present({ element: <History p={p} e={e} s={s} /> })}
          />
        </Section>
        {reg ? (
          <Section title="管理">
            <Button
              disabled={busy}
              title="编辑实体名称及区域"
              action={async () => {
                let record: any = null;
                await Navigation.present({
                  element: (
                    <RegistryEdit
                      p={p}
                      s={s}
                      type="entity"
                      id={e.entity_id}
                      onAttempt={onChange}
                      onDone={(r) => {
                        record = r;
                        setS((old) => patchRegistry(old, "entity", r));
                        onChange();
                      }}
                    />
                  ),
                });
                if (record?.disabled_by) {
                  dismiss();
                } else if (record) {
                  await refresh();
                }
              }}
            />
          </Section>
        ) : null}
        <Section title="本机显示">
          <Picker
            title="显示方式"
            value={localChoice}
            disabled={busy || !visible(s, e)}
            onChanged={(v: string) => {
              try {
                if (v !== "auto" && v !== "show" && v !== "hide") return;
                setDisplayChoice(p, e.entity_id, v);
                setLocalChoice(v);
                onDisplay?.();
              } catch (x) {
                setErr(errorText(x));
              }
            }}
          >
            <Text tag="auto">自动</Text>
            <Text tag="show">始终显示</Text>
            <Text tag="hide">隐藏</Text>
          </Picker>
          {caption("仅影响本机常用列表")}
        </Section>
        <Section title="详细信息">
          <Button buttonStyle="borderless" action={() => setShowTech(!showTech)}>
            <HStack>
              <IconTile icon="info.circle" size={30} />
              <Text foregroundStyle={ui.ink}>实体属性</Text>
              <Spacer />
              {caption(
                String(
                  Object.keys(e.attributes || {}).filter(
                    (k) => k !== "friendly_name" && k !== "entity_picture",
                  ).length,
                ) + " 项",
              )}
              <Image
                systemName={showTech ? "chevron.up" : "chevron.down"}
                foregroundStyle={ui.subtle}
                font="caption"
              />
            </HStack>
          </Button>
          {showTech ? (
            <>
              <Field label="实体 ID" value={e.entity_id} />
              <Field
                label="最后变化"
                value={e.last_changed ? new Date(e.last_changed).toLocaleString() : "—"}
              />
              {Object.entries(e.attributes || {})
                .filter(([k]) => k !== "friendly_name" && k !== "entity_picture")
                .map(([k, v]) => (
                  <Field key={k} label={k} value={typeof v === "object" ? JSON.stringify(v) : v} />
                ))}
            </>
          ) : null}
        </Section>
      </List>
    </NavigationStack>
  );
}

export function RegistryList({
  p,
  s: initial,
  onChange,
}: {
  p: Profile;
  s: Snapshot;
  onChange: () => void;
}) {
  const [s, setS] = useState(initial);
  const dismiss = Navigation.useDismiss(),
    [query, setQuery] = useState(""),
    [filter, setFilter] = useState("all");
  const rows = s.registry
    .filter(
      (x) =>
        (filter === "all" ||
          (filter === "disabled" && !!x.disabled_by) ||
          (filter === "hidden" && !!x.hidden_by)) &&
        [
          x.entity_id,
          x.name,
          x.original_name,
          s.states.find((y) => y.entity_id === x.entity_id)?.attributes?.friendly_name,
        ].some((v) =>
          String(v || "")
            .toLowerCase()
            .includes(query.toLowerCase()),
        ),
    )
    .sort((a, b) =>
      String(a.name || a.original_name || a.entity_id).localeCompare(
        String(b.name || b.original_name || b.entity_id),
      ),
    );
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle="实体管理"
        toolbar={{ topBarLeading: [<Button title="返回" action={() => dismiss()} />] }}
      >
        <Section>
          <TextField title="搜索实体" value={query} onChanged={setQuery} />
          <Picker title="筛选" pickerStyle="segmented" value={filter} onChanged={setFilter}>
            <Text tag="all">全部</Text>
            <Text tag="disabled">已禁用</Text>
            <Text tag="hidden">已隐藏</Text>
          </Picker>
          {caption(rows.length + " 个注册实体")}
        </Section>
        <Section>
          {rows.map((x) => (
            <Button
              key={x.entity_id}
              action={async () => {
                await Navigation.present({
                  element: (
                    <RegistryEdit
                      p={p}
                      s={s}
                      type="entity"
                      id={x.entity_id}
                      onAttempt={onChange}
                      onDone={(record) => {
                        setS((old) => patchRegistry(old, "entity", record));
                        onChange();
                      }}
                    />
                  ),
                });
              }}
            >
              <HStack>
                <VStack alignment="leading" spacing={4}>
                  <Text foregroundStyle={ui.ink}>
                    {x.name ||
                      name(
                        s.states.find((e) => e.entity_id === x.entity_id) || {
                          entity_id: x.entity_id,
                          state: "",
                          attributes: { friendly_name: x.original_name || x.entity_id },
                        },
                      )}
                  </Text>
                  {caption(x.entity_id)}
                </VStack>
                <Spacer />
                {caption(x.disabled_by ? "已禁用" : x.hidden_by ? "已隐藏" : "已启用")}
                <Image systemName="chevron.right" font="caption" foregroundStyle={ui.muted} />
              </HStack>
            </Button>
          ))}
        </Section>
      </List>
    </NavigationStack>
  );
}

export function Devices({
  p,
  s: initial,
  onChange,
}: {
  p: Profile;
  s: Snapshot;
  onChange: () => void;
}) {
  const [s, setS] = useState(initial);
  const dismiss = Navigation.useDismiss(),
    [query, setQuery] = useState(""),
    [selected, setSelected] = useState("");
  const dev = s.devices.find((x) => x.id === selected);
  const rows = s.devices
    .filter((x) =>
      [x.name_by_user, x.name, x.manufacturer, x.model].some((v) =>
        String(v || "")
          .toLowerCase()
          .includes(query.toLowerCase()),
      ),
    )
    .sort((a, b) =>
      String(a.name_by_user || a.name).localeCompare(String(b.name_by_user || b.name)),
    );
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle={dev ? String(dev.name_by_user || dev.name || "设备详情") : "设备管理"}
        toolbar={{
          topBarLeading: [
            <Button title="返回" action={() => (dev ? setSelected("") : dismiss())} />,
          ],
        }}
      >
        {dev ? (
          <>
            <Section>
              <Field label="制造商" value={dev.manufacturer} />
              <Field label="型号" value={dev.model} />
              <Field label="固件" value={dev.sw_version} />
              <Field
                label="区域"
                value={s.areas.find((x) => x.area_id === dev.area_id)?.name || "未分配"}
              />
              <Button
                title="编辑设备"
                action={async () => {
                  await Navigation.present({
                    element: (
                      <RegistryEdit
                        p={p}
                        s={s}
                        type="device"
                        id={dev.id}
                        onAttempt={onChange}
                        onDone={(record) => {
                          setS((old) => patchRegistry(old, "device", record));
                          onChange();
                        }}
                      />
                    ),
                  });
                }}
              />
            </Section>
            <Section title="关联实体">
              {s.registry
                .filter((x) => x.device_id === dev.id)
                .map((x) => {
                  const e = s.states.find((y) => y.entity_id === x.entity_id);
                  return (
                    <Button
                      key={x.entity_id}
                      action={async () => {
                        await Navigation.present({
                          element: (
                            <RegistryEdit
                              p={p}
                              s={s}
                              type="entity"
                              id={x.entity_id}
                              onAttempt={onChange}
                              onDone={(record) => {
                                setS((old) => patchRegistry(old, "entity", record));
                                onChange();
                              }}
                            />
                          ),
                        });
                      }}
                    >
                      <HStack>
                        <VStack alignment="leading" spacing={4}>
                          <Text foregroundStyle={ui.ink}>
                            {x.name || (e && name(e)) || x.original_name || x.entity_id}
                          </Text>
                          {caption(
                            x.entity_id +
                              " · " +
                              (x.disabled_by ? "已禁用" : e ? stateText(e, s) : "无状态"),
                          )}
                        </VStack>
                        <Spacer />
                        <Image
                          systemName="chevron.right"
                          font="caption"
                          foregroundStyle={ui.muted}
                        />
                      </HStack>
                    </Button>
                  );
                })}
            </Section>
          </>
        ) : (
          <>
            <Section>
              <TextField title="搜索设备" value={query} onChanged={setQuery} />
              {caption(s.devices.length + " 台设备")}
              {s.registryError ? bad(s.registryError) : null}
            </Section>
            <Section>
              {rows.map((d) => (
                <Button key={d.id} action={() => setSelected(d.id)}>
                  <HStack>
                    <Image systemName="cpu" foregroundStyle={ui.accent} />
                    <VStack alignment="leading" spacing={4}>
                      <Text foregroundStyle={ui.ink}>
                        {String(d.name_by_user || d.name || "未命名设备")}
                      </Text>
                      {caption(
                        [
                          d.manufacturer,
                          d.model,
                          s.areas.find((x) => x.area_id === d.area_id)?.name,
                        ]
                          .filter(Boolean)
                          .join(" · "),
                      )}
                    </VStack>
                    <Spacer />
                    <Image systemName="chevron.right" font="caption" foregroundStyle={ui.muted} />
                  </HStack>
                </Button>
              ))}
            </Section>
          </>
        )}
      </List>
    </NavigationStack>
  );
}
