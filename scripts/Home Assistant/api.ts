import { preferences, activatePreset } from "./preferences";
import { diagnostics } from "./diagnostics";
import { translatedValue } from "./locale";
export type Profile = { base: string; token: string };
export type Entity = {
  entity_id: string;
  state: string;
  attributes: Record<string, any>;
  last_changed?: string;
  last_updated?: string;
};
export type Snapshot = {
  states: Entity[];
  services: Record<string, any>;
  config: any;
  areas: any[];
  devices: any[];
  registry: any[];
  registryError: string;
};
const KEY = "ha.native.profile.v1";
export const DEFAULT = { base: "http://homeassistant.local:8123", token: "" };
export function normalize(v: string) {
  const b = v.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[a-z0-9.\-]+(?::[0-9]{1,5})?$/i.test(b))
    throw Error("请输入完整的 HTTP/HTTPS 地址，不含路径");
  return b;
}
export function profile(): Profile {
  try {
    const p = JSON.parse(Keychain.get(KEY) || "null");
    if (p?.token) {
      const base = normalize(p.base);
      activatePreset(base);
      return { base, token: p.token };
    }
  } catch {}
  activatePreset("");
  return DEFAULT;
}
export function save(p: Profile) {
  if (!Keychain.set(KEY, JSON.stringify(p))) throw Error("钥匙串保存失败");
  activatePreset(p.base);
}
export function clear() {
  Keychain.remove(KEY);
  activatePreset("");
}
export async function request(p: Profile, path: string, method = "GET", body?: any) {
  if (!p.token) throw Error("请先连接 Home Assistant");
  if (!path.startsWith("/") || path.startsWith("//")) throw Error("API 路径无效");
  const opts: any = {
    method,
    headers: { Authorization: "Bearer " + p.token, Accept: "application/json" },
    timeout: 20,
    handleRedirect: async () => null,
  };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const started = Date.now();
  let r: any;
  try {
    r = await fetch(normalize(p.base) + "/api" + path, opts);
  } catch (x) {
    diagnostics.add("api_network_error", Date.now() - started);
    throw x;
  }
  if (!r.ok) {
    diagnostics.add("api_http_error", Date.now() - started, r.status);
    throw Error(
      r.status === 401
        ? "401 · 登录令牌无效"
        : r.status === 403
          ? "403 · 权限不足"
          : "HA 请求失败 · HTTP " + r.status,
    );
  }
  let data: any;
  try {
    const t = await r.text();
    data = t ? JSON.parse(t) : null;
  } catch (x) {
    diagnostics.add("api_parse_error", Date.now() - started, r.status);
    throw x;
  }
  diagnostics.add(
    method === "GET" ? "api_read_ok" : "api_write_ok",
    Date.now() - started,
    r.status,
  );
  return data;
}
export async function wsCommands(
  p: Profile,
  commands: any[],
  factory = (url: string) => new WebSocket(url),
): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let ws: any,
      done = false,
      authed = false,
      remaining = commands.length;
    const results: any[] = [];
    const seen = new Set<number>();
    const finish = (e?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {}
      diagnostics.add(
        e || results.some((x) => !x?.ok) ? "ws_error" : "ws_ok",
        Date.now() - started,
      );
      if (e) reject(e);
      else resolve(results);
    };
    const timer = setTimeout(() => finish(Error("注册表连接超时")), 15000);
    try {
      ws = factory(normalize(p.base).replace(/^http/, "ws") + "/api/websocket");
      ws.onerror = () => finish(Error("WebSocket 连接失败"));
      ws.onclose = () => finish(Error("WebSocket 已断开"));
      ws.onmessage = (raw: any) => {
        if (done) return;
        try {
          if (typeof raw !== "string") throw Error("非文本消息");
          const m = JSON.parse(raw);
          if (m.type === "auth_required") {
            ws.send(JSON.stringify({ type: "auth", access_token: p.token }));
          } else if (m.type === "auth_invalid") {
            finish(Error("WebSocket 认证失败"));
          } else if (m.type === "auth_ok" && !authed) {
            authed = true;
            if (!remaining) {
              finish();
              return;
            }
            commands.forEach((c, i) => ws.send(JSON.stringify({ ...c, id: i + 1 })));
          } else if (
            authed &&
            m.type === "result" &&
            Number.isInteger(m.id) &&
            m.id >= 1 &&
            m.id <= commands.length &&
            !seen.has(m.id)
          ) {
            seen.add(m.id);
            results[m.id - 1] = m.success
              ? { ok: true, value: m.result }
              : { ok: false, error: String(m.error?.message || "权限或接口错误") };
            if (--remaining === 0) finish();
          }
        } catch {
          finish(Error("WebSocket 协议异常"));
        }
      };
    } catch {
      finish(Error("无法建立 WebSocket"));
    }
  });
}
export function isEntity(x: any): x is Entity {
  return (
    !!x &&
    typeof x.entity_id === "string" &&
    /^[a-z0-9_]+\.[a-z0-9_]+$/.test(x.entity_id) &&
    typeof x.state === "string" &&
    !!x.attributes &&
    typeof x.attributes === "object" &&
    !Array.isArray(x.attributes)
  );
}
export async function loadStates(p: Profile): Promise<Entity[]> {
  const r = await request(p, "/states");
  if (
    !Array.isArray(r) ||
    r.some((x) => !isEntity(x)) ||
    new Set(r.map((x) => x.entity_id)).size !== r.length
  )
    throw Error("实体响应格式异常");
  return r;
}
export type Metadata = Pick<
  Snapshot,
  "services" | "config" | "areas" | "devices" | "registry" | "registryError"
