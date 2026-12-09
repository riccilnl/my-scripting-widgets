import { Entity, Snapshot } from "../api";
import {
  dashboardModel,
  metricValue,
  dashboardPresentation,
  applianceValue,
  summaryCounts,
  controlActive,
  quickAction,
  applianceIdle,
  metricLabel,
  controlMetricText,
  deviceAttributeMetrics,
  cardRows,
  fullWidthControl,
  fullWidthAppliance,
} from "../dashboard";

export function dashboardTests() {
  const e = (id: string, state: string, dc = "", unit = ""): Entity => ({
    entity_id: id,
    state,
    attributes: { device_class: dc, unit_of_measurement: unit, friendly_name: id },
  });
  const weather = e("weather.colorweather", "sunny"),
    fallback = e("weather.wo_de_jia", "cloudy"),
    temp = e("sensor.room", "23", "temperature", "°C"),
    light = e("light.a", "on"),
    power = e("sensor.power", "50", "power", "W"),
    alarm = e("binary_sensor.overheat_alarm", "on"),
    battery = e("sensor.battery", "10", "battery", "%");
  const s: any = {
    states: [weather, fallback, temp, light, power, alarm, battery],
    areas: [{ area_id: "room", name: "房间" }],
    devices: [],
    registry: [{ entity_id: temp.entity_id, area_id: "room" }],
  };
  const model = dashboardModel(s);
  return {
    dashboardWeather: model.weather === weather,
    dashboardRoom: model.environment[0]?.metrics[0]?.entity === temp,
    dashboardControl: model.controlGroups[0]?.items[0] === light,
    dashboardPower: model.power.length === 1,
    dashboardAlerts: model.alerts.length === 1 && model.lowBattery.length === 1,
    dashboardHide: dashboardModel(s, { [light.entity_id]: "hide" }).main.length === 0,
    dashboardFallback:
      dashboardModel({ ...s, states: [{ ...weather, state: "unavailable" }, fallback] }).weather ===
      fallback,
    dashboardUnavailable: metricValue({ ...temp, state: "unavailable" }) === "—",
    dashboardZero: metricValue({ ...temp, state: "0" }) === "0 °C",
  };
}

export function presentationTests() {
  const e = (id: string, state = "off", dc = ""): Entity => ({
      entity_id: id,
      state,
      attributes: { friendly_name: id, device_class: dc },
    }),
    a = e("light.a"),
    b = e("switch.b", "unavailable"),
    c = e("sensor.washer_yun_xing_zhuang_tai", "standby"),
    d = e("sensor.power", "12", "power"),
    f = e("switch.f"),
    g = e("sensor.temp", "23", "temperature"),
    z = e("sensor.orphan", "8", "humidity"),
    s: any = {
      states: [a, b, c, d, f, g, z],
      areas: [
        { area_id: "x", name: "阳台" },
        { area_id: "y", name: "厨房" },
      ],
      devices: [{ id: "washer", name: "洗衣机", area_id: "x" }],
      registry: [
        { entity_id: a.entity_id, area_id: "x" },
        { entity_id: b.entity_id, area_id: "y" },
        { entity_id: c.entity_id, platform: "midea_auto_cloud", device_id: "washer" },
        { entity_id: d.entity_id, area_id: "x" },
        { entity_id: f.entity_id, area_id: "x" },
        { entity_id: g.entity_id, area_id: "y" },
        { entity_id: z.entity_id, area_id: "removed" },
      ],
    },
    m = dashboardModel(s),
    p = dashboardPresentation(s, m, [f.entity_id]),
    x = p.rooms.find((r) => r.id === "x"),
    y = p.rooms.find((r) => r.id === "y"),
    all = p.rooms
      .flatMap((r) => [
        ...r.controls,
        ...r.appliances.flatMap((a) => a.items),
        ...r.environment.map((x) => x.entity),
        ...r.environmentBattery.map((x) => x.entity),
        ...r.power.map((x) => x.entity),
        ...r.battery.map((x) => x.entity),
        ...r.pinned,
        ...r.other,
        ...r.alarms,
      ])
      .map((e) => e.entity_id);
  return {
    dashRoomPriority: x?.controls[0] === f,
    dashNoDuplicates: all.length === new Set(all).size,
    dashAllControls: p.rooms.flatMap((r) => r.controls).length === m.main.length,
    dashOfflineVisible: y?.controls.includes(b) && y.offline === 1,
    dashDeviceCoLocated: x?.appliances[0]?.status === c && x.controls.includes(a),
    dashRoomMetrics: x?.power[0]?.entity === d && y?.environment[0]?.entity === g,
    dashUnknownArea: p.rooms.some((r) => r.id === "" && r.other.includes(z)),
    dashHiddenExcluded: !dashboardPresentation(s, dashboardModel(s, { [a.entity_id]: "hide" }))
      .rooms.flatMap((r) => r.controls)
      .includes(a),
  };
}

