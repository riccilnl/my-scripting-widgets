import { Path } from "scripting";
import { TYPO_CORRECTOR_LUA, TYPO_CORRECTOR_FINGERPRINT } from "./CorrectionAsset";
import type { StartupTrace } from "../../keyboard/runtime/StartupTrace";

// Installs the 26-key typo-correction Lua translator into every installed
// qwerty schema. Unlike the T9 bridge this is an enhancement only: every
// failure path returns ready=false and the keyboard keeps working without it.

const CORRECTOR_FILENAME = "typo_corrector.lua";
const TRANSLATOR_COMPONENT = "lua_translator@*typo_corrector";
const FILTER_COMPONENT = "lua_filter@*typo_corrector*preferred_filter";
const RUNTIME_MARKER_KEY = "rime_input_method_typo_corrector_runtime_v1";
const RUNTIME_MARKER_VERSION = 2;
const SHARED_STORAGE_OPTIONS = { shared: true } as const;

export type CorrectionRuntimeResult = {
  ready: boolean;
  changed: boolean;
};

type FileStamp = { size: number; modificationDate: number };
type RuntimeMarker = {
  version: number;
  asset: string;
  lua: FileStamp;
  customs: Record<string, FileStamp>;
  litePredictorInstalled?: boolean;
};

function storageApi(): any {
  return (globalThis as any).Storage;
}

function validStamp(value: any): FileStamp | null {
  if (!value || typeof value !== "object") return null;
  const size = Number(value.size);
  const modificationDate = Number(value.modificationDate);
  if (!Number.isFinite(size) || !Number.isFinite(modificationDate)) return null;
  return { size, modificationDate };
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
    if (!value || typeof value !== "object" || value.version !== RUNTIME_MARKER_VERSION) return null;
    if (value.asset !== TYPO_CORRECTOR_FINGERPRINT) return null;
    const lua = validStamp(value.lua);
    if (!lua || !value.customs || typeof value.customs !== "object") return null;
    const customs: Record<string, FileStamp> = {};
    for (const [id, stamp] of Object.entries(value.customs)) {
      const valid = validStamp(stamp);
      if (!valid) return null;
      customs[id] = valid;
    }
    return { version: RUNTIME_MARKER_VERSION, asset: value.asset, lua, customs, litePredictorInstalled: value.litePredictorInstalled === true };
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
    return validStamp(stat);
  } catch {
    return null;
  }
}

function sameStamp(left: FileStamp | null, right: FileStamp | null): boolean {
  return Boolean(left && right && left.size === right.size && left.modificationDate === right.modificationDate);
}

