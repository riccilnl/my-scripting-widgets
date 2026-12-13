import { HomeFilter, matchesEntity, selectedControls, summaryCounts } from "../dashboard";
import { Snapshot, Entity, domain } from "../api";
import { DisplayPrefs } from "../visibility";
import { makeHomeStore } from "../home-store";

export function homeStoreTests() {
  const a: Entity = { entity_id: "light.a", state: "off", attributes: { friendly_name: "A" } },
    b: Entity = { entity_id: "light.b", state: "off", attributes: { friendly_name: "B" } },
    s: any = {
      states: [a, b],
      services: {},
      config: {},
      areas: [
        { area_id: "a", name: "A" },
        { area_id: "b", name: "B" },
      ],
      devices: [],
      registry: [
        { entity_id: a.entity_id, area_id: "a" },
        { entity_id: b.entity_id, area_id: "b" },
      ],
      registryError: "",
    },
    h = makeHomeStore();
  h.update(s, "1");
  const counts = { a: 0, b: 0, header: 0, rooms: 0, time: 0, alerts: 0 };
  const close = [
    h.subscribe("room:a", () => counts.a++),
    h.subscribe("room:b", () => counts.b++),
    h.subscribe("header", () => counts.header++),
    h.subscribe("rooms", () => counts.rooms++),
    h.subscribe("time", () => counts.time++),
    h.subscribe("alerts", () => counts.alerts++),
  ];
  const next = { ...s, states: [{ ...a, state: "on" }, b] };
  h.update(next, "2");
  const isolated =
    counts.a === 1 &&
    counts.b === 0 &&
    counts.header === 1 &&
    counts.rooms === 0 &&
    counts.alerts === 0 &&
    counts.time === 1;
  h.update({ ...next, states: [{ ...next.states[0] }, { ...b }] }, "2");
  const duplicate = counts.a === 1 && counts.b === 0 && counts.header === 1;
  h.configure({ [a.entity_id]: "hide" }, []);
  const filter = counts.rooms === 1 && h.get()?.rooms.length === 1;
  close.forEach((fn) => fn());
  h.update(s);
  return {
    scopedRoomIsolation: isolated,
    scopedDuplicateIgnored: duplicate,
    scopedMembership: filter,
    scopedCleanup: counts.b === 0,
    scopedLatest: h.get()?.snapshot === s,
  };
}

export function scopedBenchmark(s: Snapshot, prefs: DisplayPrefs = {}, stars: string[] = []) {
  const h = makeHomeStore();
  h.configure(prefs, stars);
  h.update(s, "initial");
  const d = h.get()!,
    target = d.rooms
      .flatMap((r) => r.controls.map((e) => ({ room: r.id, e })))
      .find(
        (x) =>
          ["light", "switch", "fan", "humidifier", "input_boolean"].includes(domain(x.e)) &&
          ["on", "off"].includes(x.e.state),
      );
  if (!target) return { ok: false, reason: "无适用的只读模拟目标" };
  const counts: Record<string, number> = {},
    keys = d.rooms.map((r) => "room:" + r.id),
    stops = [...keys, "header", "rooms", "alerts"].map((k) => {
      counts[k] = 0;
      return h.subscribe(k, () => counts[k]++);
    }),
    next = {
      ...s,
      states: s.states.map((e) =>
        e.entity_id === target.e.entity_id ? { ...e, state: e.state === "on" ? "off" : "on" } : e,
      ),
    };
  h.update(next, "simulated");
  const isolated = keys.every((k) => counts[k] === (k === "room:" + target.room ? 1 : 0)),
    rootStable = counts.rooms === 0;
  stops.forEach((f) => f());
  const sizes = [300, 1000, 3000].map((count) => {
    const rows: Entity[] = Array.from({ length: count }, (_, i) => ({
        entity_id: "light.bench_" + i,
        state: "off",
        attributes: { friendly_name: "模拟灯 " + i },
      })),
      fixture: Snapshot = {
        states: rows,
        registry: rows.map((e, i) => ({ entity_id: e.entity_id, area_id: "room_" + (i % 10) })),
        areas: Array.from({ length: 10 }, (_, i) => ({
          area_id: "room_" + i,
          name: "模拟房间 " + i,
        })),
        devices: [],
        services: {},
        config: {},
        registryError: "",
      },
      store = makeHomeStore();
    let t = Date.now();
    store.update(fixture);
    const initMs = Date.now() - t;
    let affected = 0;
    const stop = store.get()!.rooms.map((r) => store.subscribe("room:" + r.id, () => affected++));
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const current = store.get()!.snapshot;
      const updated = {
        ...current,
        states: current.states.map((e, j) => (j === i ? { ...e, state: "on" } : e)),
      };
      t = Date.now();
      store.update(updated);
      times.push(Date.now() - t);
    }
    stop.forEach((f) => f());
    return {
      entities: count,
      initMs,
      updateMedianMs: [...times].sort((a, b) => a - b)[2],
      updateMaxMs: Math.max(...times),
      roomNotifications: affected,
    };
  });
  return {
    ok: isolated && rootStable && counts.header === 1,
    realEntities: s.states.length,
    roomCount: keys.length,
    isolated,
    rootStable,
    changedRoomNotifications: counts["room:" + target.room],
    unrelatedRoomNotifications: keys
      .filter((k) => k !== "room:" + target.room)
      .reduce((a, k) => a + counts[k], 0),
    summaryNotifications: counts.header,
    benchmark: sizes,
  };
}

