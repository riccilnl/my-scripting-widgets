import {
  defaultKeyboardSettingsValue,
  normalizeKeyboardSettingsValue,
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

export function readKeyboardSettings(): KeyboardSettings {
  const storage = storageApi();
  if (!storage) return defaultKeyboardSettingsValue();
  for (const options of [SHARED_STORAGE_OPTIONS, undefined] as const) {
    try {
      const raw = readRawSettings(storage, options);
      if (raw != null) return normalizeKeyboardSettingsValue(raw);
    } catch {}
  }
  return defaultKeyboardSettingsValue();
}

export function writeKeyboardSettings(settings: KeyboardSettings): boolean {
  const storage = storageApi();
  if (!storage) return false;
  const normalized = normalizeKeyboardSettingsValue(settings);
  try {
    if (typeof storage.set === "function") {
      return storage.set(SETTINGS_STORAGE_KEY, normalized, SHARED_STORAGE_OPTIONS) !== false;
    }
    if (typeof storage.setString === "function") {
      storage.setString(SETTINGS_STORAGE_KEY, JSON.stringify(normalized), SHARED_STORAGE_OPTIONS);
      return true;
    }
  } catch {}
  return false;
}