function rimePaths(): { sharedDataDir: string; userDataDir: string } {
  const fm = (globalThis as any).FileManager;
  const rime = (globalThis as any).Rime;
  const sharedDataDir = String(rime?.sharedDataDir ?? "").trim();
  const userDataDir = String(rime?.userDataDir ?? "").trim();
  if (sharedDataDir || userDataDir) {
    const rootDir = String(Path.dirname(sharedDataDir || userDataDir)).trim();
    return {
      sharedDataDir: sharedDataDir || String(Path.join(rootDir, "shared")).trim(),
      userDataDir: userDataDir || String(Path.join(rootDir, "user")).trim()
    };
  }
  const appGroupDocumentsDirectory = String(fm?.appGroupDocumentsDirectory ?? "").trim();
  if (!appGroupDocumentsDirectory) return { sharedDataDir: "", userDataDir: "" };
  const rootDir = String(Path.join(String(Path.dirname(appGroupDocumentsDirectory)).trim(), "Rime")).trim();
  return {
    sharedDataDir: String(Path.join(rootDir, "shared")).trim(),
    userDataDir: String(Path.join(rootDir, "user")).trim()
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

export function ensureCorrectionRegistration(customText: string, predictionSchema = ""): { changed: boolean; text: string } {
  const normalized = String(customText ?? "").replace(/\r\n?/g, "\n");
  const custom = normalized.split("\n").map(line => line.replace(/(?:^|\s)#.*$/, "")).join("\n");
  const base = predictionSchema.split("\n").map(line => line.replace(/(?:^|\s)#.*$/, "")).join("\n");
  const entries: [string, string][] = [["translators", TRANSLATOR_COMPONENT], ["filters", FILTER_COMPONENT]];
  if (predictionSchema) entries.push(
    ["processors", "lua_processor@*wanxiang.user_predict*P"],
    ["translators", "lua_translator@*wanxiang.user_predict*T"],
    ["filters", "lua_filter@*wanxiang.user_predict*F"]);
  const additions: string[] = [];
  for (const [kind, component] of entries) {
    if (custom.includes(component) || base.includes(component)) continue;
    let index = 0;
    while ((custom + "\n" + additions.join("\n")).match(new RegExp("engine/" + kind + "/@before\\s+" + index + "(?![0-9])"))) index++;
    additions.push(`  "engine/${kind}/@before ${index}": ${component}`);
  }
  if (predictionSchema && !/\buser_predict_(post|off|reorder)\b/.test(custom + "\n" + base)) {
    let key = "switches/@next";
    for (let i = 0; custom.includes(key); i++) key = "switches/@after " + i;
    // The vendor saves these mutually exclusive options. The frontend
    // initializes undecided sessions; reset would override a saved choice.
    additions.push(`  "${key}": { options: [user_predict_post, user_predict_reorder, user_predict_off], states: [上屏联想, 上下文调频, 关闭预测] }`);
  }
  if (!additions.length) return { changed: false, text: normalized };
  if (/^[ \t]*patch:[ \t]*\S+/m.test(normalized)) {
    throw new Error("custom.yaml 使用了行内 patch，无法安全注册纠错翻译器");
  }
  const addition = additions.join("\n");
  if (/^patch:[ \t]*$/m.test(normalized)) {
    return {
      changed: true,
      text: normalized.replace(/^patch:[ \t]*$/m, (header) => `${header}\n${addition}`)
    };
  }
  const prefix = normalized.trimEnd();
  return {
    changed: true,
    text: `${prefix}${prefix ? "\n\n" : ""}patch:\n${addition}\n`
  };
}

export async function prepareCorrectionRuntime(
  schemaIds: readonly string[],
  trace?: StartupTrace | null
): Promise<CorrectionRuntimeResult> {
  try {
    const fm = (globalThis as any).FileManager;
    const rime = (globalThis as any).Rime;
    const ids = [...new Set(schemaIds.map((id) => String(id ?? "").trim()).filter(Boolean))];
    if (!fm || !rime || ids.length === 0) return { ready: false, changed: false };

    const paths = rimePaths();
    if (!paths.userDataDir || !paths.sharedDataDir) return { ready: false, changed: false };
    const luaDir = String(Path.join(paths.userDataDir, "lua")).trim();
    const luaPath = String(Path.join(luaDir, CORRECTOR_FILENAME)).trim();
    const customPaths = new Map(ids.map((id) => [
      id,
      String(Path.join(paths.sharedDataDir, `${id}.custom.yaml`)).trim()
    ]));

    const hasPredictor = async () =>
      (await exists(fm, String(Path.join(paths.sharedDataDir, "lua/wanxiang/user_predict.lua")))) === true ||
      (await exists(fm, String(Path.join(luaDir, "wanxiang/user_predict.lua")))) === true;
    const marker = readRuntimeMarker();
    let litePredictorInstalled = false;
    trace?.mark(marker ? "correction.marker.present" : "correction.marker.missing");
    if (marker && ids.every((id) => marker.customs[id])) {
      const [luaStamp, ...customStamps] = await Promise.all([
        fileStamp(fm, luaPath),
        ...ids.map((id) => fileStamp(fm, customPaths.get(id)!))
      ]);
      if (sameStamp(luaStamp, marker.lua)
        && ids.every((id, i) => sameStamp(customStamps[i], marker.customs[id]))
        && (!ids.includes("wanxiang_lite") || marker.litePredictorInstalled || !(await hasPredictor()))) {
        trace?.mark("correction.fastpath");
        return { ready: true, changed: false };
      }
      trace?.mark("correction.stat.stale");
    }

    if (!(await mkdir(fm, paths.userDataDir)) || !(await mkdir(fm, luaDir)) || !(await mkdir(fm, paths.sharedDataDir))) {
      return { ready: false, changed: false };
    }

    trace?.mark("correction.repair.begin");
    let changed = false;
    const oldLua = await readText(fm, luaPath);
    if (oldLua === null) return { ready: false, changed: false };
    if (oldLua !== TYPO_CORRECTOR_LUA) {
      if (!(await writeText(fm, luaPath, TYPO_CORRECTOR_LUA))) return { ready: false, changed: false };
      changed = true;
    }
    for (const id of ids) {
      const customPath = customPaths.get(id)!;
      const before = await readText(fm, customPath);
      if (before === null) return { ready: false, changed };
      // Use Lite's own post-commit predictor only when the installed bundle
      // ships it. Other schemas/older bundles keep their existing behavior.
      let predictionSchema = "";
      if (id === "wanxiang_lite" && await hasPredictor()) {
        predictionSchema = await readText(fm, String(Path.join(paths.sharedDataDir, id + ".schema.yaml"))) || "";
        litePredictorInstalled = Boolean(predictionSchema);
      }
      const registration = ensureCorrectionRegistration(before, predictionSchema);
      if (registration.changed) {
        if (!(await writeText(fm, customPath, registration.text))) return { ready: false, changed };
        changed = true;
      }
    }

    if (changed || !marker) {
      if (typeof rime.deploy !== "function") return { ready: false, changed };
      trace?.mark("correction.deploy.begin");
      await rime.deploy({ fullCheck: false });
      trace?.mark("correction.deploy.end");
      changed = true;
    }

    const luaStamp = await fileStamp(fm, luaPath);
    const customs: Record<string, FileStamp> = {};
    for (const id of ids) {
      const stamp = await fileStamp(fm, customPaths.get(id)!);
      if (stamp) customs[id] = stamp;
    }
    if (luaStamp && ids.every((id) => customs[id])) {
      writeRuntimeMarker({
        version: RUNTIME_MARKER_VERSION,
        asset: TYPO_CORRECTOR_FINGERPRINT,
        lua: luaStamp,
        litePredictorInstalled,
        customs
      });
    }
    trace?.mark(changed ? "correction.repair.changed" : "correction.repair.unchanged");
    return { ready: true, changed };
  } catch {
    // Enhancement only: never block the keyboard on correction setup.
    trace?.mark("correction.failed");
    return { ready: false, changed: false };
  }
}
