import {
  CLIPBOARD_HISTORY_STORAGE_KEY,
  COMMON_PHRASES_STORAGE_KEY,
  normalizeClipboardHistoryValue,
  normalizeCommonPhraseCategoriesValue,
  prependClipboardHistoryValue,
  removeClipboardHistoryItemValue,
  visibleCommonPhraseCategoriesValue,
  type CommonPhraseCategory
} from "../contracts/auxiliary";

const SHARED_STORAGE_OPTIONS = { shared: true } as const;

function storageApi(): any {
  return (globalThis as any).Storage;
}

function readShared(key: string): unknown {
  const storage = storageApi();
  if (!storage) return null;
  try {
    const raw = typeof storage.get === "function"
      ? storage.get(key, SHARED_STORAGE_OPTIONS)
      : typeof storage.getString === "function"
      ? storage.getString(key, SHARED_STORAGE_OPTIONS)
      : null;
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

function writeShared(key: string, value: unknown): boolean {
  const storage = storageApi();
  if (!storage) return false;
  try {
    if (typeof storage.set === "function") {
      return storage.set(key, value, SHARED_STORAGE_OPTIONS) !== false;
    }
    if (typeof storage.setString === "function") {
      return storage.setString(key, JSON.stringify(value), SHARED_STORAGE_OPTIONS) !== false;
    }
  } catch {}
  return false;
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
  return visibleCommonPhraseCategoriesValue(loadCommonPhraseCategories());
}

export function recordClipboardText(text: string): string[] | null {
  if (!text.trim()) return loadClipboardHistory();
  const items = loadClipboardHistory();
  if (items[0] === text) return items;
  const next = prependClipboardHistory(items, text);
  return writeShared(CLIPBOARD_HISTORY_STORAGE_KEY, next) ? next : null;
}

export function createCommonPhraseId(prefix: "category" | "phrase"): string {
  const time = Date.now().toString(36);
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${time}-${random}`;
}

export function loadCommonPhraseCategories(): CommonPhraseCategory[] {
  return normalizeCommonPhraseCategoriesValue(readShared(COMMON_PHRASES_STORAGE_KEY));
}

export function saveCommonPhraseCategories(value: unknown): CommonPhraseCategory[] | null {
  const normalized = normalizeCommonPhraseCategoriesValue(value);
  return writeShared(COMMON_PHRASES_STORAGE_KEY, normalized) ? normalized : null;
}
