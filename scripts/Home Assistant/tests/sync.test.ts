import { Entity } from "../api";
import {
  Tombstones,
  merge,
  compareTime,
  filterRemoved,
  registryEvent,
  reconcileRows,
  decodeDelta,
  parseHistory,
  SyncStatus,
  makeSharedStream,
  StreamControls,
  stream,
} from "../sync";

export function orderedStateTests() {
  const old: Entity = {
      entity_id: "light.a",
      state: "off",
      attributes: {},
      last_updated: "2026-12-05T03:00:00.123001Z",
    },
    fresh = { ...old, state: "on", last_updated: "2026-12-05T03:00:00.123999Z" },
    t: Tombstones = new Map(),
    removed = "2026-12-05T03:00:00.124001Z",
    gone = merge([fresh], { id: fresh.entity_id, next: null, time: removed }, t),
    next = { ...fresh, last_updated: "2026-12-05T03:00:00.124002Z" };
  return {
    microsecondOrder: merge([fresh], { id: old.entity_id, next: old })[0] === fresh,
    timezoneOrder: compareTime("2026-12-05T11:00:00.123001+08:00", old.last_updated) === 0,
    staleMicroRemoval:
      merge([fresh], { id: old.entity_id, next: null, time: old.last_updated }).length === 1,
    tombstoneBlocksReplay:
      gone.length === 0 && merge(gone, { id: old.entity_id, next: fresh }, t).length === 0,
    tombstoneBlocksBaseline: filterRemoved([old], t).length === 0,
    newerRecreation: merge(gone, { id: next.entity_id, next }, t)[0] === next,
    unknownTimestampAfterDelete:
      merge(gone, { id: old.entity_id, next: { ...old, last_updated: undefined } }, t).length === 0,
  };
}

export function registryEventTests() {
  return {
    registryEntityEvent: registryEvent({
      type: "event",
      id: 2,
      event: { event_type: "entity_registry_updated" },
    }),
    registryDeviceEvent: registryEvent({
      type: "event",
      id: 3,
      event: { event_type: "device_registry_updated" },
    }),
    registryAreaEvent: registryEvent({
      type: "event",
      id: 4,
      event: { event_type: "area_registry_updated" },
    }),
    registryRejectWrongID: !registryEvent({
      type: "event",
      id: 3,
      event: { event_type: "entity_registry_updated" },
    }),
    registryRejectState: !registryEvent({
      type: "event",
      id: 1,
      event: { event_type: "state_changed" },
    }),
  };
}

export function partialUpdateTests() {
  const a: Entity = {
      entity_id: "light.a",
      state: "off",
      attributes: { friendly_name: "灯 A" },
      last_updated: "2026-01-01T00:00:00Z",
    },
    b: Entity = { entity_id: "light.b", state: "off", attributes: { friendly_name: "灯 B" } },
    rows = [a, b],
    next = { ...a, state: "on", last_updated: "2026-01-01T00:00:01Z" },
    changed = merge(rows, { id: a.entity_id, next }),
    same = merge(changed, { id: a.entity_id, next: JSON.parse(JSON.stringify(next)) }),
    reconciled = reconcileRows(changed, JSON.parse(JSON.stringify(changed))),
    fresh = reconcileRows(changed, [
      { ...next, attributes: { friendly_name: "新名称" } },
      { ...b },
    ]);
  return {
    partialOnlyTarget: changed !== rows && changed[0] === next && changed[1] === b,
    partialDuplicateReadback: same === changed,
    partialSnapshotIdentity: reconciled === changed,
    partialAttributeChange: fresh !== changed && fresh[0] !== next && fresh[1] === b,
    partialRemoved: reconcileRows(changed, [b]).length === 1,
    partialOrder: reconcileRows(changed, [b, next])[0] === b,
  };
}

export function syncTests() {
  const e: any = {
      entity_id: "light.a",
      state: "on",
      attributes: {},
      last_updated: "2026-01-02T00:00:00Z",
    },
    old = { ...e, state: "off", last_updated: "2026-01-01T00:00:00Z" };
  const msg = {
    id: 1,
    type: "event",
    event: { event_type: "state_changed", data: { entity_id: e.entity_id, new_state: e } },
  };
  return {
    delta: decodeDelta(msg)?.next === e,
    wrongId: decodeDelta({ ...msg, id: 2 }) === null,
    badEntityDelta:
      decodeDelta({
        ...msg,
        event: {
          ...msg.event,
          data: { entity_id: e.entity_id, new_state: { ...e, attributes: [] } },
        },
      }) === null,
    stale: merge([e], { id: e.entity_id, next: old })[0].state === "on",
    add: merge([], { id: e.entity_id, next: e }).length === 1,
    remove: merge([e], { id: e.entity_id, next: null }).length === 0,
    staleRemove:
      merge([e], { id: e.entity_id, next: null, time: "2026-01-01T00:00:00Z" }).length === 1,
    history:
      parseHistory([[{ state: "1", last_changed: "2026-01-01T00:00:00Z" }, { state: 3 }]])
        .length === 1,
    emptyHistory: parseHistory([]).length === 0,
  };
}

