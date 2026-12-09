import { Profile, Entity, normalize, request, loadStates, isEntity } from "./api";
export type Delta = { id: string; next: Entity | null; time?: string };
export function decodeDelta(m: any): Delta | null {
  const d = m?.event?.data;
  if (
    m?.type !== "event" ||
    m.id !== 1 ||
    m.event?.event_type !== "state_changed" ||
    typeof d?.entity_id !== "string" ||
    !Object.prototype.hasOwnProperty.call(d, "new_state")
  )
    return null;
  const n = d.new_state;
  if (n !== null && (!isEntity(n) || n.entity_id !== d.entity_id)) return null;
  return { id: d.entity_id, next: n, time: m.event.time_fired };
}
function entityEqual(a: Entity, b: Entity) {
  return (
    a === b ||
    (a.entity_id === b.entity_id &&
      a.state === b.state &&
      a.last_changed === b.last_changed &&
      a.last_updated === b.last_updated &&
      JSON.stringify(a) === JSON.stringify(b))
  );
}
export function reconcileRows(previous: Entity[], incoming: Entity[]): Entity[] {
  if (previous === incoming) return previous;
  const byId = new Map(previous.map((e) => [e.entity_id, e]));
  const next = incoming.map((e) => {
    const old = byId.get(e.entity_id);
    return old && entityEqual(old, e) ? old : e;
  });
  return next.length === previous.length && next.every((e, i) => e === previous[i])
    ? previous
    : next;
}
// HA emits sub-millisecond timestamps. Compare seconds and fractional digits separately.
export function compareTime(a?: string, b?: string): number | null {
  function parts(v?: string) {
    if (!v) return null;
    const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(v);
    if (!m) return null;
    const ms = Date.parse(m[1] + m[3]);
    return Number.isFinite(ms) ? { ms, frac: Number((m[2] || "").padEnd(9, "0")) } : null;
  }
  const x = parts(a),
    y = parts(b);
  return x && y ? Math.sign(x.ms - y.ms || x.frac - y.frac) : null;
}
export type Tombstones = Map<string, string>;
function rememberRemoval(t: Tombstones, id: string, time?: string) {
  if (compareTime(time, time) === null) return;
  const old = t.get(id);
  if (old && (compareTime(time, old) ?? -1) <= 0) return;
  t.delete(id);
  t.set(id, time!);
  if (t.size > 4096) t.delete(t.keys().next().value!);
}
function afterRemoval(t: Tombstones, id: string, e: Entity) {
  const removed = t.get(id);
  return !removed || (compareTime(e.last_updated, removed) ?? -1) > 0;
}
export function filterRemoved(rows: Entity[], t: Tombstones) {
  return rows.filter((e) => afterRemoval(t, e.entity_id, e));
}
export function merge(states: Entity[], d: Delta, t?: Tombstones): Entity[] {
  const i = states.findIndex((e) => e.entity_id === d.id);
  if (d.next === null) {
    if (i >= 0 && (compareTime(d.time, states[i].last_updated) ?? 0) < 0) return states;
    if (t) rememberRemoval(t, d.id, d.time);
    return i < 0 ? states : states.filter((e) => e.entity_id !== d.id);
  }
  if (t && !afterRemoval(t, d.id, d.next)) return states;
  if (i < 0) return [...states, d.next];
  if (
    (compareTime(d.next.last_updated, states[i].last_updated) ?? 0) < 0 ||
    entityEqual(states[i], d.next)
  )
    return states;
  const copy = states.slice();
  copy[i] = d.next;
  return copy;
}

const registryEvents: Record<number, string> = {
  2: "entity_registry_updated",
  3: "device_registry_updated",
  4: "area_registry_updated",
};
export function registryEvent(m: any) {
  return (
    m?.type === "event" &&
    Object.prototype.hasOwnProperty.call(registryEvents, m.id) &&
    registryEvents[m.id] === m.event?.event_type
  );
}

