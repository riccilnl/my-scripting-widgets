import {
  defaultKeyboardSettingsValue,
  normalizeKeyboardSettingsValue,
  type KeyboardSettingsValue
} from "../contracts/preferences";
export type { ChineseLayoutId, SchemePreferences } from "../contracts/preferences";

export type KeyboardSettings = KeyboardSettingsValue;

// Mirrors script.json version; a runtime test asserts they stay in sync.
// Shown on the settings page so a stale install is observable.
export const RIME_SCRIPT_VERSION = "0.3.80";

const SETTINGS_STORAGE_KEY = "rime_input_method_settings_v1";
const SHARED_STORAGE_OPTIONS = { shared: true } as const;

function storageApi(): any {
  return (globalThis as any).Storage;
}

export function readKeyboardSettings(): KeyboardSettings {
  const storage = storageApi();
  if (!storage) return defaultKeyboardSettingsValue();
  try {
    const raw = typeof storage.get === "function"
      ? storage.get(SETTINGS_STORAGE_KEY, SHARED_STORAGE_OPTIONS)
      : typeof storage.getString === "function"
      ? storage.getString(SETTINGS_STORAGE_KEY, SHARED_STORAGE_OPTIONS)
      : null;
    if (raw == null) return defaultKeyboardSettingsValue();
    return normalizeKeyboardSettingsValue(typeof raw === "string" ? JSON.parse(raw) : raw);
  } catch {
    return defaultKeyboardSettingsValue();
  }
}

export function writeKeyboardSettings(settings: KeyboardSettings): boolean {
  const storage = storageApi();
  if (!storage) return false;
  const normalized = normalizeKeyboardSettingsValue(settings);
  // Verify by reading back: a set that silently does not persist must not
  // be reported as saved. Fall back to the JSON-string form if the object
  // form does not stick.
  const attempts: Array<() => void> = [];
  if (typeof storage.set === "function") {
    attempts.push(() => { storage.set(SETTINGS_STORAGE_KEY, normalized, SHARED_STORAGE_OPTIONS); });
  }
  if (typeof storage.setString === "function") {
    attempts.push(() => { storage.setString(SETTINGS_STORAGE_KEY, JSON.stringify(normalized), SHARED_STORAGE_OPTIONS); });
  }
  for (const attempt of attempts) {
    try {
      attempt();
      const back = readKeyboardSettings();
      if (back.chineseLayout === normalized.chineseLayout &&
          back.pendingChineseLayout === normalized.pendingChineseLayout &&
          back.skinId === normalized.skinId) {
        return true;
      }
    } catch {}
  }
  return false;
}

/** Keyboard-side consumption of the settings layout-switch signal. */
export function clearPendingChineseLayout(): void {
  const current = readKeyboardSettings();
  if (current.pendingChineseLayout == null) return;
  writeKeyboardSettings({ ...current, pendingChineseLayout: null });
}
