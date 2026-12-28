import {
  CLIPBOARD_HISTORY_LIMIT,
  CLIPBOARD_HISTORY_STORAGE_KEY,
  normalizeClipboardHistoryValue,
  prependClipboardHistoryValue,
  removeClipboardHistoryItemValue
} from "../contracts/auxiliary";
export { CLIPBOARD_HISTORY_LIMIT, CLIPBOARD_HISTORY_STORAGE_KEY };

import { readScriptStorage, writeScriptStorage } from "../core/scriptStorage";

export function normalizeClipboardHistory(value: unknown): string[] {
  return normalizeClipboardHistoryValue(value);
}

export function loadClipboardHistory(): string[] {
  return normalizeClipboardHistoryValue(readScriptStorage(CLIPBOARD_HISTORY_STORAGE_KEY));
}

export function saveClipboardHistory(value: unknown): string[] | null {
  const normalized = normalizeClipboardHistoryValue(value);
  return writeScriptStorage(CLIPBOARD_HISTORY_STORAGE_KEY, normalized) ? normalized : null;
}

export function prependClipboardHistory(items: readonly string[], text: string): string[] {
  return prependClipboardHistoryValue(items, text);
}

export function removeClipboardHistoryItem(items: readonly string[], text: string): string[] {
  return removeClipboardHistoryItemValue(items, text);
}