export type SyncStatus = "connecting" | "live" | "polling";
export type StreamControls = {
  adopt: (e: Entity) => void;
  resync: () => void;
  refresh: () => Promise<Entity[]>;
};
export function stream(
  p: Profile,
  onStates: (s: Entity[]) => void,
  onStatus: (s: SyncStatus) => void,
  onError: (msg: string) => void,
  diagnostic?: {
    socket?: (close: () => void) => void;
    event?: () => void;
    pong?: () => void;
    controls?: (c: StreamControls) => void;
    registry?: (kind: "change" | "fallback") => void;
    registryStatus?: (id: number, ok: boolean) => void;
  },
  dependencies: { read?: (p: Profile) => Promise<Entity[]>; socket?: (url: string) => any } = {},
) {
  const read = dependencies.read || loadStates,
    makeSocket = dependencies.socket || ((url: string) => new WebSocket(url));
  let stopped = false,
    generation = 0,
    ws: any,
    retry: any,
    deadline: any,
    heartbeat: any,
    poll: any,
    flush: any,
    ready = false,
    buffer: Delta[] = [],
    states: Entity[] = [],
    calibrating = false,
    calibration: Delta[] = [],
    lastCalibration = 0,
    hasSnapshot = false;
  const tombstones: Tombstones = new Map();
  let pendingPing = 0,
    pingAt = 0,
    serial = 10,
    failures = 0;
  let pendingRefresh: Promise<Entity[]> | null = null,
    baselinePending: Promise<Entity[]> | null = null,
    refreshTicket = 0;
  function clearSocket() {
    clearTimeout(deadline);
    clearInterval(heartbeat);
    clearTimeout(flush);
    flush = undefined;
    ready = false;
    buffer = [];
    calibrating = false;
    calibration = [];
    pendingRefresh = null;
    baselinePending = null;
    refreshTicket++;
    hasSnapshot = false;
    tombstones.clear();
    pendingPing = 0;
    const old = ws;
    ws = null;
    try {
      old?.close();
    } catch {}
  }
  function publish() {
    if (flush) return;
    flush = setTimeout(() => {
      flush = undefined;
      if (!stopped && ready) onStates(states);
    }, 180);
  }
  async function fallback() {
    if (stopped || ready) return;
    const g = generation;
    try {
      await refresh();
    } catch {
      if (!stopped && !ready && g === generation && !baselinePending)
        onError("状态连接失败，正在重试");
    }
  }
  function refresh(): Promise<Entity[]> {
    if (stopped) return Promise.reject(Error("同步已关闭"));
    if (baselinePending) return baselinePending;
    if (pendingRefresh) return pendingRefresh;
    const g = generation,
      liveAtStart = ready,
      ticket = ++refreshTicket;
    calibrating = true;
    calibration = [];
    const task = (async () => {
      try {
        const rows = await read(p);
        if (stopped) throw Error("同步已关闭");
        if (
          g !== generation ||
          ticket !== refreshTicket ||
          ready !== liveAtStart ||
          baselinePending
        ) {
          if (ready) return states;
          throw Error("连接已变化，请重试");
        }
        states = calibration.reduce(
          (acc, d) => merge(acc, d, tombstones),
          filterRemoved(rows, tombstones),
        );
        hasSnapshot = true;
        if (liveAtStart) {
          lastCalibration = Date.now();
          onStates(states);
          return states;
        }
        onStatus("polling");
        onStates(states);
        return states;
      } catch (x) {
        if (g === generation && ticket === refreshTicket && !stopped) {
          hasSnapshot = false;
          if (liveAtStart) reconnect(g);
        }
        throw x;
      } finally {
        if (g === generation && ticket === refreshTicket && !baselinePending) {
          calibrating = false;
          calibration = [];
        }
      }
    })();
    pendingRefresh = task;
    const clear = () => {
      if (pendingRefresh === task) pendingRefresh = null;
    };
    task.then(clear, clear);
    return task;
  }
  function reconnect(g: number) {
    if (stopped || g !== generation) return;
    generation++;
    clearSocket();
    failures++;
    onStatus("polling");
    fallback();
    clearTimeout(retry);
    retry = setTimeout(connect, Math.min(30000, 1000 * Math.pow(2, Math.min(failures, 5))));
  }
  function connect() {
    if (stopped) return;
    clearTimeout(retry);
    const g = ++generation;
    clearSocket();
    onStatus("connecting");
    let subscribed = false;
    try {
      ws = makeSocket(normalize(p.base).replace(/^http/, "ws") + "/api/websocket");
      deadline = setTimeout(() => reconnect(g), 15000);
      ws.onerror = () => reconnect(g);
      ws.onclose = () => reconnect(g);
      ws.onmessage = async (raw: any) => {
        if (stopped || g !== generation) return;
        try {
          const m = JSON.parse(raw);
          if (m.type === "auth_required")
            ws.send(JSON.stringify({ type: "auth", access_token: p.token }));
          else if (m.type === "auth_invalid") reconnect(g);
          else if (m.type === "auth_ok") {
            ws.send(
              JSON.stringify({ id: 1, type: "subscribe_events", event_type: "state_changed" }),
            );
            for (const id of [2, 3, 4])
              ws.send(
                JSON.stringify({ id, type: "subscribe_events", event_type: registryEvents[id] }),
              );
          } else if (
            m.type === "result" &&
            Object.prototype.hasOwnProperty.call(registryEvents, m.id)
          ) {
            diagnostic?.registryStatus?.(m.id, !!m.success);
            if (!m.success) diagnostic?.registry?.("fallback");
          } else if (registryEvent(m)) {
            diagnostic?.registry?.("change");
          } else if (m.type === "result" && m.id === 1 && !subscribed) {
            if (!m.success) {
              reconnect(g);
              return;
            }
            subscribed = true;
            pendingRefresh = null;
            refreshTicket++;
            calibrating = false;
            calibration = [];
            const task = (async () => {
              const baseline = await read(p);
              if (stopped || g !== generation) throw Error("连接已变化");
              states = buffer.reduce(
                (acc, d) => merge(acc, d, tombstones),
                filterRemoved(baseline, tombstones),
              );
              buffer = [];
              hasSnapshot = true;
              ready = true;
              failures = 0;
              lastCalibration = Date.now();
              clearTimeout(deadline);
              onStatus("live");
              onStates(states);
              return states;
            })();
            baselinePending = task;
            try {
              await task;
            } finally {
              if (baselinePending === task) baselinePending = null;
            }
            if (stopped || g !== generation) return;
            diagnostic?.socket?.(() => {
              if (!stopped && g === generation) reconnect(g);
            });
            heartbeat = setInterval(() => {
              if (stopped || g !== generation) return;
              if (pendingPing) {
                if (Date.now() - pingAt > 15000) reconnect(g);
                return;
              }
              if (Date.now() - lastCalibration > 60000) refresh().catch(() => {});
              pendingPing = ++serial;
              pingAt = Date.now();
              try {
                ws.send(JSON.stringify({ id: pendingPing, type: "ping" }));
              } catch {
                reconnect(g);
              }
            }, 10000);
          } else if (m.type === "pong" && m.id === pendingPing) {
            pendingPing = 0;
            diagnostic?.pong?.();
          } else {
            const d = decodeDelta(m);
            if (d) {
              if (ready) {
                if (calibrating) {
                  if (calibration.length >= 3000) {
                    reconnect(g);
                    return;
                  }
                  calibration.push(d);
                }
                const next = merge(states, d, tombstones);
                diagnostic?.event?.();
                if (next !== states) {
                  states = next;
                  publish();
                }
              } else if (subscribed) {
                if (buffer.length >= 3000) {
                  reconnect(g);
                  return;
                }
                buffer.push(d);
              }
            }
          }
        } catch {
          reconnect(g);
        }
      };
    } catch {
      reconnect(g);
    }
  }
  diagnostic?.controls?.({
    adopt: (e) => {
      if (stopped || !isEntity(e)) return;
      const delta = { id: e.entity_id, next: e };
      if (baselinePending) {
        if (buffer.length >= 3000) {
          reconnect(generation);
          return;
        }
        buffer.push(delta);
      }
      if (calibrating) {
        if (calibration.length >= 3000) {
          reconnect(generation);
          return;
        }
        calibration.push(delta);
      }
      if (hasSnapshot) {
        const next = merge(states, delta, tombstones);
        if (next !== states) {
          states = next;
          if (ready) publish();
          else onStates(states);
        }
      }
    },
    resync: () => {
      void refresh().catch(() => {});
    },
    refresh,
  });
  connect();
  poll = setInterval(fallback, 6000);
  return () => {
    stopped = true;
    generation++;
    clearTimeout(retry);
    clearInterval(poll);
    clearSocket();
  };
}
export type HistoryRow = { time: string; state: string };
export function parseHistory(raw: any): HistoryRow[] {
  if (!Array.isArray(raw) || raw.some((x) => !Array.isArray(x)))
    throw Error("历史记录响应格式异常");
  return (raw[0] || [])
    .flatMap((x: any) => {
      const time = x?.last_changed || x?.last_updated;
      if (typeof x?.state !== "string" || !Number.isFinite(Date.parse(time))) return [];
      return [{ time, state: x.state }];
    })
    .sort((a: HistoryRow, b: HistoryRow) => Date.parse(a.time) - Date.parse(b.time));
}
export async function history(p: Profile, id: string, hours: number) {
  if (![6, 24, 168].includes(hours) || !/^[-a-z0-9_]+\.[-a-z0-9_]+$/.test(id))
    throw Error("历史查询参数无效");
  const end = new Date(),
    start = new Date(end.getTime() - hours * 3600000);
  return parseHistory(
    await request(
      p,
      "/history/period/" +
        encodeURIComponent(start.toISOString()) +
        "?filter_entity_id=" +
        encodeURIComponent(id) +
        "&end_time=" +
        encodeURIComponent(end.toISOString()) +
        "&minimal_response&no_attributes",
    ),
  );
}

