import { Path } from "scripting";
import { T9_BRIDGE_LUA } from "./T9BridgeAsset";
import type { StartupTrace } from "../../keyboard/runtime/StartupTrace";

const TARGET_SCHEMA_ID = "wanxiang_t9";
const BRIDGE_FILENAME = "t9_bridge.lua";
const PROCESSOR_COMPONENT = "lua_processor@*t9_bridge*processor";
const FILTER_COMPONENT = "lua_filter@*t9_bridge*filter";
const PROCESSOR_PATCH_PREFIX = "engine/processors/@before ";
const FILTER_PATCH_PREFIX = "engine/filters/@before ";
const RUNTIME_MARKER_KEY = "rime_input_method_t9_bridge_runtime_v1";
const RUNTIME_MARKER_VERSION = 2;
// Detect bundled Lua changes even when the installed files have not changed.
function assetFingerprint(): string {
  let hash = 2166136261;
  for (let i = 0; i < T9_BRIDGE_LUA.length; i++) {
    hash = Math.imul(hash ^ T9_BRIDGE_LUA.charCodeAt(i), 16777619);
  }
  return `${T9_BRIDGE_LUA.length}:${(hash >>> 0).toString(16)}`;
}
const SHARED_STORAGE_OPTIONS = { shared: true } as const;

export type T9BridgeRuntimeResult = {
  ready: boolean;
  changed: boolean;
};

type FileStamp = {
  size: number;
  modificationDate: number;
};

type RuntimeMarker = {
  version: number;
  asset: string;
  lua: FileStamp;
  custom: FileStamp;
};

type RimePaths = {
  rootDir: string;
  sharedDataDir: string;
  userDataDir: string;
};

function storageApi(): any {
  return (globalThis as any).Storage;
}

function readRuntimeMarker(): RuntimeMarker | null {
  const storage = storageApi();
  if (!storage) return null;
  try {
    const raw = typeof storage.get === "function"
      ? storage.get(RUNTIME_MARKER_KEY, SHARED_STORAGE_OPTIONS)
      : typeof storage.getString === "function"
      ? storage.getString(RUNTIME_MARKER_KEY, SHARED_STORAGE_OPTIONS)
      : null;
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!value || typeof value !== "object" || value.version !== RUNTIME_MARKER_VERSION || value.asset !== assetFingerprint()) return null;
    const lua = value.lua;
    const custom = value.custom;
    if (!lua || !custom) return null;
    if (!Number.isFinite(lua.size) || !Number.isFinite(lua.modificationDate)) return null;
    if (!Number.isFinite(custom.size) || !Number.isFinite(custom.modificationDate)) return null;
    return {
      version: RUNTIME_MARKER_VERSION,
      asset: value.asset,
      lua: { size: Number(lua.size), modificationDate: Number(lua.modificationDate) },
      custom: { size: Number(custom.size), modificationDate: Number(custom.modificationDate) }
    };
  } catch {
    return null;
  }
}

function writeRuntimeMarker(marker: RuntimeMarker): void {
  const storage = storageApi();
  if (!storage) return;
  try {
    if (typeof storage.set === "function") {
      storage.set(RUNTIME_MARKER_KEY, marker, SHARED_STORAGE_OPTIONS);
      return;
    }
    if (typeof storage.setString === "function") {
      storage.setString(RUNTIME_MARKER_KEY, JSON.stringify(marker), SHARED_STORAGE_OPTIONS);
    }
  } catch {}
}

async function fileStamp(fm: any, path: string): Promise<FileStamp | null> {
  try {
    const stat = typeof fm.statSync === "function"
      ? fm.statSync(path)
      : typeof fm.stat === "function"
      ? await fm.stat(path)
      : null;
    if (!stat || stat.type === "notFound") return null;
    const size = Number(stat.size);
    const modificationDate = Number(stat.modificationDate);
    if (!Number.isFinite(size) || !Number.isFinite(modificationDate)) return null;
    return { size, modificationDate };
  } catch {
    return null;
  }
}

function sameStamp(left: FileStamp | null, right: FileStamp | null): boolean {
  return Boolean(left && right && left.size === right.size && left.modificationDate === right.modificationDate);
}