export function applianceTests() {
  const e = (id: string, state: string, dc = ""): Entity => ({
      entity_id: id,
      state,
      attributes: { device_class: dc, friendly_name: id },
    }),
    a = e("sensor.washer_yun_xing_zhuang_tai", "standby"),
    b = e("sensor.washer_sheng_yu_shi_jian", "12"),
    c = e("switch.washer_qi_ting", "off"),
    d = e("sensor.cooker_shang_gai_wen_du", "70", "temperature"),
    f = e("select.dian_fan_bao_gong_zuo_zhuang_tai", "unavailable"),
    g = e("sensor.cooker_sheng_yu_shi_jian", "unavailable");
  const s: any = {
    states: [a, b, c, d, f, g],
    areas: [{ area_id: "room", name: "房间" }],
    devices: [
      { id: "w", name: "洗衣机", area_id: "room" },
      { id: "r", name: "电饭煲", area_id: "room" },
    ],
    registry: [a, b, c, d, f, g].map((x, i) => ({
      entity_id: x.entity_id,
      device_id: i < 3 ? "w" : "r",
      platform: "midea_auto_cloud",
    })),
  };
  const m = dashboardModel(s),
    washer = m.appliances.find((x) => x.id === "w"),
    cooker = m.appliances.find((x) => x.id === "r"),
    reconnected = dashboardModel({
      ...s,
      states: s.states.map((x: Entity) =>
        x === a || x === b || x === c
          ? { ...x, state: "unavailable" }
          : x === f
            ? { ...x, state: "off" }
            : x,
      ),
    });
  return {
    applianceGroups: m.appliances.length === 2,
    applianceStatus: washer?.status === a && washer?.remaining === b,
    applianceOffline: cooker?.offline === true,
    applianceNoRoomHeat: m.environment.length === 0,
    applianceNoGenericSwitch: m.main.length === 0,
    applianceCoverage: m.covered === 5,
    applianceHidden: !dashboardModel(s, { [b.entity_id]: "hide" }).appliances.find(
      (x) => x.id === "w",
    )?.remaining,
    applianceTranslate: applianceValue(a) === "待机",
    applianceUnknown: applianceValue(g) === "—",
    applianceStableOfflineOrder:
      m.appliances.map((x) => x.id).join("|") === reconnected.appliances.map((x) => x.id).join("|"),
  };
}

export function productModelTests() {
  const e = (id: string, state: string): Entity => ({
      entity_id: id,
      state,
      attributes: { friendly_name: id },
    }),
    a = e("light.a", "on"),
    b = e("climate.b", "cool"),
    c = e("media_player.c", "playing"),
    w = e("sensor.w_yun_xing_zhuang_tai", "idle"),
    p = e("switch.w_dian_yuan", "off"),
    s: any = {
      states: [a, b, c, w, p],
      areas: [{ area_id: "r", name: "房间" }],
      devices: [{ id: "w", name: "洗衣机", area_id: "r" }],
      registry: [
        { entity_id: w.entity_id, device_id: "w", platform: "midea_auto_cloud" },
        { entity_id: p.entity_id, device_id: "w", platform: "midea_auto_cloud" },
      ],
      services: {
        light: { turn_off: {} },
        media_player: { media_pause: {} },
        switch: { turn_on: {} },
      },
      registryError: "",
    };
  c.attributes.supported_features = 1;
  const m = dashboardModel(s),
    n = summaryCounts(m);
  return {
    productActive:
      controlActive(a) &&
      controlActive(b) &&
      controlActive(c) &&
      !controlActive({ ...a, state: "unavailable" }),
    productQuick:
      quickAction(s, a)?.service === "turn_off" &&
      quickAction(s, c)?.service === "media_pause" &&
      !quickAction(s, p),
    productIdle: applianceIdle(m.appliances[0]),
    productCounts:
      n.total === m.main.length + 1 && n.active === m.main.filter(controlActive).length,
    productMetric: metricLabel(s, { ...a, attributes: { device_class: "illuminance" } }) === "照度",
  };
}

