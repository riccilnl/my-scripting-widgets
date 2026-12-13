import { currentPreset } from "./preferences";
import {
  Entity,
  Snapshot,
  areaID,
  domain,
  name,
  unavailable,
  stateText,
  actions,
  Action,
  registryFor,
  deviceFor,
  areaFor,
  localizedValue,
} from "./api";
import { daily, classify, DisplayPrefs } from "./visibility";
export type Metric = { entity: Entity; label: string };
const groups = [
  { id: "lighting", title: "灯光", icon: "lightbulb.fill" },
  { id: "climate", title: "空调与环境控制", icon: "thermometer" },
  { id: "media", title: "影音", icon: "speaker.wave.2.fill" },
  { id: "cleaning", title: "清洁", icon: "sparkles" },
  { id: "appliances", title: "家用电器", icon: "powerplug.fill" },
  { id: "other", title: "其他控制", icon: "square.grid.2x2" },
];

const outdoorIds = {
  temperature: "sensor.wo_de_jia_wen_du",
  feels: "sensor.wo_de_jia_gan_jue_wen_du",
  humidity: "sensor.wo_de_jia_shi_du",
  rain: "sensor.wo_de_jia_yu_liang",
};
export function deviceName(s: Snapshot, e: Entity) {
  const r = registryFor(s, e.entity_id),
    d = deviceFor(s, r?.device_id);
  const label = String(r?.name || "").trim();
  return String(
    label && !/^(灯|开关|音箱|空调|电视|按钮|light|switch)$/i.test(label)
      ? label
      : currentPreset().aliases[e.entity_id] || d?.name_by_user || d?.name || label || name(e),
  ).trim();
}
export function deviceClass(s: Snapshot, e: Entity) {
  return String(e.attributes?.device_class || registryFor(s, e.entity_id)?.device_class || "");
}
export function metricNumber(e?: Entity) {
  if (!e || unavailable(e) || !e.state.trim()) return null;
  const n = Number(e.state);
  return Number.isFinite(n) ? n : null;
}
export function metricValue(e?: Entity) {
  const n = metricNumber(e);
  return n === null
    ? "—"
    : String(Math.round(n * 100) / 100) +
        (e?.attributes?.unit_of_measurement ? " " + e.attributes.unit_of_measurement : "");
}
export function applianceGroups(s: Snapshot, rows: Entity[]) {
  const grouped = new Map<string, Entity[]>();
  for (const e of rows) {
    const r = registryFor(s, e.entity_id);
    if (r?.platform !== "midea_auto_cloud" || !r.device_id) continue;
    const entries = grouped.get(r.device_id) || [];
    entries.push(e);
    grouped.set(r.device_id, entries);
  }
  return [...grouped]
    .map(([id, items]) => {
      const dev = deviceFor(s, id),
        title = String(dev?.name_by_user || dev?.name || "家电"),
        find = (suffix: string) => items.find((e) => e.entity_id.endsWith("_" + suffix));
      const connection = items.find((e) => deviceClass(s, e) === "connectivity"),
        status =
          find("yun_xing_zhuang_tai") || find("gong_zuo_zhuang_tai") || find("gong_zuo_jie_duan"),
        program = find("cheng_xu") || find("yun_xing_mo_shi"),
        remaining = find("sheng_yu_shi_jian"),
        power = find("dian_yuan"),
        start = find("qi_ting"),
        door = find("xi_yi_ji_men_zhuang_tai") || find("men_zhuang_tai");
      const available =
          connection?.state === "off"
            ? false
            : items.some((e) => e !== connection && !unavailable(e)) || connection?.state === "on",
        offline = !available;
      const areaId = String(dev?.area_id || areaID(s, status || power || items[0]) || ""),
        area = areaFor(s, areaId)?.name || "未分配区域";
      return {
        id,
        title,
        areaId,
        area,
        items,
        connection,
        status,
        program,
        remaining,
        power,
        start,
        door,
        offline,
        icon: items.some((e) => e.entity_id.includes("gun_tong_xi_yi_ji"))
          ? "washer.fill"
          : items.some((e) => e.entity_id.includes("dian_fan_bao"))
            ? "cooktop.fill"
            : "powerplug.fill",
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}
export function applianceValue(e?: Entity, s?: Snapshot) {
  if (!e || unavailable(e)) return "—";
  const labels: Record<string, string> = {
    single_dehytration: "单脱水",
    cold_water: "冷水",
    standby: "待机",
  };
  return localizedValue(s, e, e.state) || labels[e.state] || stateText(e, s);
}
// Associate telemetry only with an unambiguous control on the same registered device and area.
// Room sensors remain independent; shared multi-channel device telemetry is never attributed to one channel.
export function associateControlMetrics(
  s: Snapshot,
  controls: Entity[],
  metrics: Metric[],
): Record<string, Metric[]> {
  const owners = new Map<string, Entity[]>(),
    result: Record<string, Metric[]> = {};
  if (s.registryError) return result;
  for (const e of controls) {
    const id = registryFor(s, e.entity_id)?.device_id;
    if (!id) continue;
    const rows = owners.get(id) || [];
    rows.push(e);
    owners.set(id, rows);
  }
  for (const m of metrics) {
    const id = registryFor(s, m.entity.entity_id)?.device_id,
      group = id ? owners.get(id) : undefined;
    if (group?.length !== 1 || areaID(s, group[0]) !== areaID(s, m.entity)) continue;
    const key = group[0].entity_id;
    (result[key] || (result[key] = [])).push(m);
  }
  return result;
}
export function deviceAttributeMetrics(s: Snapshot, e: Entity): { label: string; value: string }[] {
  if (unavailable(e)) return [];
  const a = e.attributes || {},
    d = domain(e),
    out: { label: string; value: string }[] = [];
  const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  if (
    d === "light" &&
    e.state === "on" &&
    number(a.brightness) &&
    a.brightness >= 0 &&
    a.brightness <= 255
  )
    out.push({ label: "亮度", value: Math.round((a.brightness / 255) * 100) + "%" });
  if (d === "climate") {
    const unit = String(a.temperature_unit || s.config?.unit_system?.temperature || "");
    if (number(a.current_temperature))
      out.push({ label: "室温", value: String(a.current_temperature) + (unit ? " " + unit : "") });
    if (e.state !== "off" && number(a.temperature))
      out.push({ label: "设定温度", value: String(a.temperature) + (unit ? " " + unit : "") });
  }
  if (
    d === "media_player" &&
    e.state !== "off" &&
    number(a.volume_level) &&
    a.volume_level >= 0 &&
    a.volume_level <= 1
  )
    out.push({ label: "音量", value: Math.round(a.volume_level * 100) + "%" });
  if (
    d === "fan" &&
    e.state === "on" &&
    number(a.percentage) &&
    a.percentage >= 0 &&
    a.percentage <= 100
  )
    out.push({ label: "风速", value: Math.round(a.percentage) + "%" });
  return out;
}
export function controlMetricText(s: Snapshot, e: Entity) {
  if (unavailable(e)) return "—";
  if (domain(e) === "binary_sensor")
    return e.state === "on" ? "已触发" : e.state === "off" ? "未触发" : stateText(e, s);
  return metricNumber(e) !== null ? metricValue(e) : stateText(e, s);
}
export function dashboardModel(s: Snapshot, prefs: DisplayPrefs = {}, stars: string[] = []) {
  const allRows = s.states.filter((e) => daily(s, e, prefs, stars)),
    appliances = applianceGroups(s, allRows),
    applianceIds = new Set(appliances.flatMap((a) => a.items.map((e) => e.entity_id))),
    rows = allRows.filter((e) => !applianceIds.has(e.entity_id)),
    find = (id: string) => rows.find((e) => e.entity_id === id);
  const weather =
    find("weather.colorweather") && !unavailable(find("weather.colorweather")!)
      ? find("weather.colorweather")
      : rows.find((e) => domain(e) === "weather" && !unavailable(e)) ||
        rows.find((e) => domain(e) === "weather");
  const outdoor = Object.fromEntries(
    Object.entries(outdoorIds).map(([k, id]) => [k, find(id)]),
  ) as Record<string, Entity | undefined>;
  const outsideSet = new Set(Object.values(outdoorIds));
  const env = rows.filter(
    (e) =>
      domain(e) === "sensor" &&
      !outsideSet.has(e.entity_id) &&
      ["temperature", "humidity"].includes(deviceClass(s, e)) &&
      s.areas.some((a) => a.area_id === areaID(s, e)),
  );
  const environment = s.areas
    .map((a) => ({
      id: a.area_id,
      title: a.name,
      metrics: env
        .filter((e) => areaID(s, e) === a.area_id)
        .sort(
          (a, b) =>
            Number(deviceClass(s, a) === "humidity") - Number(deviceClass(s, b) === "humidity"),
        )
        .map((e) => ({ entity: e, label: deviceClass(s, e) === "temperature" ? "温度" : "湿度" })),
    }))
    .filter((a) => a.metrics.length);
  const main = rows.filter((e) => classify(s, e).kind === "main"),
    classifyGroup = (e: Entity) => {
      const d = domain(e);
      if (d === "light" || (d === "switch" && /(灯|light)/i.test(name(e)))) return "lighting";
      if (["climate", "fan", "humidifier", "water_heater"].includes(d)) return "climate";
      if (d === "media_player") return "media";
      if (d === "vacuum") return "cleaning";
      if (d === "switch") return "appliances";
      return "other";
    };
  const controlGroups = groups
    .map((g) => ({
      ...g,
      items: main
        .filter((e) => classifyGroup(e) === g.id)
        .sort(
          (a, b) =>
            Number(stars.includes(b.entity_id)) - Number(stars.includes(a.entity_id)) ||
            deviceName(s, a).localeCompare(deviceName(s, b)) ||
            a.entity_id.localeCompare(b.entity_id),
        ),
    }))
    .filter((g) => g.items.length);
  const power = rows
    .filter((e) => domain(e) === "sensor" && ["power", "energy"].includes(deviceClass(s, e)))
    .map((e) => ({
      entity: e,
      label: deviceName(s, e) + " · " + (deviceClass(s, e) === "power" ? "功率" : "累计电量"),
    }));
  const battery = rows
    .filter((e) => domain(e) === "sensor" && deviceClass(s, e) === "battery")
    .map((e) => ({ entity: e, label: deviceName(s, e) }));
  const alarms = rows.filter(
    (e) =>
      domain(e) === "binary_sensor" &&
      (/overheat_alarm|low_battery/.test(e.entity_id) ||
        ["problem", "safety", "smoke", "carbon_monoxide", "gas", "moisture"].includes(
          deviceClass(s, e),
        )),
  );
  const controlMetrics = associateControlMetrics(s, main, [
    ...power
      .slice()
      .sort(
        (a, b) =>
          Number(deviceClass(s, b.entity) === "power") -
          Number(deviceClass(s, a.entity) === "power"),
      )
      .map((x) => ({ entity: x.entity, label: metricLabel(s, x.entity) })),
    ...battery.map((x) => ({ entity: x.entity, label: "电量" })),
    ...rows
      .filter((e) => domain(e) === "sensor" && deviceClass(s, e) === "illuminance")
      .map((e) => ({ entity: e, label: "环境照度" })),
    ...alarms.map((e) => ({
      entity: e,
      label: e.entity_id.includes("overheat") ? "温度告警" : "告警",
    })),
  ]);
  const alerts = alarms.filter((e) => e.state === "on"),
    alarmUnknown = alarms.filter(unavailable),
    lowBattery = battery.filter((x) => {
      const n = metricNumber(x.entity);
      return n !== null && n <= 20;
    });
  const used = new Set([
    weather?.entity_id,
    ...Object.values(outdoor).map((e) => e?.entity_id),
    ...environment.flatMap((a) => a.metrics.map((x) => x.entity.entity_id)),
    ...main.map((e) => e.entity_id),
    ...power.map((x) => x.entity.entity_id),
    ...battery.map((x) => x.entity.entity_id),
    ...alarms.map((e) => e.entity_id),
  ]);
  const pinned = rows.filter(
    (e) => !used.has(e.entity_id) && (prefs[e.entity_id] === "show" || stars.includes(e.entity_id)),
  );
  const otherMetrics = rows.filter(
    (e) => !used.has(e.entity_id) && !pinned.includes(e) && classify(s, e).kind === "sensor",
  );
  return {
    weather,
    outdoor,
    environment,
    controlGroups,
    controlMetrics,
    power,
    battery,
    alarms,
    alerts,
    alarmUnknown,
    lowBattery,
    offline: main.filter(unavailable),
    main,
    pinned,
    otherMetrics,
    appliances,
    covered:
      applianceIds.size +
      rows.filter((e) => used.has(e.entity_id) || pinned.includes(e) || otherMetrics.includes(e))
        .length,
  };
}

export function fullWidthAppliance(a: ReturnType<typeof applianceGroups>[number]) {
  return a.icon === "washer.fill";
}
export function fullWidthControl(s: Snapshot, e: Entity) {
  const d = deviceFor(s, registryFor(s, e.entity_id)?.device_id);
  return (
    domain(e) === "water_heater" ||
    (domain(e) === "switch" && !!d && [d.name_by_user, d.name].includes("热水器"))
  );
}
export function cardRows<T extends { fullWidth?: boolean }>(cards: T[]): T[][] {
  const rows: T[][] = [];
  let pending: T[] = [];
  for (const card of cards) {
    if (card.fullWidth) {
      if (pending.length) rows.push(pending);
      pending = [];
      rows.push([card]);
    } else {
      pending.push(card);
      if (pending.length === 2) {
        rows.push(pending);
        pending = [];
      }
    }
  }
  if (pending.length) rows.push(pending);
  return rows;
}
function environmentBatteries(
  s: Snapshot,
  environment: Metric[],
  battery: Metric[],
  attached: Set<string>,
  area: string,
): Metric[] {
  if (s.registryError) return [];
  const kinds = new Map<string, Set<string>>();
  for (const x of environment) {
    const id = registryFor(s, x.entity.entity_id)?.device_id;
    if (!id || !deviceFor(s, id) || areaID(s, x.entity) !== area) continue;
    const set = kinds.get(id) || new Set<string>();
    set.add(deviceClass(s, x.entity));
    kinds.set(id, set);
  }
  return battery.filter((x) => {
    const id = registryFor(s, x.entity.entity_id)?.device_id,
      k = id ? kinds.get(id) : undefined;
    return (
      !!k?.has("temperature") &&
      k.has("humidity") &&
      areaID(s, x.entity) === area &&
      !attached.has(x.entity.entity_id)
    );
  });
}
export function dashboardPresentation(
  s: Snapshot,
  m: ReturnType<typeof dashboardModel>,
  stars: string[] = [],
) {
  const attached = new Set(
    Object.values(m.controlMetrics).flatMap((rows) => rows.map((x) => x.entity.entity_id)),
  );
  const ids = new Set(s.areas.map((a) => a.area_id)),
    normalize = (id: string) => (ids.has(id) ? id : ""),
    rooms = [
      ...s.areas.map((a) => ({ id: a.area_id, title: a.name })),
      { id: "", title: "未分配区域" },
    ]
      .map((room) => {
        const belongs = (e: Entity) => normalize(areaID(s, e)) === room.id;
        const controls = m.controlGroups
          .flatMap((g) => g.items)
          .filter(belongs)
          .sort(
            (a, b) => Number(stars.includes(b.entity_id)) - Number(stars.includes(a.entity_id)),
          );
        const appliances = m.appliances.filter((a) => normalize(a.areaId) === room.id),
          environment = m.environment.find((a) => a.id === room.id)?.metrics || [],
          power = m.power.filter((x) => belongs(x.entity) && !attached.has(x.entity.entity_id)),
          environmentBattery = environmentBatteries(s, environment, m.battery, attached, room.id),
          battery = m.battery.filter(
            (x) =>
              belongs(x.entity) &&
              !attached.has(x.entity.entity_id) &&
              !environmentBattery.some((b) => b.entity.entity_id === x.entity.entity_id),
          ),
          pinned = m.pinned.filter((e) => belongs(e) && !attached.has(e.entity_id)),
          other = m.otherMetrics.filter((e) => belongs(e) && !attached.has(e.entity_id)),
          alarms = m.alarms.filter((e) => belongs(e) && !attached.has(e.entity_id));
        const controlMetrics = Object.fromEntries(
          controls.map((e) => [e.entity_id, m.controlMetrics[e.entity_id] || []]),
        );
        return {
          ...room,
          controls,
          controlMetrics,
          appliances,
          environment,
          environmentBattery,
          power,
          battery,
          pinned,
          other,
          alarms,
          offline: controls.filter(unavailable).length + appliances.filter((a) => a.offline).length,
        };
      })
      .filter(
        (r) =>
          r.controls.length +
          r.appliances.length +
          r.environment.length +
          r.power.length +
          r.battery.length +
          r.pinned.length +
          r.other.length +
          r.alarms.length,
      );
  return { rooms };
}

export function controlActive(e: Entity) {
  if (unavailable(e)) return false;
  const d = domain(e);
  return (
    (["light", "switch", "fan", "humidifier", "input_boolean"].includes(d) && e.state === "on") ||
    (d === "climate" &&
      ["heat", "cool", "heat_cool", "auto", "dry", "fan_only"].includes(e.state)) ||
    (d === "media_player" && e.state === "playing") ||
    (d === "vacuum" && e.state === "cleaning")
  );
}
export function quickAction(s: Snapshot, e: Entity): Action | undefined {
  if (unavailable(e)) return;
  const d = domain(e),
    power = ["light", "switch", "fan", "humidifier", "input_boolean", "climate"].includes(d);
  const wanted = power
    ? e.state === "off"
      ? "turn_on"
      : controlActive(e)
        ? "turn_off"
        : ""
    : d === "media_player" && ["playing", "paused", "idle", "standby"].includes(e.state)
      ? e.state === "playing"
        ? "media_pause"
        : "media_play"
      : "";
  return actions(s, e).find((a) => !!wanted && a.service === wanted && !a.confirm && !a.data);
}
export function controlSymbol(s: Snapshot, e: Entity) {
  const d = domain(e),
    label = deviceName(s, e) + " " + name(e);
  if (d === "light" || (d === "switch" && /(灯|light|lamp)/i.test(label))) return "lightbulb.fill";
  if (d === "switch" && /饮水机|净水器|water dispenser|water purifier/i.test(label))
    return "drop.fill";
  if (d === "switch" && /热水器|water heater/i.test(label)) return "thermometer";
  if (d === "media_player" && /电视|电视机|\bTV\b/i.test(label)) return "tv.fill";
  if (d === "climate") return "air.conditioner.horizontal.fill";
  if (d === "vacuum") return "circle.dotted.circle";
  return undefined;
}
export function controlToneDomain(s: Snapshot, e: Entity) {
  return controlSymbol(s, e) === "lightbulb.fill" ? "light" : domain(e);
}
export function summaryCounts(m: ReturnType<typeof dashboardModel>) {
  const total = m.main.length + m.appliances.length,
    offline = m.offline.length + m.appliances.filter((a) => a.offline).length,
    active =
      m.main.filter(controlActive).length +
      m.appliances.filter((a) => !a.offline && a.power?.state === "on").length;
  return { total, offline, available: total - offline, active };
}
export function roomCounts(
  r: ReturnType<typeof dashboardPresentation>["rooms"][number] | undefined,
) {
  if (!r) return { total: 0, offline: 0, active: 0 };
  return {
    total: r.controls.length + r.appliances.length,
    offline: r.offline,
    active:
      r.controls.filter(controlActive).length +
      r.appliances.filter((a) => !a.offline && a.power?.state === "on").length,
  };
}
export function applianceIdle(a: ReturnType<typeof applianceGroups>[number]) {
  return (
    !a.offline &&
    !!a.status &&
    [
      "idle",
      "standby",
      "off",
      "stop",
      "stopped",
      "finished",
      "complete",
      "completed",
      "空闲",
      "待机",
      "停止",
      "完成",
      "结束",
    ].includes(a.status.state.toLowerCase())
  );
}
export function metricLabel(s: Snapshot, e: Entity) {
  const dc = deviceClass(s, e),
    labels: Record<string, string> = {
      illuminance: "照度",
      temperature: "温度",
      humidity: "湿度",
      battery: "电量",
      power: "功率",
      energy: "累计电量",
      signal_strength: "信号",
      voltage: "电压",
      current: "电流",
      duration: "时长",
    };
  return labels[dc] || name(e);
}

export type HomeFilter = "all" | "active" | "offline";
type Room = ReturnType<typeof dashboardPresentation>["rooms"][number];
export function selectedControls(room: Room, filter: HomeFilter) {
  if (filter === "all") return { controls: room.controls, appliances: room.appliances };
  return {
    controls: room.controls.filter(filter === "active" ? controlActive : unavailable),
    appliances: room.appliances.filter((a) =>
      filter === "active" ? !a.offline && a.power?.state === "on" : a.offline,
    ),
  };
}

export function matchesEntity(s: Snapshot, e: Entity, query: string) {
  const words = query.toLowerCase().trim();
  if (!words) return true;
  const device = deviceFor(s, registryFor(s, e.entity_id)?.device_id);
  const fields = [
    areaFor(s, areaID(s, e))?.name || "未分配区域",
    deviceName(s, e),
    device?.name_by_user,
    device?.name,
    name(e),
    metricLabel(s, e),
    e.entity_id,
  ]
    .join(" ")
    .toLowerCase();
  return words.split(/\s+/).every((word) => fields.includes(word));
}
