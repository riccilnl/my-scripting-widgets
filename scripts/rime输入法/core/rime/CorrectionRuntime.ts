import { Path } from "scripting";
import { TYPO_CORRECTOR_LUA, TYPO_CORRECTOR_FINGERPRINT } from "./CorrectionAsset";
import type { StartupTrace } from "../../keyboard/runtime/StartupTrace";

// Installs the 26-key typo-correction Lua translator into every installed
// qwerty schema. Unlike the T9 bridge this is an enhancement only: every
// failure path returns ready=false and the keyboard keeps working without it.

// librime-lua requires modules by name in its process-global interpreter.
// Rewriting an already required module (even followed by deploy()) does not
// reload its source. The content identity is the native registration identity.
const CORRECTOR_MODULE = "typo_corrector_v" + TYPO_CORRECTOR_FINGERPRINT.replace(":", "_");
const CORRECTOR_FILENAME = CORRECTOR_MODULE + ".lua";
const TRANSLATOR_COMPONENT = "lua_translator@*" + CORRECTOR_MODULE;
const ENGLISH_COMPONENT = "lua_translator@*" + CORRECTOR_MODULE + "*english_translator";
const ENGLISH_PROPERTY = "rime_english_translator";
const FILTER_COMPONENT = "lua_filter@*" + CORRECTOR_MODULE + "*preferred_filter";
const TRANSLATOR_PROPERTY = "rime_typo_translator";
const FILTER_PROPERTY = "rime_typo_filter";
const PROBE_PROPERTY = "rime_typo_probe";
const RUNTIME_MARKER_KEY = "rime_input_method_typo_corrector_runtime_v1";
const RUNTIME_MARKER_VERSION = 3;
const SHARED_STORAGE_OPTIONS = { shared: true } as const;

export type CorrectionRuntimeResult = {
  ready: boolean;
  changed: boolean;
  // Marker success is committed only after the selected native Session confirms its component identities.
  confirm?: (session: Pick<Rime.Session, "getProperty">, schemaId?: string) => Promise<boolean>;
};

type FileStamp = { size: number; modificationDate: number };
type RuntimeMarker = {
  version: number;
  asset: string;
  lua: FileStamp;
  customs: Record<string, FileStamp>;
  litePredictorInstalled?: boolean;
  liteEnglishInstalled?: boolean;
  liteSchemaStamp?: FileStamp;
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
    if (!value || typeof value !== "object" || ![2, RUNTIME_MARKER_VERSION].includes(value.version)) return null;
    if (typeof value.asset !== "string" || !/^\d+:[a-f0-9]+$/.test(value.asset)) return null;
    const lua = validStamp(value.lua);
    if (!lua || !value.customs || typeof value.customs !== "object") return null;
    const customs: Record<string, FileStamp> = {};
    for (const [id, stamp] of Object.entries(value.customs)) {
      const valid = validStamp(stamp);
      if (!valid) return null;
      customs[id] = valid;
    }
    return { version: value.version, asset: value.asset, lua, customs, litePredictorInstalled: value.litePredictorInstalled === true,
      liteEnglishInstalled: value.liteEnglishInstalled === true, liteSchemaStamp: validStamp(value.liteSchemaStamp) ?? undefined };
  } catch {
    return null;
  }
}