>;
export async function loadMetadata(p: Profile): Promise<Metadata> {
  const [services, config] = await Promise.all([request(p, "/services"), request(p, "/config")]);
  if (
    !Array.isArray(services) ||
    services.some(
      (x) => !x || typeof x.domain !== "string" || !x.services || typeof x.services !== "object",
    )
  )
    throw Error("服务列表格式异常");
  let areas: any[] = [],
    devices: any[] = [],
    registry: any[] = [],
    registryError = "";
  try {
    const r = await wsCommands(
      p,
      ["area", "device", "entity"].map((x) => ({ type: "config/" + x + "_registry/list" })),
    );
    const names = ["区域", "设备", "实体"],
      keys = ["area_id", "id", "entity_id"];
    const arrays = names.map((label, i) => {
      const x = r[i];
      if (
        x?.ok &&
        Array.isArray(x.value) &&
        x.value.every((v: any) => v && typeof v[keys[i]] === "string") &&
        new Set(x.value.map((v: any) => v[keys[i]])).size === x.value.length
      )
        return x.value;
      registryError += label + "注册表不可用；";
      return [];
    });
    [areas, devices, registry] = arrays;
  } catch (e: any) {
    registryError = e.message || "注册表不可用";
  }
  return {
    services: Object.fromEntries(services.map((x) => [x.domain, x.services || {}])),
    config,
    areas,
    devices,
    registry,
    registryError,
  };
}
export function applyMetadata(previous: Snapshot, meta: Metadata): Snapshot {
  if (meta.registryError)
    return previous.registryError === meta.registryError
      ? previous
      : { ...previous, registryError: meta.registryError };
  const keys = ["services", "config", "areas", "devices", "registry", "registryError"] as const;
  let changed = false;
  const patch: any = {};
  for (const k of keys) {
    if (previous[k] === meta[k] || JSON.stringify(previous[k]) === JSON.stringify(meta[k]))
      continue;
    patch[k] = meta[k];
    changed = true;
  }
  return changed ? { ...previous, ...patch } : previous;
}
export async function load(
  p: Profile,
  readStates: () => Promise<Entity[]> = () => loadStates(p),
): Promise<Snapshot> {
  const [states, meta] = await Promise.all([readStates(), loadMetadata(p)]);
  return { states, ...meta };
}

