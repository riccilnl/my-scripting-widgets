import {
  defaultKeyboardSettingsValue,
  resolveT9CustomKeyCommandValue,
  type KeyboardRuntimeSettings
} from "../../contracts/preferences";
import { readKeyboardSettingsSnapshot } from "../../settings/keyboardSettings";

/** Keyboard-only projection of the single normalized settings source. */
export function readKeyboardRuntimeSettings(): KeyboardRuntimeSettings & { revision: number; actionRevision: number; geometryRevision: number } {
  const snapshot = readKeyboardSettingsSnapshot();
  const settings = snapshot?.settings ?? defaultKeyboardSettingsValue();
  return {
    revision: snapshot?.revision ?? 0,
    actionRevision: snapshot?.actionRevision ?? 0,
    geometryRevision: snapshot?.geometryRevision ?? 0,
    skinId: settings.skinId,
    chineseLayout: settings.chineseLayout,
    schemes: { ...settings.schemes },
    keyFacePreferences: { ...settings.keyFacePreferences },
    layoutPreferences: { ...settings.layoutPreferences },
    hapticsEnabled: settings.feedbackPreferences.hapticsEnabled,
    keyPopupEnabled: settings.feedbackPreferences.keyPopupEnabled,
    actionPreferences: settings.actionPreferences,
    toolbarItems: [...settings.toolbarPreferences.items],
    showToolbar: settings.toolbarPreferences.showToolbar,
    t9CustomKey: {
      label: settings.t9CustomKeyPreferences.label,
      command: resolveT9CustomKeyCommandValue(settings.t9CustomKeyPreferences)
    }
  };
}