export function sharedTests() {
  let starts = 0,
    stops = 0,
    emit: (rows: Entity[]) => void = () => {},
    statusChange: (status: SyncStatus) => void = () => {},
    controlCount = 0;
  const hub = makeSharedStream((p, onStates, onStatus, onError, d) => {
    starts++;
    emit = onStates;
    statusChange = onStatus;
    onStatus("live");
    d?.controls?.({ adopt: () => {}, resync: () => {}, refresh: async () => [] });
    return () => {
      stops++;
    };
  });
  const p = { base: "http://ha.test", token: "test" },
    e = { entity_id: "light.a", state: "on", attributes: {} };
  let a = 0,
    b = 0;
  const l = (fn: (rows: Entity[]) => void) => ({ states: fn, status: () => {}, error: () => {} });
  const stopA = hub.subscribe(
    p,
    l((rows) => (a = rows.length)),
    () => controlCount++,
  );
  emit([e]);
  const stopB = hub.subscribe(
    p,
    l((rows) => (b = rows.length)),
    () => controlCount++,
  );
  const sharedOnce = starts === 1 && a === 1 && b === 1 && controlCount === 2;
  stopA();
  const remains = stops === 0;
  emit([]);
  const fanout = b === 0 && a === 1;
  emit([e]);
  statusChange("polling");
  let replayed = false;
  const stopC = hub.subscribe(
    p,
    l(() => {
      replayed = true;
    }),
  );
  const staleCacheBlocked = !replayed;
  stopC();
  statusChange("live");
  const stopD = hub.subscribe(
    p,
    l(() => {
      throw Error("test listener");
    }),
  );
  emit([]);
  const listenerIsolation = b === 0;
  stopD();
  stopB();
  stopB();
  return {
    sharedOnce,
    sharedRemains: remains,
    sharedFanout: fanout,
    staleCacheBlocked,
    listenerIsolation,
    sharedStops: stops === 1,
  };
}

export async function raceTests() {
  let reads = 0;
  let deliver: (r: Entity[]) => void = () => {};
  let socket: any, controls: StreamControls | undefined;
  const row = {
    entity_id: "light.test",
    state: "on",
    attributes: {},
    last_updated: "2026-01-02T00:00:00Z",
  };
  let rows: Entity[] = [];
  let status: SyncStatus = "connecting";
  const stop = stream(
    { base: "http://test.local", token: "test" },
    (r) => {
      rows = r;
    },
    (s) => {
      status = s;
    },
    () => {},
    {
      controls: (c) => {
        controls = c;
      },
    },
    {
      read: () => {
        reads++;
        return new Promise((resolve) => (deliver = resolve));
      },
      socket: () => {
        socket = { send: () => {}, close: () => {} };
        return socket;
      },
    },
  );
  try {
    socket.onmessage(JSON.stringify({ type: "auth_ok" }));
    const pending = socket.onmessage(JSON.stringify({ type: "result", id: 1, success: true }));
    const a = controls!.refresh(),
      b = controls!.refresh();
    const baselineCoalesced = a === b && reads === 1;
    controls!.adopt(row);
    deliver([{ ...row, state: "off", last_updated: "2026-01-01T00:00:00Z" }]);
    await pending;
    await a;
    const baselineAdopt = rows[0]?.state === "on";
    const first = controls!.refresh(),
      second = controls!.refresh();
    const liveCoalesced = first === second && reads === 2;
    controls!.adopt({ ...row, state: "off", last_updated: "2026-01-03T00:00:00Z" });
    deliver([row]);
    await first;
    return {
      baselineCoalesced,
      baselineAdopt,
      liveCoalesced,
      calibrationAdopt: rows[0]?.state === "off",
      baselineLive: ((): SyncStatus => status)() === "live",
    };
  } finally {
    stop();
  }
}