export const domain = (e: Entity) => e.entity_id.split(".")[0];
export const name = (e: Entity) => String(e.attributes?.friendly_name || e.entity_id);
export const unavailable = (e: Entity) =>
  e.state === "unavailable" ||
  (e.state === "unknown" &&
    !["button", "input_button", "scene", "notify", "event", "conversation", "tts", "stt"].includes(
      domain(e),
    ));
export const domains: Record<string, [string, string]> = {
  light: ["灯光", "lightbulb.fill"],
  switch: ["开关", "power"],
  climate: ["空调", "thermometer"],
  fan: ["风扇", "fan.fill"],
  cover: ["窗帘", "blinds.horizontal.closed"],
  media_player: ["媒体", "speaker.wave.2.fill"],
  sensor: ["传感器", "gauge.with.needle"],
  binary_sensor: ["二元传感器", "sensor.fill"],
  scene: ["场景", "sparkles"],
  script: ["脚本", "play.rectangle"],
  automation: ["自动化", "gearshape.2"],
  vacuum: ["扫地机器人", "circle.dotted"],
  lock: ["门锁", "lock.fill"],
  alarm_control_panel: ["安防", "shield.fill"],
  weather: ["天气", "cloud.sun.fill"],
  input_boolean: ["辅助开关", "switch.2"],
  input_number: ["数值", "number"],
  number: ["数值", "number"],
  select: ["选项", "list.bullet"],
  input_select: ["辅助选项", "list.bullet"],
  button: ["按钮", "hand.tap"],
  input_button: ["辅助按钮", "hand.tap"],
  humidifier: ["加湿器", "humidity.fill"],
  water_heater: ["热水器", "thermometer"],
  camera: ["摄像头", "video.fill"],
  person: ["人员", "person.fill"],
  device_tracker: ["追踪器", "location.fill"],
};
export const primary = [
  "light",
  "switch",
  "climate",
  "fan",
  "cover",
  "media_player",
  "vacuum",
  "lock",
  "alarm_control_panel",
  "humidifier",
  "water_heater",
  "scene",
  "script",
  "automation",
  "button",
  "input_button",
  "input_boolean",
  "number",
  "input_number",
  "select",
  "input_select",
];
export const kind = (e: Entity) => domains[domain(e)] || [domain(e), "square.grid.2x2"];
const labels: Record<string, string> = {
  on: "开启",
  off: "关闭",
  unavailable: "不可用",
  unknown: "未知",
  open: "打开",
  closed: "关闭",
  opening: "打开中",
  closing: "关闭中",
  locked: "已锁定",
  unlocked: "已解锁",
  playing: "播放中",
  paused: "暂停",
  idle: "待机",
  standby: "待机",
  heat: "制热",
  cool: "制冷",
  dry: "除湿",
  fan_only: "送风",
  auto: "自动",
  heat_cool: "冷暖自动",
  home: "在家",
  not_home: "离家",
  docked: "已回充",
  cleaning: "清扫中",
  armed_home: "在家布防",
  armed_away: "离家布防",
  disarmed: "已撤防",
};
export function localizedValue(s: Snapshot | undefined, e: Entity, value: string) {
  if (!s) return undefined;
  const r = registryFor(s, e.entity_id);
  return translatedValue(
    String(r?.platform || ""),
    String(r?.translation_key || ""),
    domain(e),
    value,
  );
}
export const stateText = (e: Entity, s?: Snapshot) =>
  (e.state === "unknown" &&
  ["button", "input_button", "scene", "notify", "event", "conversation", "tts", "stt"].includes(
    domain(e),
  )
    ? "无状态"
    : localizedValue(s, e, e.state) || labels[e.state] || e.state) +
  (e.attributes?.unit_of_measurement ? " " + e.attributes.unit_of_measurement : "");
