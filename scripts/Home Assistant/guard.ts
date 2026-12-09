import { Profile, Snapshot, Entity, isEntity, unavailable, request, registryFor } from "./api";
export type PendingRecord = {
  kind: "device" | "flow";
  target: string;
  entity?: string;
  device?: string;
  flowId?: string;
  stamp: number;
};
export type Storage = {
  get: (key: string) => string | null | undefined;
  set: (key: string, value: string) => boolean;
};
const storage: Storage = {
  get: (key) => Keychain.get(key),
  set: (key, value) => Keychain.set(key, value),
};
const validEntity = (s: any) => typeof s === "string" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(s);
const validId = (s: any) => typeof s === "string" && /^[a-zA-Z0-9_-]+$/.test(s);
function validRecord(x: any): x is PendingRecord {
  return (
    !!x &&
    Number.isFinite(x.stamp) &&
    ((x.kind === "device" &&
      validEntity(x.entity) &&
      x.target === x.entity &&
      (!x.device || validId(x.device))) ||
      (x.kind === "flow" &&
        typeof x.target === "string" &&
        /^(add|options):[a-zA-Z0-9_-]+$/.test(x.target) &&
        (!x.flowId || validId(x.flowId))))
  );
}
export function makeJournal(store: Storage = storage) {
  const key = (p: Profile) => "ha.pending.v1." + p.base;
  function read(p: Profile): PendingRecord[] {
    const raw = store.get(key(p));
    if (raw == null) return [];
    let rows: any;
    try {
      rows = JSON.parse(raw);
    } catch {
      throw Error("本机待核实记录损坏，控制暂停");
    }
    if (
      !Array.isArray(rows) ||
      rows.length > 1000 ||
      rows.some((x) => !validRecord(x)) ||
      new Set(rows.map((x) => x.kind + ":" + x.target)).size !== rows.length
    )
      throw Error("本机待核实记录无效，控制暂停");
    return rows;
  }
  function write(p: Profile, rows: PendingRecord[]) {
    if (rows.length > 1000 || !store.set(key(p), JSON.stringify(rows)))
      throw Error("无法保存操作保护记录，操作暂停");
  }
  function device(p: Profile, s: Snapshot, e: Entity) {
    const id = registryFor(s, e.entity_id)?.device_id;
    return read(p).find(
      (x) => x.kind === "device" && (x.entity === e.entity_id || (!!id && x.device === id)),
    );
  }
  function flow(p: Profile, kind: "add" | "options", handler: string) {
    return read(p).find((x) => x.kind === "flow" && x.target === kind + ":" + handler);
  }
  function beginDevice(p: Profile, s: Snapshot, e: Entity) {
    if (device(p, s, e)) throw Error("此设备存在未核实操作，请进入详情确认");
    const r: PendingRecord = {
      kind: "device",
      target: e.entity_id,
      entity: e.entity_id,
      device: s.registry.find((x) => x.entity_id === e.entity_id)?.device_id || undefined,
      stamp: Date.now(),
    };
    if (!validRecord(r)) throw Error("设备标识无效");
    write(p, [...read(p), r]);
    return r;
  }
  function beginFlow(p: Profile, kind: "add" | "options", handler: string, flowId?: string) {
    if (flow(p, kind, handler)) throw Error("此配置存在未核实提交，请先确认");
    const r: PendingRecord = {
      kind: "flow",
      target: kind + ":" + handler,
      flowId,
      stamp: Date.now(),
    };
    if (!validRecord(r)) throw Error("配置流程标识无效");
    write(p, [...read(p), r]);
    return r;
  }
  function clear(p: Profile, r: PendingRecord) {
    const rows = read(p),
      existing = rows.find((x) => x.kind === r.kind && x.target === r.target);
    if (!existing) return;
    if (existing.stamp !== r.stamp) throw Error("待核实记录已变化，请重新读取");
    write(
      p,
      rows.filter((x) => x !== existing),
    );
  }
  return { read, device, flow, beginDevice, beginFlow, clear };
}
export const journal = makeJournal();
export function deviceGuardMessage(p: Profile, s: Snapshot, e: Entity) {
  try {
    const r = journal.device(p, s, e);
    return r ? "存在未核实操作（" + r.entity + "），请确认设备实际状态后重新读取。" : "";
  } catch (x: any) {
    return String(x?.message || x);
  }
}
export async function verifyPendingDevice(p: Profile, r: PendingRecord) {
  if (r.kind !== "device" || !r.entity) throw Error("待核实设备无效");
  const e = await request(p, "/states/" + encodeURIComponent(r.entity));
  if (!isEntity(e) || e.entity_id !== r.entity || unavailable(e))
    throw Error("原操作实体当前不可核实");
  return e;
}