function rimePaths(): RimePaths {
  const fm = (globalThis as any).FileManager;
  const rime = (globalThis as any).Rime;
  const sharedDataDir = String(rime?.sharedDataDir ?? "").trim();
  const userDataDir = String(rime?.userDataDir ?? "").trim();
  if (sharedDataDir || userDataDir) {
    const rootDir = String(Path.dirname(sharedDataDir || userDataDir)).trim();
    return {
      rootDir,
      sharedDataDir: sharedDataDir || String(Path.join(rootDir, "shared")).trim(),
      userDataDir: userDataDir || String(Path.join(rootDir, "user")).trim(),
    };
  }

  const appGroupDocumentsDirectory = String(fm?.appGroupDocumentsDirectory ?? "").trim();
  if (!appGroupDocumentsDirectory) return { rootDir: "", sharedDataDir: "", userDataDir: "" };
  const appGroupRoot = String(Path.dirname(appGroupDocumentsDirectory)).trim();
  const rootDir = String(Path.join(appGroupRoot, "Rime")).trim();
  return {
    rootDir,
    sharedDataDir: String(Path.join(rootDir, "shared")).trim(),
    userDataDir: String(Path.join(rootDir, "user")).trim(),
  };
}

async function exists(fm: any, path: string): Promise<boolean | null> {
  try {
    if (typeof fm.existsSync === "function") return Boolean(fm.existsSync(path));
    if (typeof fm.fileExists === "function") return Boolean(fm.fileExists(path));
    if (typeof fm.exists === "function") return Boolean(await fm.exists(path));
  } catch { return null; }
  return null;
}

async function mkdir(fm: any, path: string): Promise<boolean> {
  try {
    const present = await exists(fm, path);
    if (present === null) return false;
    if (present) return true;
    if (typeof fm.createDirectorySync === "function") {
      fm.createDirectorySync(path);
      return true;
    }
    if (typeof fm.createDirectory === "function") {
      await fm.createDirectory(path);
      return true;
    }
  } catch {}
  return (await exists(fm, path)) === true;
}

async function readText(fm: any, path: string): Promise<string | null> {
  try {
    const present = await exists(fm, path);
    if (present === null) return null;
    if (!present) return "";
    if (typeof fm.readAsStringSync === "function") return String(fm.readAsStringSync(path, "utf-8") ?? "");
    if (typeof fm.readAsString === "function") return String(await fm.readAsString(path, "utf-8") ?? "");
  } catch {}
  return null;
}

async function writeText(fm: any, path: string, value: string): Promise<boolean> {
  try {
    if (typeof fm.writeAsStringSync === "function") {
      fm.writeAsStringSync(path, value);
      return true;
    }
    if (typeof fm.writeAsString === "function") {
      await fm.writeAsString(path, value);
      return true;
    }
    if (typeof fm.writeString === "function") {
      await fm.writeString(path, value);
      return true;
    }
  } catch {}
  return false;
}

function hasComponent(text: string, component: string): boolean {
  return String(text ?? "").split("\n").some((line) => {
    const trimmed = line.trim();
    return !trimmed.startsWith("#") && trimmed.includes(component);
  });
}

function nextPatchIndex(text: string, section: "processors" | "filters"): number {
  const used = new Set<number>();
  const pattern = section === "processors"
    ? /engine\/processors\/@before\s+(\d+)/
    : /engine\/filters\/@before\s+(\d+)/;
  for (const line of String(text ?? "").split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) continue;
    const match = trimmed.match(pattern);
    if (match) used.add(Number(match[1]));
  }
  let index = 0;
  while (used.has(index)) index += 1;
  return index;
}

function ensureRegistration(customText: string): { changed: boolean; text: string } {
  const normalized = String(customText ?? "").replace(/\r\n?/g, "\n");
  if (/^[ \t]*patch:[ \t]*\S+/m.test(normalized)) {
    throw new Error("wanxiang_t9.custom.yaml 使用了行内 patch，无法安全注册九键输入桥");
  }

  const additions: string[] = [];
  if (!hasComponent(normalized, PROCESSOR_COMPONENT)) {
    additions.push(`  "${PROCESSOR_PATCH_PREFIX}${nextPatchIndex(normalized, "processors")}": ${PROCESSOR_COMPONENT}`);
  }
  if (!hasComponent(normalized, FILTER_COMPONENT)) {
    additions.push(`  "${FILTER_PATCH_PREFIX}${nextPatchIndex(normalized, "filters")}": ${FILTER_COMPONENT}`);
  }
  if (additions.length === 0) return { changed: false, text: normalized };

  if (/^patch:[ \t]*$/m.test(normalized)) {
    return {
      changed: true,
      text: normalized.replace(/^patch:[ \t]*$/m, (header) => `${header}\n${additions.join("\n")}`),
    };
  }

  const prefix = normalized.trimEnd();
  return {
    changed: true,
    text: `${prefix}${prefix ? "\n\n" : ""}patch:\n${additions.join("\n")}\n`,
  };
}