export function listScopeTests() {
  const a: Entity = { entity_id: "light.a", state: "off", attributes: { friendly_name: "A" } },
    b: Entity = { entity_id: "switch.b", state: "off", attributes: { friendly_name: "B" } },
    s: any = {
      states: [a, b],
      services: {},
      config: {},
      areas: [
        { area_id: "a", name: "A" },
        { area_id: "b", name: "B" },
      ],
      devices: [],
      registry: [
        { entity_id: a.entity_id, area_id: "a" },
        { entity_id: b.entity_id, area_id: "b" },
      ],
      registryError: "",
    },
    h = makeHomeStore();
  h.update(s, "1");
  let x = 0,
    y = 0,
    ra = 0,
    rb = 0,
    structure = 0;
  const stop = [
    h.subscribe("entity:light.a", () => x++),
    h.subscribe("entity:switch.b", () => y++),
    h.subscribe("room-tile:a", () => ra++),
    h.subscribe("room-tile:b", () => rb++),
    h.subscribe("list-structure", () => structure++),
  ];
  const t = { ...s, states: [{ ...a, state: "on" }, b] };
  h.update(t, "2");
  const isolated = x === 1 && y === 0 && ra === 1 && rb === 0 && structure === 0;
  h.update({ ...t, states: [{ ...t.states[0], attributes: { friendly_name: "New" } }, b] });
  const rename = structure === 1 && x === 2 && y === 0;
  h.configure({ "switch.b": "hide" }, []);
  const filtered = structure === 2 && y === 1 && rb === 1;
  h.update({ ...s, states: [a] });
  const removed = structure === 3;
  stop.forEach((f) => f());
  return {
    listEntityIsolation: isolated,
    listRenameReorder: rename,
    listFilterChange: filtered,
    listRemoval: removed,
  };
}

export function cardScopeTests() {
  const a: Entity = { entity_id: "switch.drink", state: "on", attributes: {} },
    p: Entity = {
      entity_id: "sensor.drink_power",
      state: "0.6",
      attributes: { device_class: "power", unit_of_measurement: "W" },
    },
    b: Entity = { entity_id: "switch.other", state: "off", attributes: {} },
    s: Snapshot = {
      states: [a, p, b],
      areas: [
        { area_id: "r", name: "房间" },
        { area_id: "q", name: "其他" },
      ],
      devices: [{ id: "d", area_id: "r" }],
      registry: [
        { entity_id: a.entity_id, device_id: "d" },
        { entity_id: p.entity_id, device_id: "d" },
        { entity_id: b.entity_id, area_id: "q" },
      ],
      services: {},
      config: {},
      registryError: "",
    },
    h = makeHomeStore();
  h.update(s);
  let card = 0,
    room = 0,
    other = 0,
    header = 0;
  const stop = [
    h.subscribe("entity:" + a.entity_id, () => card++),
    h.subscribe("room:r", () => room++),
    h.subscribe("room:q", () => other++),
    h.subscribe("header", () => header++),
  ];
  const next = { ...s, states: [a, { ...p, state: "1.2" }, b] };
  h.update(next);
  const isolated = card === 1 && room === 1 && other === 0 && header === 0;
  h.update({ ...next, states: next.states.map((e) => ({ ...e })) });
  const duplicate = card === 1 && room === 1;
  stop.forEach((f) => f());
  return {
    cardSensorRefresh: isolated,
    cardSensorDuplicate: duplicate,
    ...roomCardIsolationTests(),
  };
}