type Listener = {
  states: (rows: Entity[]) => void;
  status: (status: SyncStatus) => void;
  error: (msg: string) => void;
  registry?: (kind: "change" | "fallback") => void;
};
export function makeSharedStream(factory: typeof stream = stream) {
  const sessions = new Map<
    string,
    {
      token: string;
      listeners: Set<Listener>;
      rows: Entity[] | null;
      status: SyncStatus;
      error: string;
      controls: StreamControls | null;
      registryFallback: boolean;
      stop: () => void;
    }
  >();
  function subscribe(p: Profile, l: Listener, onControls?: (c: StreamControls) => void) {
    const key = p.base + "\n" + p.token;
    let session = sessions.get(key);
    if (!session) {
      const x = {
        token: p.token,
        listeners: new Set<Listener>(),
        rows: null as Entity[] | null,
        status: "connecting" as SyncStatus,
        error: "",
        controls: null as StreamControls | null,
        registryFallback: false,
        stop: () => {},
      };
      session = x;
      sessions.set(key, x);
      x.listeners.add(l);
      try {
        x.stop = factory(
          p,
          (rows) => {
            x.rows = rows;
            x.error = "";
            for (const listener of [...x.listeners]) {
              try {
                listener.states(rows);
                listener.error("");
              } catch {}
            }
          },
          (status) => {
            x.status = status;
            if (status !== "live") x.rows = null;
            for (const listener of [...x.listeners])
              try {
                listener.status(status);
              } catch {}
          },
          (error) => {
            x.error = error;
            if (error) x.rows = null;
            for (const listener of [...x.listeners])
              try {
                listener.error(error);
              } catch {}
          },
          {
            controls: (c) => {
              x.controls = c;
            },
            registry: (kind) => {
              if (kind === "fallback") x.registryFallback = true;
              for (const listener of [...x.listeners])
                try {
                  listener.registry?.(kind);
                } catch {}
            },
          },
        );
      } catch (err) {
        sessions.delete(key);
        x.listeners.clear();
        throw err;
      }
    } else {
      session.listeners.add(l);
      l.status(session.status);
      if (session.rows && session.status !== "connecting" && !session.error) l.states(session.rows);
      l.error(session.error);
      if (session.registryFallback) l.registry?.("fallback");
    }
    const x = session;
    if (x.controls) onControls?.(x.controls);
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      x.listeners.delete(l);
      if (!x.listeners.size) {
        sessions.delete(key);
        x.stop();
      }
    };
  }
  function current(p: Profile) {
    const x = sessions.get(p.base + "\n" + p.token);
    return x ? { rows: x.rows, status: x.status, error: x.error } : null;
  }
  function adopt(p: Profile, e: Entity) {
    const x = sessions.get(p.base + "\n" + p.token);
    x?.controls?.adopt(e);
  }
  return { subscribe, adopt, current };
}
const shared = makeSharedStream();
export const sharedStream = (
  p: Profile,
  onStates: Listener["states"],
  onStatus: Listener["status"],
  onError: Listener["error"],
  onControls?: (c: StreamControls) => void,
  onRegistry?: Listener["registry"],
) =>
  shared.subscribe(
    p,
    { states: onStates, status: onStatus, error: onError, registry: onRegistry },
    onControls,
  );
export const adoptShared = (p: Profile, e: Entity) => shared.adopt(p, e);
export const sharedSnapshot = (p: Profile) => shared.current(p);
