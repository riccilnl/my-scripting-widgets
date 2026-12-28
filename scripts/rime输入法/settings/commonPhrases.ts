import {
  COMMON_PHRASES_STORAGE_KEY,
  DEFAULT_COMMON_PHRASE_SYMBOL,
  normalizeCommonPhraseCategoriesValue,
  visibleCommonPhraseCategoriesValue,
  type CommonPhraseCategory,
  type CommonPhraseItem
} from "../contracts/auxiliary";
export { COMMON_PHRASES_STORAGE_KEY, DEFAULT_COMMON_PHRASE_SYMBOL };
export type { CommonPhraseCategory, CommonPhraseItem } from "../contracts/auxiliary";

import { readScriptStorage, writeScriptStorage } from "../core/scriptStorage";

export function createCommonPhraseId(prefix: "category" | "phrase"): string {
  const time = Date.now().toString(36);
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${time}-${random}`;
}

export function normalizeCommonPhraseCategories(value: unknown): CommonPhraseCategory[] {
  return normalizeCommonPhraseCategoriesValue(value);
}

export function loadCommonPhraseCategories(): CommonPhraseCategory[] {
  return normalizeCommonPhraseCategoriesValue(readScriptStorage(COMMON_PHRASES_STORAGE_KEY));
}

export function saveCommonPhraseCategories(value: unknown): CommonPhraseCategory[] | null {
  const normalized = normalizeCommonPhraseCategoriesValue(value);
  return writeScriptStorage(COMMON_PHRASES_STORAGE_KEY, normalized) ? normalized : null;
}

export function visibleCommonPhraseCategories(
  categories: readonly CommonPhraseCategory[]
): CommonPhraseCategory[] {
  return visibleCommonPhraseCategoriesValue(categories);
}