export function roomCardIsolationTests() {
  const a: Entity = { entity_id: "switch.a", state: "off", attributes: { friendly_name: "A" } },
    b: Entity = { entity_id: "switch.b", state: "off", attributes: { friendly_name: "B" } },
    p: Entity = {
      entity_id: "sensor.a_power",
      state: "0.6",
      attributes: { device_class: "power", unit_of_measurement: "W" },
    };
  const s: Snapshot = {
    states: [a, b, p],
    areas: [{ area_id: "r", name: "房间" }],
    devices: [{ id: "d", area_id: "r" }],
    registry: [
      { entity_id: a.entity_id, device_id: "d" },
      { entity_id: b.entity_id, area_id: "r" },
      { entity_id: p.entity_id, device_id: "d" },
    ],
    services: {},
    config: {},
    registryError: "",
  };
  const h = makeHomeStore();
  h.update(s);
  const counts = { a: 0, b: 0, layout: 0, heading: 0, summary: 0 };
  const stop = [
    h.subscribe("entity:" + a.entity_id, () => counts.a++),
    h.subscribe("entity:" + b.entity_id, () => counts.b++),
    h.subscribe("room-layout:r", () => counts.layout++),
    h.subscribe("room-heading:r", () => counts.heading++),
    h.subscribe("header", () => counts.summary++),
  ];
  const on: Entity = { ...a, state: "on" };
  h.update({ ...s, states: [on, b, p] });
  const toggle =
    counts.a === 1 &&
    counts.b === 0 &&
    counts.layout === 0 &&
    counts.heading === 0 &&
    counts.summary === 1;
  const power: Entity = { ...p, state: "1.2" };
  h.update({ ...s, states: [on, b, power] });
  const parameter = counts.a === 2 && counts.b === 0 && counts.layout === 0 && counts.heading === 0;
  const offline: Entity = { ...on, state: "unavailable" };
  h.update({ ...s, states: [offline, b, power] });
  const offlineOnly =
    counts.a === 3 && counts.b === 0 && counts.layout === 0 && counts.heading === 1;
  const renamed: Entity = { ...offline, attributes: { friendly_name: "新名称" } };
  h.update({ ...s, states: [renamed, b, power] });
  const rename = counts.layout === 1;
  h.configure({ [b.entity_id]: "hide" }, []);
  const membership = counts.layout === 2;
  stop.forEach((f) => f());
  return {
    roomCardToggleIsolation: toggle,
    roomCardParameterIsolation: parameter,
    roomCardOfflineIsolation: offlineOnly,
    roomCardSearchRename: rename,
    roomCardMembershipChange: membership,
  };
}

export function homeFilterTests() {
  const a: Entity = {
    entity_id: "light.one",
    state: "on",
    attributes: { friendly_name: "落地灯" },
  };
  const b: Entity = { entity_id: "light.two", state: "off", attributes: { friendly_name: "壁灯" } };
  const c: Entity = { entity_id: "switch.washer_dian_yuan", state: "on", attributes: {} };
  const d: Entity = { entity_id: "switch.fan", state: "unavailable", attributes: {} };
  const s: Snapshot = {
    states: [a, b, c, d],
    services: {},
    config: {},
    registryError: "",
    areas: [{ area_id: "room", name: "客厅" }],
    devices: [{ id: "washer", area_id: "room", name: "洗衣机" }],
    registry: [
      { entity_id: a.entity_id, area_id: "room" },
      { entity_id: b.entity_id, area_id: "room" },
      { entity_id: c.entity_id, device_id: "washer", platform: "midea_auto_cloud" },
    ],
  };
  const h = makeHomeStore();
  h.update(s);
  const checks: Record<string, boolean> = {};
  const rows = (filter: HomeFilter) =>
    h.get()!.rooms.flatMap((r) => {
      const { controls, appliances } = selectedControls(r, filter);
      return [...controls.map((e) => e.entity_id), ...appliances.map((x) => x.id)];
    });
  for (const k of ["active", "offline", "all"] as const) {
    const counts = summaryCounts(h.get()!.model);
    checks["homeTotals" + k] = rows(k).length === counts[k === "all" ? "total" : k];
  }
  checks.homeActiveAppliance = rows("active").includes("washer");
  checks.homeUnassignedOffline = rows("offline").join() === d.entity_id;
  let active = 0,
    offline = 0,
    heading = 0;
  const stops = [
    h.subscribe("active:room", () => active++),
    h.subscribe("offline:room", () => offline++),
    h.subscribe("header", () => heading++),
  ];
  const swap = { ...s, states: [{ ...a, state: "off" }, { ...b, state: "on" }, c, d] };
  h.update(swap);
  checks.homeSwap =
    active === 1 &&
    offline === 0 &&
    heading === 0 &&
    rows("active").includes(b.entity_id) &&
    !rows("active").includes(a.entity_id);
  h.update({ ...swap, states: swap.states.map((x) => ({ ...x })) });
  checks.homeFilterStable = active === 1 && offline === 0;
  h.update({
    ...swap,
    states: swap.states.map((x) => (x === c ? { ...c, state: "unavailable" } : x)),
  });
  checks.homeOfflineAppliance =
    rows("offline").includes("washer") &&
    !rows("active").includes("washer") &&
    Number(offline) === 1;
  h.configure({ [b.entity_id]: "hide" }, []);
  checks.homeFilterHidden = !rows("all").includes(b.entity_id);
  checks.homeMultiWord = matchesEntity(s, a, " 灯   客厅 ") && !matchesEntity(s, a, "厨房 灯");
  checks.homeSearchRegistry =
    matchesEntity(s, c, "客厅 洗衣机") && matchesEntity(s, b, "LIGHT.TWO");
  stops.forEach((close) => close());
  return checks;
}