// Snapshot collections are immutable: rebuild indexes only when their array identity changes.
const registryIndexes = new WeakMap<any[], Map<string, any>>(),
  deviceIndexes = new WeakMap<any[], Map<string, any>>(),
  areaIndexes = new WeakMap<any[], Map<string, any>>(),
  stateIndexes = new WeakMap<Entity[], Map<string, Entity>>();
function indexed<T>(
  rows: T[] | undefined,
  key: string,
  cache: WeakMap<T[], Map<string, T>>,
  id?: string,
): T | undefined {
  if (!Array.isArray(rows) || !id) return undefined;
  let map = cache.get(rows);
  if (!map) {
    map = new Map();
    for (const row of rows) {
      const k = (row as any)?.[key];
      if (typeof k === "string" && !map.has(k)) map.set(k, row);
    }
    cache.set(rows, map);
  }
  return map.get(id);
}
export const registryFor = (s: Snapshot, id: string) =>
  indexed(s.registry, "entity_id", registryIndexes, id);
export const deviceFor = (s: Snapshot, id?: string) => indexed(s.devices, "id", deviceIndexes, id);
export const areaFor = (s: Snapshot, id?: string) => indexed(s.areas, "area_id", areaIndexes, id);
export const stateFor = (s: Snapshot, id: string) =>
  indexed(s.states, "entity_id", stateIndexes, id);
export function areaID(s: Snapshot, e: Entity) {
  const r = registryFor(s, e.entity_id);
  return r?.area_id || deviceFor(s, r?.device_id)?.area_id || "";
}
export function visible(s: Snapshot, e: Entity) {
  const r = registryFor(s, e.entity_id);
  return !r?.hidden_by && !r?.disabled_by;
}
export function homeVisible(s: Snapshot, e: Entity) {
  const r = registryFor(s, e.entity_id);
  return (
    primary.includes(domain(e)) &&
    !r?.entity_category &&
    !["button", "input_button", "number", "input_number", "select", "input_select"].includes(
      domain(e),
    )
  );
}
export function supported(s: Snapshot, e: Entity, service: string) {
  return Object.prototype.hasOwnProperty.call(s.services[domain(e)] || {}, service);
}
export function sameControlTarget(before: any, after: any, id: string) {
  return (
    !!before === !!after &&
    (!after ||
      (after.entity_id === id &&
        typeof after.platform === "string" &&
        Object.prototype.hasOwnProperty.call(after, "device_id") &&
        Object.prototype.hasOwnProperty.call(after, "disabled_by") &&
        ["device_id", "platform", "disabled_by"].every(
          (k) => (before?.[k] ?? null) === (after[k] ?? null),
        )))
  );
}
export async function freshControlSnapshot(
  p: Profile,
  s: Snapshot,
  e: Entity,
  command = wsCommands,
): Promise<Snapshot> {
  if (s.registryError) throw Error("注册表不可用，请刷新连接");
  const before = registryFor(s, e.entity_id);
  if (before) {
    const r = (
      await command(p, [{ type: "config/entity_registry/get", entity_id: e.entity_id }])
    )[0];
    if (!r?.ok || !sameControlTarget(before, r.value, e.entity_id))
      throw Error("无法核实设备注册信息，请返回刷新");
    return patchRegistry(s, "entity", r.value);
  }
  // Unregistered entities must be verified against the authoritative list.
  const r = (await command(p, [{ type: "config/entity_registry/list" }]))[0];
  if (
    !r?.ok ||
    !Array.isArray(r.value) ||
    r.value.some((x: any) => !x || typeof x.entity_id !== "string") ||
    new Set(r.value.map((x: any) => x.entity_id)).size !== r.value.length
  )
    throw Error("无法核实实体注册表，控制已暂停");
  if (r.value.some((x: any) => x.entity_id === e.entity_id))
    throw Error("设备注册信息已变化，请返回刷新");
  return { ...s, registry: r.value, registryError: "" };
}

