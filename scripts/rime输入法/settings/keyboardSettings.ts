import {
  defaultKeyboardSettingsValue,
  normalizeKeyboardSettingsValue,
  normalizeKeyActionPreferencesValue,
  normalizeKeyboardLayoutPreferencesValue,
  normalizeT9CustomKeyPreferencesValue,
  type KeyboardSettingsValue
} from "../contracts/preferences";
export type { ChineseLayoutId, SchemePreferences } from "../contracts/preferences";

export type KeyboardSettings = KeyboardSettingsValue;

const SETTINGS_STORAGE_KEY = "rime_input_method_settings_v1";
const SHARED_STORAGE_OPTIONS = { shared: true } as const;

function storageApi(): any {
  return (globalThis as any).Storage;
}

function readRawSettings(storage: any, options?: unknown): unknown {
  const raw = typeof storage.get === "function"
    ? storage.get(SETTINGS_STORAGE_KEY, options)
    : typeof storage.getString === "function"
    ? storage.getString(SETTINGS_STORAGE_KEY, options)
    : null;
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  // Recover values written by the short-lived 0.3.84-0.3.86 storage
  // experiment: private container and/or timestamped envelope.
  if (
    value && typeof value === "object" &&
    (value as any).__rime_script_storage_v1__ === true
  ) {
    return (value as any).v;
  }
  return value;
}

// Storage is the full settings store. The keyboard extension may still see an
// older snapshot on resume. Mirror only the small set of live preferences.
let lastRevision = 0;

function selectionPath(fm: any): string | null {
  const root = fm?.appGroupDocumentsDirectory;
  return root ? root + "/rime_input_method_layout_v1.json" : null;
}

function readSelection() {
  try {
    const fm = (globalThis as any).FileManager;
    const path = selectionPath(fm);
    if (!path) return null;
    const item = JSON.parse(fm.readAsStringSync(path, "utf-8"));
    if (Number.isSafeInteger(item?.revision) && item.revision > 0 &&
        (item.layout === "t9" || item.layout === "qwerty") &&
        typeof item.schema === "string" && (item.layout === "qwerty" || item.schema.length > 0)) return item;
  } catch {}
  return null;
}

export function readKeyboardSettingsSnapshot(): { settings: KeyboardSettings; revision: number; actionRevision: number; geometryRevision: number } | null {
  const storage = storageApi();
  let raw: any = null;
  if (storage) {
    for (const options of [SHARED_STORAGE_OPTIONS, undefined] as const) {
      try {
        const value = readRawSettings(storage, options);
        if (value && typeof value === "object") { raw = value; break; }
      } catch {}
    }
  }
  const selection = readSelection();
  if (!raw && !selection) return null;
  const settings = raw ? normalizeKeyboardSettingsValue(raw) : defaultKeyboardSettingsValue();
  let revision = Number.isSafeInteger(raw?.layoutRevision) ? raw.layoutRevision : 0;
  let actionRevision = revision;
  let geometryRevision = revision;
  if (selection && selection.revision > revision) {
    settings.chineseLayout = selection.layout;
    settings.schemes[settings.chineseLayout] = selection.schema;
    // Older mirrors have no feedback fields. Keep the Storage values then.
    if (typeof selection.hapticsEnabled === "boolean" && typeof selection.keyPopupEnabled === "boolean") {
      settings.feedbackPreferences = {
        hapticsEnabled: selection.hapticsEnabled, keyPopupEnabled: selection.keyPopupEnabled
      };
    }
    // Old mirrors had neither action field. Never replace a saved binding
    // with defaults or advance its revision on the strength of such a mirror.
    if (selection.actionPreferences?.qwerty && selection.actionPreferences?.t9) {
      settings.actionPreferences = normalizeKeyActionPreferencesValue(selection.actionPreferences);
      if (selection.t9CustomKeyPreferences) {
        settings.t9CustomKeyPreferences = normalizeT9CustomKeyPreferencesValue(selection.t9CustomKeyPreferences);
      }
      actionRevision = selection.revision;
    }
    if (selection.layoutPreferences && typeof selection.layoutPreferences === "object" &&
        !Array.isArray(selection.layoutPreferences)) {
      settings.layoutPreferences = normalizeKeyboardLayoutPreferencesValue(selection.layoutPreferences, settings.chineseLayout);
      geometryRevision = selection.revision;
    }
    revision = selection.revision;
  }
  lastRevision = Math.max(lastRevision, revision);
  return { settings, revision, actionRevision, geometryRevision };
}

export function readKeyboardSettings(): KeyboardSettings {
  return readKeyboardSettingsSnapshot()?.settings ?? defaultKeyboardSettingsValue();
}

export function writeKeyboardSettings(settings: KeyboardSettings): boolean {
  const storage = storageApi();
  if (!storage) return false;
  const normalized = normalizeKeyboardSettingsValue(settings);
  const revision = Math.max(Date.now(), lastRevision + 1);
  const value = { ...normalized, layoutRevision: revision };
  try {
    if (typeof storage.set === "function") {
      if (storage.set(SETTINGS_STORAGE_KEY, value, SHARED_STORAGE_OPTIONS) === false) return false;
    } else if (typeof storage.setString === "function") {
      storage.setString(SETTINGS_STORAGE_KEY, JSON.stringify(value), SHARED_STORAGE_OPTIONS);
    } else return false;
  } catch { return false; }

  lastRevision = revision;
  try {
    const fm = (globalThis as any).FileManager;
    const path = selectionPath(fm);
    const layout = normalized.chineseLayout;
    const schema = normalized.schemes[layout];
    if (path) fm.writeAsStringSync(path, JSON.stringify({ revision, layout, schema, ...normalized.feedbackPreferences,
      actionPreferences: normalized.actionPreferences, t9CustomKeyPreferences: normalized.t9CustomKeyPreferences,
      layoutPreferences: normalized.layoutPreferences }));
  } catch {} // The saved settings remain usable without file access.
  return true;
}
