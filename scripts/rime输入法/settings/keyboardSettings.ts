import {
  defaultKeyboardSettingsValue,
  normalizeKeyboardSettingsValue,
  type KeyboardSettingsValue
} from "../contracts/preferences";
export type { ChineseLayoutId, SchemePreferences } from "../contracts/preferences";

export type KeyboardSettings = KeyboardSettingsValue;

import { readScriptStorage, writeScriptStorage } from "../core/scriptStorage";

const SETTINGS_STORAGE_KEY = "rime_input_method_settings_v1";

export function readKeyboardSettings(): KeyboardSettings {
  const raw = readScriptStorage(SETTINGS_STORAGE_KEY);
  if (raw == null) return defaultKeyboardSettingsValue();
  return normalizeKeyboardSettingsValue(raw);
}

export function writeKeyboardSettings(settings: KeyboardSettings): boolean {
  return writeScriptStorage(
    SETTINGS_STORAGE_KEY,
    normalizeKeyboardSettingsValue(settings)
  );
}
