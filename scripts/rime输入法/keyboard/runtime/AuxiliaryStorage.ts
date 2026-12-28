import {
  CLIPBOARD_HISTORY_STORAGE_KEY,
  COMMON_PHRASES_STORAGE_KEY,
  normalizeClipboardHistoryValue,
  normalizeCommonPhraseCategoriesValue,
  prependClipboardHistoryValue,
  removeClipboardHistoryItemValue,
  visibleCommonPhraseCategoriesValue,
  type CommonPhraseCategory
} from "../../contracts/auxiliary";

import { readScriptStorage, writeScriptStorage } from "../../core/scriptStorage";

function readShared(key: string): unknown {
  return readScriptStorage(key);
}

function writeShared(key: string, value: unknown): boolean {
  return writeScriptStorage(key, value);
}

export function loadClipboardHistory(): string[] {
  return normalizeClipboardHistoryValue(readShared(CLIPBOARD_HISTORY_STORAGE_KEY));
}

export function saveClipboardHistory(value: readonly string[]): string[] | null {
  const normalized = normalizeClipboardHistoryValue(value);
  return writeShared(CLIPBOARD_HISTORY_STORAGE_KEY, normalized) ? normalized : null;
}

export function prependClipboardHistory(items: readonly string[], text: string): string[] {
  return prependClipboardHistoryValue(items, text);
}

export function removeClipboardHistoryItem(items: readonly string[], text: string): string[] {
  return removeClipboardHistoryItemValue(items, text);
}

export function loadVisibleCommonPhraseCategories(): CommonPhraseCategory[] {
  return visibleCommonPhraseCategoriesValue(
    normalizeCommonPhraseCategoriesValue(readShared(COMMON_PHRASES_STORAGE_KEY))
  );
}

export function recordClipboardText(text: string): string[] | null {
  if (!text.trim()) return loadClipboardHistory();
  return saveClipboardHistory(prependClipboardHistory(loadClipboardHistory(), text));
}