export function deviceCardTests() {
  const e = (id: string, state: string, dc = "", unit = ""): Entity => ({
      entity_id: id,
      state,
      attributes: { friendly_name: id, device_class: dc, unit_of_measurement: unit },
    }),
    a = e("switch.drink", "on"),
    p = e("sensor.drink_power", "0.6", "power", "W"),
    z = e("sensor.drink_energy", "0", "energy", "kWh"),
    alarm = e("binary_sensor.drink_alarm", "off", "problem"),
    b = e("switch.other", "off"),
    p2 = e("sensor.other_power", "3", "power", "W"),
    outside = e("sensor.outside", "23", "temperature", "°C"),
    s: any = {
      states: [a, p, z, alarm, b, p2, outside],
      areas: [
        { area_id: "r", name: "房间" },
        { area_id: "q", name: "其他" },
      ],
      devices: [
        { id: "d", area_id: "r" },
        { id: "b", area_id: "r" },
      ],
      registry: [a, p, z, alarm]
        .map((e) => ({ entity_id: e.entity_id, device_id: "d" }))
        .concat([
          { entity_id: b.entity_id, device_id: "b" },
          { entity_id: p2.entity_id, device_id: "b", area_id: "q" },
          { entity_id: outside.entity_id, device_id: "d" },
        ] as any),
      services: {},
      registryError: "",
    },
    m = dashboardModel(s),
    r = dashboardPresentation(s, m).rooms.find((x) => x.id === "r")!,
    q = dashboardPresentation(s, m).rooms.find((x) => x.id === "q")!,
    metrics = m.controlMetrics[a.entity_id],
    multi = dashboardModel({
      ...s,
      states: [...s.states, { ...a, entity_id: "switch.channel" }],
      registry: [...s.registry, { entity_id: "switch.channel", device_id: "d" }],
    }),
    hidden = dashboardModel(s, { [p.entity_id]: "hide" }),
    off = { ...p, state: "unavailable" },
    light = { ...e("light.a", "on"), attributes: { brightness: 128 } };
  return {
    cardDeviceAssociation: metrics?.length === 3 && metrics[0].entity === p,
    cardNoDuplicates: !r.power.length && !r.alarms.length,
    cardCrossAreaPreserved: q.power.some((x) => x.entity === p2) && !m.controlMetrics[b.entity_id],
    cardRoomEnvironment: r.environment.some((x) => x.entity === outside),
    cardAmbiguousDevice:
      !multi.controlMetrics[a.entity_id] && !multi.controlMetrics["switch.channel"],
    cardHiddenRespected: !hidden.controlMetrics[a.entity_id]?.some((x) => x.entity === p),
    cardZeroPower: controlMetricText(s, z) === "0 kWh",
    cardUnavailable: controlMetricText(s, off) === "—",
    cardActualPower: controlMetricText(s, p) === "0.6 W",
    cardAttributeBrightness: deviceAttributeMetrics(s, light)[0]?.value === "50%",
    cardNoUnavailableAttributes:
      deviceAttributeMetrics(s, { ...light, state: "unavailable" }).length === 0,
    cardRegistryFailure: !Object.keys(
      dashboardModel({ ...s, registryError: "失效" }).controlMetrics,
    ).length,
    cardCoverage: m.covered === s.states.length,
  };
}

export function illuminationTests() {
  const e = (id: string, state: string, dc = "", unit = ""): Entity => ({
      entity_id: id,
      state,
      attributes: { device_class: dc, unit_of_measurement: unit },
    }),
    a = e("light.gateway", "off"),
    l = e("sensor.gateway_light", "920", "illuminance", "lx"),
    b = e("sensor.room_light", "300", "illuminance", "lx"),
    s: any = {
      states: [a, l, b],
      areas: [{ area_id: "r", name: "客厅" }],
      devices: [{ id: "g", area_id: "r" }],
      registry: [
        { entity_id: a.entity_id, device_id: "g" },
        { entity_id: l.entity_id, device_id: "g" },
        { entity_id: b.entity_id, area_id: "r" },
      ],
      services: {},
      registryError: "",
    },
    m = dashboardModel(s),
    r = dashboardPresentation(s, m).rooms[0],
    hidden = dashboardModel(s, { [l.entity_id]: "hide" }),
    pinned = dashboardPresentation(s, dashboardModel(s, { [l.entity_id]: "show" })).rooms[0];
  return {
    illuminationOwner: m.controlMetrics[a.entity_id]?.some(
      (x) => x.entity === l && x.label === "环境照度" && controlMetricText(s, l) === "920 lx",
    ),
    illuminationNoDuplicate: !r.other.includes(l) && !pinned.pinned.includes(l),
    illuminationOrphan: r.other.includes(b),
    illuminationHidden: !hidden.controlMetrics[a.entity_id]?.length,
    illuminationCoverage: m.covered === 3,
  };
}

