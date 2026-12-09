// Local display preferences only. Never reads or writes authentication or pending-operation keys.
export type LocalLayout = { id: string; title: string; entities: string[] };
export type DisplayPrefs = Record<string, "show" | "hide">;
export type LocalPreset = {
  aliases: Record<string, string>;
  auxPrefixes: string[];
  hiddenMedia: string[];
};
export type LocalPrefs = {
  favorites: string[];
  display: DisplayPrefs;
  layouts: LocalLayout[];
  custom?: LocalPreset;
};
export type Store = {
  get: (k: string) => string | null | undefined;
  set: (k: string, v: string) => boolean;
  remove: (k: string) => void;
};
const store: Store = {
  get: (k) => Keychain.get(k),
  set: (k, v) => Keychain.set(k, v),
  remove: (k) => {
    Keychain.remove(k);
  },
};
const idOK = (x: any) =>
  typeof x === "string" && x.length <= 255 && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(x);
function object(x: any) {
  return x && typeof x === "object" && !Array.isArray(x);
}
export function validateLocalLayouts(rows: any): LocalLayout[] {
  if (!Array.isArray(rows) || rows.length > 40) throw Error("布局格式无效");
  const seen = new Set<string>();
  return rows.map((x) => {
    if (
      !object(x) ||
      Object.keys(x).some((k) => !["id", "title", "entities"].includes(k)) ||
      typeof x.id !== "string" ||
      x.id.length > 128 ||
      !/^[a-zA-Z0-9_-]+$/.test(x.id) ||
      seen.has(x.id) ||
      typeof x.title !== "string" ||
      !x.title.trim() ||
      x.title.length > 80 ||
      !Array.isArray(x.entities) ||
      x.entities.length > 300 ||
      x.entities.some((id: any) => !idOK(id))
    )
      throw Error("布局字段无效");
    seen.add(x.id);
    return { id: x.id, title: x.title.trim(), entities: [...new Set<string>(x.entities)] };
  });
}
function validatePreset(x: any): LocalPreset {
  if (
    !object(x) ||
    Object.keys(x).sort().join(",") !== "aliases,auxPrefixes,hiddenMedia" ||
    !object(x.aliases) ||
    Object.keys(x.aliases).length > 1000 ||
    Object.entries(x.aliases).some(
      ([k, v]) => !idOK(k) || typeof v !== "string" || v.length > 160,
    ) ||
    !Array.isArray(x.auxPrefixes) ||
    x.auxPrefixes.length > 1000 ||
    x.auxPrefixes.some(
      (v: any) => typeof v !== "string" || v.length > 160 || !/^[a-z0-9_]+$/.test(v),
    ) ||
    !Array.isArray(x.hiddenMedia) ||
    x.hiddenMedia.length > 1000 ||
    x.hiddenMedia.some((v: any) => !idOK(v))
  )
    throw Error("本机设备显示规则无效");
  return {
    aliases: Object.fromEntries(Object.entries(x.aliases)) as Record<string, string>,
    auxPrefixes: [...new Set<string>(x.auxPrefixes)],
    hiddenMedia: [...new Set<string>(x.hiddenMedia)],
  };
}
export function validatePrefs(x: any): LocalPrefs {
  if (
    !object(x) ||
    !["display,favorites,layouts", "custom,display,favorites,layouts"].includes(
      Object.keys(x).sort().join(","),
    ) ||
    !Array.isArray(x.favorites) ||
    x.favorites.length > 10000 ||
    x.favorites.some((v: any) => !idOK(v)) ||
    !object(x.display) ||
    Object.keys(x.display).length > 10000 ||
    Object.entries(x.display).some(([k, v]) => !idOK(k) || !["show", "hide"].includes(v as string))
  )
    throw Error("备份中的收藏或显示偏好无效");
  return {
    favorites: [...new Set<string>(x.favorites)],
    display: Object.fromEntries(Object.entries(x.display)) as DisplayPrefs,
    layouts: validateLocalLayouts(x.layouts),
    ...(x.custom === undefined ? {} : { custom: validatePreset(x.custom) }),
  };
}
export function makePreferences(s: Store = store) {
  const key = (base: string) => "ha.preferences.v1." + base;
  function read(base: string): LocalPrefs {
    const raw = s.get(key(base));
    if (raw != null) {
      const x = JSON.parse(raw);
      if (x?.version !== 1 || Object.keys(x).sort().join(",") !== "data,version")
        throw Error("本机偏好版本不支持");
      return validatePrefs(x.data);
    }
    return validatePrefs({
      favorites: JSON.parse(s.get("ha.favorites." + base) || "[]"),
      display: JSON.parse(s.get("ha.display." + base) || "{}"),
      layouts: JSON.parse(s.get("ha.layout." + base) || "[]"),
    });
  }
  function replace(base: string, data: LocalPrefs) {
    const clean = validatePrefs(data),
      k = key(base),
      previous = s.get(k),
      next = JSON.stringify({ version: 1, data: clean });
    if (next === previous) return clean;
    try {
      if (!s.set(k, next) || s.get(k) !== next) throw Error("本机偏好保存或回读失败");
    } catch (e) {
      try {
        if (previous == null) s.remove(k);
        else if (!s.set(k, previous)) throw Error("rollback");
        if ((s.get(k) ?? null) !== (previous ?? null)) throw Error("rollback");
      } catch {
        throw Error("偏好写入失败且回退未核实，请保留备份并检查本机存储");
      }
      throw e;
    }
    return clean;
  }
  function patch(base: string, changes: Partial<LocalPrefs>) {
    return replace(base, { ...read(base), ...changes });
  }
  return { read, replace, patch };
}
export const preferences = makePreferences();
const emptyPreset: LocalPreset = { aliases: {}, auxPrefixes: [], hiddenMedia: [] };
let activeBase = "",
  cachedPreset = emptyPreset;
export function activatePreset(base: string, force = false) {
  if (activeBase === base && !force) return;
  activeBase = base;
  try {
    cachedPreset = base ? preferences.read(base).custom || emptyPreset : emptyPreset;
  } catch {
    cachedPreset = emptyPreset;
  }
}
export const currentPreset = () => cachedPreset;
export function encodeBackup(data: LocalPrefs) {
  return JSON.stringify(
    { format: "ha-scripting-preferences", version: 1, data: validatePrefs(data) },
    null,
    2,
  );
}
export function decodeBackup(raw: string) {
  if (typeof raw !== "string" || raw.length > 2000000) throw Error("备份为空或超出大小限制");
  let x: any;
  try {
    x = JSON.parse(raw);
  } catch {
    throw Error("备份不是有效 JSON");
  }
  if (
    !object(x) ||
    Object.keys(x).sort().join(",") !== "data,format,version" ||
    x.format !== "ha-scripting-preferences" ||
    x.version !== 1
  )
    throw Error("不支持的备份格式或版本");
  return validatePrefs(x.data);
}
