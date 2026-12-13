import { Snapshot, Entity, name, stateFor } from "./api";
import {
  dashboardModel,
  dashboardPresentation,
  summaryCounts,
  selectedControls,
  roomCounts,
  deviceName,
  metricLabel,
} from "./dashboard";
import { DisplayPrefs, daily } from "./visibility";
type Model = ReturnType<typeof dashboardModel>;
type Room = ReturnType<typeof dashboardPresentation>["rooms"][number];
type Data = { snapshot: Snapshot; model: Model; rooms: Room[]; time: string };
export function makeHomeStore() {
  let data: Data | null = null,
    prefs: DisplayPrefs = {},
    stars: string[] = [],
    metaVersion = 0;
  const metadataKeys: (keyof Snapshot)[] = [
    "services",
    "config",
    "areas",
    "devices",
    "registry",
    "registryError",
  ];
  const listeners = new Map<string, Set<() => void>>(),
    signatures = new Map<string, string>(),
    currentSignatures = new Map<string, string>();
  function computeSignature(key: string, d: Data | null) {
    if (!d) return "";
    const m = d.model,
      s = d.snapshot;
    if (key.startsWith("entity:")) {
      const id = key.slice(7),
        e = stateFor(s, id);
      return JSON.stringify([
        metaVersion,
        e,
        e ? daily(s, e, prefs, stars) : false,
        m.controlMetrics[id],
      ]);
    }
    if (key.startsWith("room-tile:")) {
      const r = d.rooms.find((r) => r.id === key.slice(10));
      return JSON.stringify([metaVersion, roomCounts(r), r?.environment]);
    }
    if (key.startsWith("appliance:"))
      return JSON.stringify([metaVersion, m.appliances.find((a) => a.id === key.slice(10))]);
    // A state change can exchange two cards without changing the total.
    if (key.startsWith("active:") || key.startsWith("offline:")) {
      const id = key.slice(key.indexOf(":") + 1);
      const room = d.rooms.find((r) => r.id === id);
      if (!room) return "";
      const rows = selectedControls(room, key.startsWith("active:") ? "active" : "offline");
      return JSON.stringify([
        rows.controls.map((e) => e.entity_id),
        rows.appliances.map((a) => a.id),
      ]);
    }
    if (key.startsWith("room-layout:")) {
      const r = d.rooms.find((r) => r.id === key.slice(12));
      if (!r) return "";
      const searchIdentity = (e: Entity) => [
        e.entity_id,
        deviceName(s, e),
        name(e),
        metricLabel(s, e),
      ];
      return JSON.stringify([
        metaVersion,
        r.id,
        r.title,
        r.controls.map((e) => [
          searchIdentity(e),
          (r.controlMetrics[e.entity_id] || []).map((x) => [searchIdentity(x.entity), x.label]),
        ]),
        r.appliances.map((a) => [a.id, a.title, a.items.map(searchIdentity)]),
        r.environment,
        r.environmentBattery,
        r.power,
        r.battery,
        r.pinned,
        r.other,
        r.alarms,
      ]);
    }
    if (key.startsWith("room-heading:")) {
      const r = d.rooms.find((r) => r.id === key.slice(13));
      return JSON.stringify([r?.title, r ? roomCounts(r).total : 0, r?.offline]);
    }
    if (key === "list-structure")
      return JSON.stringify([
        metaVersion,
        s.states.map((e) => [e.entity_id, name(e), daily(s, e, prefs, stars)]),
      ]);
    if (key === "rooms") return JSON.stringify(d.rooms.map((r) => r.id));
    if (key === "header")
      return JSON.stringify([metaVersion, m.weather, m.outdoor, summaryCounts(m)]);
    if (key === "alerts")
      return JSON.stringify([metaVersion, m.alerts, m.lowBattery, m.alarmUnknown]);
    if (key === "time") return d.time;
    return JSON.stringify([metaVersion, d.rooms.find((r) => "room:" + r.id === key)]);
  }
  function update(snapshot: Snapshot | null, time?: string) {
    const previous = data;
    if (snapshot === previous?.snapshot && time === undefined) return;
    if (snapshot && (!previous || metadataKeys.some((k) => snapshot[k] !== previous.snapshot[k])))
      metaVersion++;
    if (snapshot) {
      const m = dashboardModel(snapshot, prefs, stars);
      data = {
        snapshot,
        model: m,
        rooms: dashboardPresentation(snapshot, m, stars).rooms,
        time: time ?? previous?.time ?? "",
      };
    } else data = null;
    emit();
  }
  function signature(key: string) {
    const cached = currentSignatures.get(key);
    if (cached !== undefined) return cached;
    const result = computeSignature(key, data);
    currentSignatures.set(key, result);
    return result;
  }
  function emit() {
    currentSignatures.clear();
    for (const [k, set] of [...listeners]) {
      const next = signature(k);
      if (next === signatures.get(k)) continue;
      signatures.set(k, next);
      for (const fn of [...set])
        try {
          fn();
        } catch {}
    }
  }
  function configure(p: DisplayPrefs, f: string[]) {
    if (JSON.stringify(prefs) === JSON.stringify(p) && JSON.stringify(stars) === JSON.stringify(f))
      return;
    prefs = { ...p };
    stars = [...f];
    if (data) {
      const m = dashboardModel(data.snapshot, prefs, stars);
      data = { ...data, model: m, rooms: dashboardPresentation(data.snapshot, m, stars).rooms };
      emit();
    }
  }
  function subscribe(key: string, fn: () => void) {
    let set = listeners.get(key);
    if (!set) {
      set = new Set();
      listeners.set(key, set);
      signatures.set(key, signature(key));
    }
    set.add(fn);
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      set!.delete(fn);
      if (!set!.size) {
        listeners.delete(key);
        signatures.delete(key);
        currentSignatures.delete(key);
      }
    };
  }
  return { update, configure, subscribe, get: () => data, signature };
}
export type HomeStore = ReturnType<typeof makeHomeStore>;
