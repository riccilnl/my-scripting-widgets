import {
  Store,
  makePreferences,
  LocalPrefs,
  decodeBackup,
  encodeBackup,
  validatePrefs,
} from "../preferences";

export function backupTests() {
  const mem = new Map<string, string>(),
    s: Store = {
      get: (k) => mem.get(k),
      set: (k, v) => {
        mem.set(k, v);
        return true;
      },
      remove: (k) => {
        mem.delete(k);
      },
    },
    p = makePreferences(s),
    base = "http://fixture.invalid",
    other = "http://other.invalid",
    d: LocalPrefs = {
      favorites: ["light.a"],
      display: { "light.a": "hide" },
      layouts: [{ id: "a", title: "房间", entities: ["light.a"] }],
    };
  mem.set("ha.favorites." + base, '["light.a"]');
  mem.set("ha.display." + base, '{"light.a":"hide"}');
  mem.set("ha.layout." + base, JSON.stringify(d.layouts));
  mem.set("ha.native.profile.v1", "unchanged");
  mem.set("ha.pending.v1." + base, "unchanged");
  const legacy = JSON.stringify(p.read(base)) === JSON.stringify(d),
    round = JSON.stringify(decodeBackup(encodeBackup(d))) === JSON.stringify(d);
  p.patch(base, { favorites: ["switch.a"] });
  const preserved =
      p.read(base).layouts[0].id === "a" && p.read(base).display["light.a"] === "hide",
    isolated = p.read(other).favorites.length === 0;
  p.replace(base, decodeBackup(encodeBackup(d)));
  let unknown = false,
    invalid = false,
    secret = false;
  try {
    decodeBackup(encodeBackup(d).replace('"version": 1', '"version": 2'));
  } catch {
    unknown = true;
  }
  try {
    validatePrefs({ ...d, display: { "../bad": "show" } });
  } catch {
    invalid = true;
  }
  try {
    validatePrefs({ ...d, token: "secret" });
  } catch {
    secret = true;
  }
  let rollback = false;
  const faulty = makePreferences({
    get: (k) => mem.get(k),
    set: (k, v) => {
      mem.set(k, v);
      return !v.includes("switch.fail");
    },
    remove: s.remove,
  });
  try {
    faulty.patch(base, { favorites: ["switch.fail"] });
  } catch {
    rollback = JSON.stringify(p.read(base)) === JSON.stringify(d);
  }
  return {
    prefsLegacy: legacy,
    prefsRoundTrip: round,
    prefsPatchPreserve: preserved,
    prefsIsolation: isolated,
    prefsVersionReject: unknown,
    prefsInvalidReject: invalid,
    prefsUnknownFieldReject: secret,
    prefsRollback: rollback,
    prefsProtectedKeys:
      mem.get("ha.native.profile.v1") === "unchanged" &&
      mem.get("ha.pending.v1." + base) === "unchanged",
  };
}