export async function prepareT9BridgeRuntime(trace?: StartupTrace | null, options?: { forceDeploy?: boolean }): Promise<T9BridgeRuntimeResult> {
  const fm = (globalThis as any).FileManager;
  const rime = (globalThis as any).Rime;
  if (!fm || !rime) return { ready: false, changed: false };

  const paths = rimePaths();
  if (!paths.userDataDir || !paths.sharedDataDir) return { ready: false, changed: false };

  const luaDir = String(Path.join(paths.userDataDir, "lua")).trim();
  const luaPath = String(Path.join(luaDir, BRIDGE_FILENAME)).trim();
  const customPath = String(Path.join(paths.sharedDataDir, `${TARGET_SCHEMA_ID}.custom.yaml`)).trim();

  // Fast path: after one verified installation, compare only file metadata.
  // Full file contents are read again whenever either file changes.
  const marker = readRuntimeMarker();
  trace?.mark(marker ? "t9.marker.present" : "t9.marker.missing");
  if (marker) {
    trace?.mark("t9.stat.begin");
    const [luaStamp, customStamp] = await Promise.all([
      fileStamp(fm, luaPath),
      fileStamp(fm, customPath)
    ]);
    if (!options?.forceDeploy && sameStamp(luaStamp, marker.lua) && sameStamp(customStamp, marker.custom)) {
      trace?.mark("t9.fastpath");
      return { ready: true, changed: false };
    }
    trace?.mark("t9.stat.stale");
  }

  if (!(await mkdir(fm, paths.userDataDir)) || !(await mkdir(fm, luaDir)) || !(await mkdir(fm, paths.sharedDataDir))) {
    return { ready: false, changed: false };
  }

  trace?.mark("t9.repair.begin");
  let luaChanged = false;
  const oldLua = await readText(fm, luaPath);
  if (oldLua === null) throw new Error("无法读取当前九键 Lua 配置，已取消覆盖");
  if (oldLua !== T9_BRIDGE_LUA) {
    if (!(await writeText(fm, luaPath, T9_BRIDGE_LUA))) return { ready: false, changed: false };
    luaChanged = true;
  }

  const before = await readText(fm, customPath);
  if (before === null) throw new Error("无法读取当前九键自定义配置，已取消覆盖");
  const registration = ensureRegistration(before);
  if (registration.changed && !(await writeText(fm, customPath, registration.text))) {
    return { ready: false, changed: false };
  }

  let changed = luaChanged || registration.changed;
  // A missing/stale marker may also mean a previous deploy was interrupted
  // after writing files. Re-deploy before recording a successful marker.
  if (options?.forceDeploy || changed || !marker || !(sameStamp(await fileStamp(fm, luaPath), marker.lua) && sameStamp(await fileStamp(fm, customPath), marker.custom))) {
    if (typeof rime.deploy !== "function") throw new Error("当前 Scripting Rime API 不支持 deploy，无法启用九键输入桥");
    trace?.mark("t9.deploy.begin");
    await rime.deploy({ fullCheck: false });
    trace?.mark("t9.deploy.end");
    changed = true;
  }

  const [luaStamp, customStamp] = await Promise.all([
    fileStamp(fm, luaPath),
    fileStamp(fm, customPath)
  ]);
  if (luaStamp && customStamp) {
    writeRuntimeMarker({
      version: RUNTIME_MARKER_VERSION,
      asset: assetFingerprint(),
      lua: luaStamp,
      custom: customStamp
    });
  }

  trace?.mark(changed ? "t9.repair.changed" : "t9.repair.unchanged");
  return { ready: true, changed };
}