export function environmentBatteryTests() {
  const make = (id: string, dc: string, state: string): Entity => ({
    entity_id: id,
    state,
    attributes: { device_class: dc, unit_of_measurement: dc === "temperature" ? "°C" : "%" },
  });
  const temp = make("sensor.temp", "temperature", "23"),
    hum = make("sensor.hum", "humidity", "40"),
    bat = make("sensor.bat", "battery", "18"),
    orphan = make("sensor.other_bat", "battery", "88"),
    cross = make("sensor.cross", "battery", "90"),
    heater: Entity = { entity_id: "switch.heater", state: "off", attributes: {} };
  const s: Snapshot = {
    states: [temp, hum, bat, orphan, cross, heater],
    registry: [
      ...[temp, hum, bat].map((e) => ({ entity_id: e.entity_id, device_id: "meter" })),
      { entity_id: orphan.entity_id, device_id: "other" },
      { entity_id: cross.entity_id, device_id: "meter", area_id: "q" },
      { entity_id: heater.entity_id, device_id: "heater" },
    ],
    areas: [
      { area_id: "r", name: "房间" },
      { area_id: "q", name: "其他" },
    ],
    devices: [
      { id: "meter", area_id: "r" },
      { id: "other", area_id: "r" },
      { id: "heater", name: "热水器", area_id: "r" },
    ],
    config: {},
    services: {},
    registryError: "",
  };
  const model = dashboardModel(s),
    room = dashboardPresentation(s, model).rooms.find((r) => r.id === "r"),
    other = dashboardPresentation(s, model).rooms.find((r) => r.id === "q"),
    hidden = dashboardPresentation(s, dashboardModel(s, { [bat.entity_id]: "hide" })).rooms.find(
      (r) => r.id === "r",
    ),
    failed = { ...s, registryError: "registry failed" },
    offline = {
      ...s,
      states: s.states.map((e) => (e === bat ? { ...e, state: "unavailable" } : e)),
    };
  const rows = cardRows([
    { id: "a" },
    { id: "heater", fullWidth: true },
    { id: "b" },
    { id: "c" },
    { id: "d" },
  ]);
  return {
    envBatteryAssociation:
      room?.environmentBattery.length === 1 && room.environmentBattery[0].entity === bat,
    envBatteryNoDuplicate: !room?.battery.some((x) => x.entity === bat),
    envBatteryOtherPreserved:
      room?.battery.some((x) => x.entity === orphan) &&
      other?.battery.some((x) => x.entity === cross),
    envBatteryHidden: !hidden?.environmentBattery.length,
    envBatteryRegistryFailure: !dashboardPresentation(failed, dashboardModel(failed)).rooms.some(
      (r) => r.environmentBattery.length,
    ),
    envBatteryOffline:
      dashboardPresentation(offline, dashboardModel(offline)).rooms.find((r) => r.id === "r")
        ?.environmentBattery[0]?.entity.state === "unavailable",
    envBatteryLowAlert: model.lowBattery.some((x) => x.entity === bat),
    heaterFullWidth: fullWidthControl(s, heater) && !fullWidthControl(s, orphan),
    washerFullWidth: fullWidthAppliance({
      id: "w",
      title: "洗衣机",
      areaId: "r",
      area: "房间",
      items: [],
      offline: false,
      icon: "washer.fill",
      connection: undefined,
      status: undefined,
      program: undefined,
      remaining: undefined,
      power: undefined,
      start: undefined,
      door: undefined,
    }),
    cookerHalfWidth: !fullWidthAppliance({
      id: "c",
      title: "电饭煲",
      areaId: "r",
      area: "房间",
      items: [],
      offline: false,
      icon: "cooktop.fill",
      connection: undefined,
      status: undefined,
      program: undefined,
      remaining: undefined,
      power: undefined,
      start: undefined,
      door: undefined,
    }),
    cardMixedRows:
      JSON.stringify(rows.map((row) => row.map((x) => x.id))) ===
      JSON.stringify([["a"], ["heater"], ["b", "c"], ["d"]]),
  };
}