export function controlAllowed(s: Snapshot, e: Entity) {
  return !s.registryError && !registryFor(s, e.entity_id)?.disabled_by;
}
export type Action = { service: string; label: string; data?: any; confirm?: boolean };
export function actions(s: Snapshot, e: Entity): Action[] {
  const d = domain(e),
    a = e.attributes || {},
    f = Number(a.supported_features || 0),
    out: Action[] = [];
  const midea = registryFor(s, e.entity_id)?.platform === "midea_auto_cloud";
  const add = (service: string, label: string, data?: any, confirm = false) => {
    if (supported(s, e, service)) out.push({ service, label, data, confirm: confirm || midea });
  };
  if (unavailable(e) || !controlAllowed(s, e)) return out;
  if (
    ["light", "switch", "fan", "input_boolean", "automation", "humidifier"].includes(d) &&
    ["on", "off"].includes(e.state)
  ) {
    add(e.state === "on" ? "turn_off" : "turn_on", e.state === "on" ? "关闭" : "开启");
  }
  if (d === "climate" || d === "water_heater") {
    if (d === "climate" && e.state === "off" && f & 256) add("turn_on", "开启");
    if (d === "climate" && e.state !== "off" && f & 128) add("turn_off", "关闭");
    if (d === "climate" && Array.isArray(a.hvac_modes))
      for (const v of a.hvac_modes) add("set_hvac_mode", labels[v] || v, { hvac_mode: v });
    if (d === "water_heater" && Array.isArray(a.operation_list))
      for (const v of a.operation_list)
        add("set_operation_mode", labels[v] || v, { operation_mode: v });
  }
  if (d === "fan" && f & 2 && typeof a.oscillating === "boolean")
    add("oscillate", a.oscillating ? "停止摇头" : "开启摇头", { oscillating: !a.oscillating });
  if (d === "cover") {
    if (f & 1) add("open_cover", "打开");
    if (f & 2) add("close_cover", "关闭");
    if (f & 8) add("stop_cover", "停止");
  }
  if (d === "media_player") {
    if (f & 128) add("turn_on", "开机");
    if (f & 256) add("turn_off", "关机");
    if (f & 16384) add("media_play", "播放");
    if (f & 1) add("media_pause", "暂停");
    if (f & 4096) add("media_stop", "停止");
    if (f & 16) add("media_previous_track", "上一首");
    if (f & 32) add("media_next_track", "下一首");
    if (f & 8 && typeof a.is_volume_muted === "boolean")
      add("volume_mute", a.is_volume_muted ? "取消静音" : "静音", {
        is_volume_muted: !a.is_volume_muted,
      });
  }
  if (d === "vacuum") {
    if (f & 8192) add("start", "开始清扫");
    if (f & 4) add("pause", "暂停");
    if (f & 8) add("stop", "停止");
    if (f & 16) add("return_to_base", "回充");
  }
  if (d === "scene") add("turn_on", "激活场景", undefined, true);
  if (d === "script")
    add(
      e.state === "on" ? "turn_off" : "turn_on",
      e.state === "on" ? "停止脚本" : "运行脚本",
      undefined,
      true,
    );
  if (d === "automation") add("trigger", "立即执行", undefined, true);
  if (["button", "input_button"].includes(d)) add("press", "执行", undefined, true);
  if (d === "lock") {
    if (!["locked", "unlocked"].includes(e.state)) return out;
    add(
      e.state === "locked" ? "unlock" : "lock",
      e.state === "locked" ? "解锁" : "上锁",
      undefined,
      true,
    );
  }
  if (["select", "input_select"].includes(d) && Array.isArray(a.options))
    for (const v of a.options)
      add("select_option", localizedValue(s, e, String(v)) || String(v), { option: v });
  if (d === "fan" && f & 8 && Array.isArray(a.preset_modes))
    for (const v of a.preset_modes) add("set_preset_mode", String(v), { preset_mode: v });
  if (d === "climate" && f & 8 && Array.isArray(a.fan_modes))
    for (const v of a.fan_modes) add("set_fan_mode", "风速 " + v, { fan_mode: v });
  if (d === "media_player" && Array.isArray(a.source_list) && f & 2048)
    for (const v of a.source_list) add("select_source", "来源 " + v, { source: v });
  return out;
}
export type Range = {
  label: string;
  service: string;
  field: string;
  min: number;
  max: number;
  step: number;
  value: number;
  scale?: number;
  unit?: string;
};
const numeric = (v: any): number => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
export function rangePayload(r: Range, v: number) {
  if (!Number.isFinite(v) || v < r.min - 1e-8 || v > r.max + 1e-8) throw Error("参数超出范围");
  if (
    !Number.isFinite(r.step) ||
    r.step <= 0 ||
    !Number.isFinite(r.min) ||
    !Number.isFinite(r.max) ||
    !Number.isFinite(r.scale ?? 1)
  )
    throw Error("参数范围异常");
  const n = (v - r.min) / r.step;
  if (Math.abs(n - Math.round(n)) > 1e-6 && Math.abs(v - r.max) > 1e-8)
    throw Error("参数不符合设备步长");
  return { [r.field]: Number((v * (r.scale ?? 1)).toFixed(8)) };
}
export function ranges(s: Snapshot, e: Entity): Range[] {
  const a = e.attributes || {},
    d = domain(e),
    f = Number(a.supported_features || 0),
    out: Range[] = [];
  const add = (r: Range) => {
    if (
      supported(s, e, r.service) &&
      [r.min, r.max, r.step, r.value].every(Number.isFinite) &&
      r.max > r.min &&
      r.step > 0
    ) {
      r.value = Math.min(r.max, Math.max(r.min, r.value));
      out.push(r);
    }
  };
  if (unavailable(e) || !controlAllowed(s, e)) return out;
  if (
    d === "light" &&
    Array.isArray(a.supported_color_modes) &&
    a.supported_color_modes.some((x: string) => !["onoff", "unknown"].includes(x))
  )
    add({
      label: "亮度",
      service: "turn_on",
      field: "brightness_pct",
      min: 1,
      max: 100,
      step: 1,
      value: Math.round((numeric(a.brightness) * 100) / 255),
      unit: "%",
    });
  if (d === "light" && a.supported_color_modes?.includes("color_temp"))
    add({
      label: "色温",
      service: "turn_on",
      field: "color_temp_kelvin",
      min: numeric(a.min_color_temp_kelvin),
      max: numeric(a.max_color_temp_kelvin),
      step: 1,
      value: numeric(a.color_temp_kelvin),
      unit: "K",
    });
  if (
    ["climate", "water_heater"].includes(d) &&
    Number.isFinite(a.temperature) &&
    (d !== "climate" || !!(f & 1))
  )
    add({
      label: "目标温度",
      service: "set_temperature",
      field: "temperature",
      min: numeric(a.min_temp),
      max: numeric(a.max_temp),
      step: Number(a.target_temp_step || 0.5),
      value: a.temperature,
      unit: "°",
    });
  if (d === "fan" && f & 1)
    add({
      label: "风速",
      service: "set_percentage",
      field: "percentage",
      min: 0,
      max: 100,
      step: Number(a.percentage_step || 1),
      value: numeric(a.percentage),
      unit: "%",
    });
  if (d === "cover" && f & 4)
    add({
      label: "开合比例",
      service: "set_cover_position",
      field: "position",
      min: 0,
      max: 100,
      step: 1,
      value: numeric(a.current_position),
      unit: "%",
    });
  if (d === "media_player" && f & 4)
    add({
      label: "音量",
      service: "volume_set",
      field: "volume_level",
      min: 0,
      max: 100,
      step: 1,
      value: Math.round(numeric(a.volume_level) * 100),
      scale: 0.01,
      unit: "%",
    });
  if (d === "number" || d === "input_number")
    add({
      label: "数值",
      service: "set_value",
      field: "value",
      min: numeric(a.min),
      max: numeric(a.max),
      step: Number(a.step || 1),
      value: e.state.trim() ? Number(e.state) : NaN,
      unit: a.unit_of_measurement,
    });
  if (d === "humidifier")
    add({
      label: "目标湿度",
      service: "set_humidity",
      field: "humidity",
      min: numeric(a.min_humidity),
      max: numeric(a.max_humidity),
      step: 1,
      value: numeric(a.humidity),
      unit: "%",
    });
  return out;
}
export async function invoke(p: Profile, s: Snapshot, e: Entity, service: string, data: any = {}) {
  if (
    unavailable(e) ||
    !controlAllowed(s, e) ||
    !supported(s, e, service) ||
    !/^[-a-z0-9_]+\.[-a-z0-9_]+$/.test(e.entity_id) ||
    !/^[-a-z0-9_]+$/.test(service)
  )
    throw Error("操作不受支持");
  return request(p, "/services/" + domain(e) + "/" + service, "POST", {
    ...data,
    entity_id: e.entity_id,
  });
}
export async function updateRegistry(
  p: Profile,
  type: "entity" | "device",
  id: string,
  fields: any,
  baseline: any,
) {
  const nameKey = type === "entity" ? "name" : "name_by_user",
    idKey = type === "entity" ? "entity_id" : "id";
  const allowed = Object.fromEntries(
    Object.entries(fields).filter(([k]) =>
      ["area_id", nameKey, ...(type === "entity" ? ["disabled_by", "hidden_by"] : [])].includes(k),
    ),
  );
  const results = await wsCommands(p, [
    { type: "config/" + type + "_registry/list" },
    { type: "config/area_registry/list" },
  ]);
  const current =
    results[0]?.ok && Array.isArray(results[0].value)
      ? results[0].value.find((x: any) => x[idKey] === id)
      : null;
  if (!current) throw Error("无法核实当前注册表，请返回并刷新");
  if (type === "entity") {
    for (const k of ["disabled_by", "hidden_by"]) {
      if (
        Object.prototype.hasOwnProperty.call(allowed, k) &&
        (![null, "user"].includes(allowed[k] as any) ||
          ![null, "user"].includes(current[k] ?? null))
      )
        throw Error("不能修改非用户设置的实体状态");
    }
  }
  for (const k of Object.keys(allowed)) {
    if ((current[k] ?? null) !== (baseline[k] ?? null))
      throw Error("服务器配置已变化，请返回刷新后重试");
  }
  if (
    allowed.area_id &&
    (!results[1]?.ok ||
      !Array.isArray(results[1].value) ||
      !results[1].value.some((x: any) => x.area_id === allowed.area_id))
  )
    throw Error("目标区域不可用");
  const result = (
    await wsCommands(p, [
      {
        type: "config/" + type + "_registry/update",
        ...(type === "entity" ? { entity_id: id } : { device_id: id }),
        ...allowed,
      },
    ])
  )[0];
  if (!result?.ok) throw Error(result?.error || "保存失败");
  const verify = (await wsCommands(p, [{ type: "config/" + type + "_registry/list" }]))[0];
  const after =
    verify?.ok && Array.isArray(verify.value)
      ? verify.value.find((x: any) => x[idKey] === id)
      : null;
  if (!after || Object.keys(allowed).some((k) => (after[k] ?? null) !== (allowed[k] ?? null)))
    throw Error("HA 已接受更新，但配置未核实；请返回刷新，不要重复提交");
  return after;
}
export function favorites(p: Profile): string[] {
  try {
    return preferences.read(p.base).favorites;
  } catch {
    return [];
  }
}
export function saveFavorites(p: Profile, ids: string[]) {
  preferences.patch(p.base, { favorites: ids });
}

export function patchRegistry(s: Snapshot, type: "entity" | "device", record: any): Snapshot {
  const key = type === "entity" ? "registry" : "devices",
    id = type === "entity" ? "entity_id" : "id";
  if (!record || typeof record[id] !== "string" || !s[key].some((x) => x[id] === record[id]))
    return s;
  return { ...s, [key]: s[key].map((x) => (x[id] === record[id] ? record : x)) };
}