function writeRuntimeMarker(marker: RuntimeMarker | null): void {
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

// Replace only the script's registration tokens, including old content
// identities, in place. Existing @before positions and other user patches
// remain untouched; do not accumulate another filter/translator per upgrade.
const MANAGED_TRANSLATOR = /lua_translator@\*typo_corrector(?:_v\d+_[a-f0-9]+)?(?=[\s"'#,\]}]|$)/g;
const MANAGED_FILTER = /lua_filter@\*typo_corrector(?:_v\d+_[a-f0-9]+)?\*preferred_filter(?=[\s"'#,\]}]|$)/g;

const MANAGED_ENGLISH = /lua_translator@\*typo_corrector(?:_v\d+_[a-f0-9]+)?\*english_translator(?=[\s"'#,\]}]|$)/g;
const STOCK_ENGLISH = "lua_translator@*wanxiang.super_english*T";

// The official Lite schema's ordered translator list is flat. Replace that
// exact slot before adding any @before patches, never install a second
// TableTranslator with the same writable en.userdb.
function stockEnglishIndex(base: string): number {
  const block = /^  translators:[ \t]*\n((?:    - [^\n]*(?:\n|$))+)/m.exec(base)?.[1];
  if (!block) return -1;
  const rows = block.trimEnd().split("\n").map(row => row.trim().slice(2).trim().replace(/^["']|["']$/g, ""));
  return rows.filter(row => row === STOCK_ENGLISH).length === 1 ? rows.indexOf(STOCK_ENGLISH) : -1;
}

export function ensureCorrectionRegistration(customText: string, predictionSchema = "", liteSchema = predictionSchema): { changed: boolean; text: string } {
  const original = String(customText ?? "").replace(/\r\n?/g, "\n");
  let normalized = original.split("\n").map(line => {
    const comment = line.match(/(?:^|\s)#.*$/);
    const at = comment?.index ?? line.length;
    return line.slice(0, at).replace(MANAGED_TRANSLATOR, TRANSLATOR_COMPONENT)
      .replace(MANAGED_FILTER, FILTER_COMPONENT).replace(MANAGED_ENGLISH, ENGLISH_COMPONENT) + line.slice(at);
  }).join("\n");
  // An owned slot follows the stock schema if a later vendor release moves it.
  const englishBase = liteSchema.split("\n").map(line => line.replace(/(?:^|\s)#.*$/, "")).join("\n");
  const englishIndex = stockEnglishIndex(englishBase);
  const ownedSlot = /^  "engine\/translators\/@\d+": lua_translator@\*typo_corrector_v\d+_[a-f0-9]+\*english_translator[ \t]*$/m;
  const englishLine = englishIndex >= 0 ? `  "engine/translators/@${englishIndex}": ${ENGLISH_COMPONENT}` : "";
  const owned = normalized.match(ownedSlot)?.[0];
  if (liteSchema && owned && owned.trimEnd() !== englishLine) normalized = normalized.replace(new RegExp(ownedSlot.source + "\\n?", "m"), "");
  const custom = normalized.split("\n").map(line => line.replace(/(?:^|\s)#.*$/, "")).join("\n");
  const base = predictionSchema.split("\n").map(line => line.replace(/(?:^|\s)#.*$/, "")).join("\n");
  const entries: [string, string][] = [["translators", TRANSLATOR_COMPONENT], ["filters", FILTER_COMPONENT]];
  if (predictionSchema) entries.push(
    ["processors", "lua_processor@*wanxiang.user_predict*P"],
    ["translators", "lua_translator@*wanxiang.user_predict*T"],
    ["filters", "lua_filter@*wanxiang.user_predict*F"]);
  const additions: string[] = [];
  // Respect a user-owned translator-list replacement or an explicit edit of
  // this slot; probing a nonstandard list must not duplicate a writable translator.
  if (englishLine && !custom.includes(ENGLISH_COMPONENT) && !custom.includes(STOCK_ENGLISH) &&
      !/^[ \t]*["']?engine\/translators["']?[ \t]*:/m.test(custom) &&
      !new RegExp("engine/translators/@" + englishIndex + "(?![0-9])").test(custom)) additions.push(englishLine);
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
  if (!additions.length) return { changed: normalized !== original, text: normalized };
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

function contentFingerprint(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return text.length + ":" + (hash >>> 0).toString(16);
}

async function directoryEntries(fm: any, dir: string): Promise<string[] | null> {
  try {
    const items = typeof fm.readDirectorySync === "function" ? fm.readDirectorySync(dir, false)
      : typeof fm.readDirectory === "function" ? await fm.readDirectory(dir, false) : null;
    return Array.isArray(items) ? items.map(String) : null;
  } catch { return null; }
}

// Slow-path cleanup only, after native activation. Never remove a module
// still referenced by a schema/custom file or an unverified user Lua file.
async function cleanupGeneratedModules(fm: any, paths: ReturnType<typeof rimePaths>, previous: RuntimeMarker | null): Promise<void> {
  try {
    const luaDir = String(Path.join(paths.userDataDir, "lua"));
    const entries = await directoryEntries(fm, luaDir);
    if (!entries) return;
    const references: string[] = [];
    for (const dir of new Set([paths.sharedDataDir, paths.userDataDir, String(Path.join(paths.userDataDir, "build"))])) {
      if (await exists(fm, dir) === false) continue;
      const names = await directoryEntries(fm, dir);
      if (!names) return;
      for (const entry of names) {
        const name = entry.split("/").pop() || "";
        if (!/\.(schema|custom)\.yaml$/.test(name)) continue;
        const content = await readText(fm, String(Path.join(dir, name)));
        if (content === null) return;
        references.push(content);
      }
    }
    for (const entry of entries) {
      const name = entry.split("/").pop() || "";
      const match = /^typo_corrector_v(\d+)_([a-f0-9]+)\.lua$/.exec(name);
      if ((!match && name !== "typo_corrector.lua") || name === CORRECTOR_FILENAME) continue;
      const module = name.slice(0, -4);
      const referenced = references.some(text => text.includes("@" + "*" + module + "*") ||
        new RegExp("@\\*" + module + "(?=[\\s\"'\\],#}]|$)").test(text));
      if (referenced) continue;
      const path = String(Path.join(luaDir, name));
      // A v2 marker proves ownership of the old unversioned file. For
      // versioned orphan files (e.g. interrupted deployment), the filename
      // must agree with the exact generated asset content before removal.
      const text = match ? await readText(fm, path) : null;
      const owned = match
        ? text != null && contentFingerprint(text) === match[1] + ":" + match[2]
        : previous?.version === 2 && sameStamp(await fileStamp(fm, path), previous.lua);
      if (!owned) continue;
      if (typeof fm.removeSync === "function") fm.removeSync(path);
      else if (typeof fm.remove === "function") await fm.remove(path);
    }
  } catch {} // Optional cleanup cannot invalidate a working native module.
}

async function confirmActivation(
  session: Pick<Rime.Session, "getProperty">, trace: StartupTrace | null | undefined,
  pending?: RuntimeMarker, cleanup?: () => Promise<void>, expectEnglish = false
): Promise<boolean> {
  let active = false;
  try {
    active = session.getProperty(TRANSLATOR_PROPERTY) === "*" + CORRECTOR_MODULE &&
      session.getProperty(FILTER_PROPERTY) === "*" + CORRECTOR_MODULE + "*preferred_filter" &&
      (!expectEnglish || session.getProperty(ENGLISH_PROPERTY) === "*" + CORRECTOR_MODULE + "*english_translator");
    if (trace) trace.mark(session.getProperty(PROBE_PROPERTY) === "ready" ?
      "correction.native.probe.ready" : "correction.native.probe.unverified");
  } catch {}
  trace?.mark(active ? "correction.native.active" : "correction.native.unverified");
  if (!active) {
    // Do not leave a successful disk receipt for an obsolete native module.
    const recorded = readRuntimeMarker();
    if (recorded?.version === RUNTIME_MARKER_VERSION && recorded.asset === TYPO_CORRECTOR_FINGERPRINT) writeRuntimeMarker(null);
    return false;
  }
  if (pending) {
    await cleanup?.();
    writeRuntimeMarker(pending);
  }
  return true;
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
    const liteSchemaPath = String(Path.join(paths.sharedDataDir, "wanxiang_lite.schema.yaml"));
    const previous = readRuntimeMarker();
    const marker = previous?.version === RUNTIME_MARKER_VERSION && previous.asset === TYPO_CORRECTOR_FINGERPRINT ? previous : null;
    trace?.mark("correction.asset." + TYPO_CORRECTOR_FINGERPRINT);
    let litePredictorInstalled = false;
    let liteEnglishInstalled = false;
    trace?.mark(marker ? "correction.marker.present" : "correction.marker.missing");
    if (marker && ids.every((id) => marker.customs[id])) {
      const [luaStamp, ...customStamps] = await Promise.all([
        fileStamp(fm, luaPath),
        ...ids.map((id) => fileStamp(fm, customPaths.get(id)!))
      ]);
      if (sameStamp(luaStamp, marker.lua)
        && ids.every((id, i) => sameStamp(customStamps[i], marker.customs[id]))
        && (!ids.includes("wanxiang_lite") || marker.litePredictorInstalled || !(await hasPredictor()))
        && (!ids.includes("wanxiang_lite") || !marker.liteSchemaStamp || sameStamp(await fileStamp(fm, liteSchemaPath), marker.liteSchemaStamp))) {
        trace?.mark("correction.fastpath");
        return { ready: true, changed: false, confirm: (session, schemaId) => confirmActivation(session, trace, undefined, undefined, schemaId === "wanxiang_lite" && marker.liteEnglishInstalled) };
      }
      trace?.mark("correction.stat.stale");
    }

    if (!(await mkdir(fm, paths.userDataDir)) || !(await mkdir(fm, luaDir)) || !(await mkdir(fm, paths.sharedDataDir))) {
      return { ready: false, changed: false };
    }

    // A formerly selectable schema can still have a generated registration.
    // Migrate it too only when the previous marker identifies it and its
    // existing customization survives. Never recreate a removed schema.
    for (const id of Object.keys(previous?.customs ?? {})) {
      if (customPaths.has(id) || !/^[a-zA-Z0-9_-]+$/.test(id)) continue;
      const path = String(Path.join(paths.sharedDataDir, id + ".custom.yaml"));
      if (await exists(fm, path) !== true) continue;
      const before = await readText(fm, path);
      if (before?.includes("lua_translator@*typo_corrector") || before?.includes("lua_filter@*typo_corrector")) {
        ids.push(id); customPaths.set(id, path);
      }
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
      let predictionSchema = "", liteSchema = "";
      if (id === "wanxiang_lite") {
        liteSchema = await readText(fm, liteSchemaPath) || "";
        if (await hasPredictor()) { predictionSchema = liteSchema; litePredictorInstalled = Boolean(predictionSchema); }
      }
      const registration = ensureCorrectionRegistration(before, predictionSchema, liteSchema);
      if (id === "wanxiang_lite") liteEnglishInstalled = registration.text.includes(ENGLISH_COMPONENT);
      if (registration.changed) {
        if (!(await writeText(fm, customPath, registration.text))) return { ready: false, changed };
        changed = true;
      }
    }

    if (changed || !marker) {
      if (typeof rime.deploy !== "function") return { ready: false, changed };
      trace?.mark("correction.deploy.begin");
      // This branch only runs for an installation/config change or an
      // invalidated receipt. Full config deployment, like native clients,
      // avoids quick-maintenance timestamp races after an asset migration.
      if (await rime.deploy({ fullCheck: true }) === false) return { ready: false, changed };
      trace?.mark("correction.deploy.end");
      changed = true;
    }

    const luaStamp = await fileStamp(fm, luaPath);
    const customs: Record<string, FileStamp> = {};
    for (const id of ids) {
      const stamp = await fileStamp(fm, customPaths.get(id)!);
      if (stamp) customs[id] = stamp;
    }
    const pending = luaStamp && ids.every((id) => customs[id]) ? {
      version: RUNTIME_MARKER_VERSION,
      asset: TYPO_CORRECTOR_FINGERPRINT,
      lua: luaStamp,
      litePredictorInstalled,
      liteEnglishInstalled,
      liteSchemaStamp: ids.includes("wanxiang_lite") ? (await fileStamp(fm, liteSchemaPath) ?? undefined) : undefined,
      customs
    } : undefined;
    trace?.mark(changed ? "correction.repair.changed" : "correction.repair.unchanged");
    return { ready: true, changed,
      confirm: (session, schemaId) => confirmActivation(session, trace, pending, () => cleanupGeneratedModules(fm, paths, previous), schemaId === "wanxiang_lite" && liteEnglishInstalled) };
  } catch {
    // Enhancement only: never block the keyboard on correction setup.
    trace?.mark("correction.failed");
    return { ready: false, changed: false };
  }
}
