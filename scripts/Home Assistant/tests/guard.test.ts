import { Entity } from "../api";
import { Storage, makeJournal } from "../guard";

export function journalTests() {
  const mem = new Map<string, string>(),
    store: Storage = {
      get: (k) => mem.get(k),
      set: (k, v) => {
        mem.set(k, v);
        return true;
      },
    },
    j = makeJournal(store),
    p = { base: "http://audit.invalid", token: "test" },
    q = { base: "http://other.invalid", token: "test" },
    a: Entity = { entity_id: "switch.a", state: "off", attributes: {} },
    b = { ...a, entity_id: "switch.b" },
    s: any = {
      registry: [
        { entity_id: a.entity_id, device_id: "device_a" },
        { entity_id: b.entity_id, device_id: "device_a" },
      ],
    },
    r = j.beginDevice(p, s, a);
  let blocked = false;
  try {
    j.beginDevice(p, s, b);
  } catch {
    blocked = true;
  }
  const durable = makeJournal(store).device(p, s, b)?.entity === a.entity_id,
    isolation = !j.device(q, s, b);
  const f = j.beginFlow(p, "add", "midea_auto_cloud", "flow1");
  let flowBlocked = false;
  try {
    j.beginFlow(p, "add", "midea_auto_cloud");
  } catch {
    flowBlocked = true;
  }
  j.clear(p, r);
  const independent = !!j.flow(p, "add", "midea_auto_cloud") && !j.device(p, s, a);
  j.clear(p, f);
  let storageBlocked = false;
  try {
    makeJournal({ get: () => null, set: () => false }).beginDevice(p, s, a);
  } catch {
    storageBlocked = true;
  }
  let corruptBlocked = false;
  try {
    makeJournal({ get: () => "{", set: () => true }).device(p, s, a);
  } catch {
    corruptBlocked = true;
  }
  return {
    journalSameDevice: blocked,
    journalDurable: durable,
    journalServerIsolation: isolation,
    journalFlowGuard: flowBlocked,
    journalIndependent: independent,
    journalClear: j.read(p).length === 0,
    journalStorageFailure: storageBlocked,
    journalCorruptionBlocked: corruptBlocked,
  };
}
