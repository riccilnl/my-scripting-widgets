import type { CandidateEntry } from "../../core/rime/CandidateView";

export type CandidateViewSnapshot = {
  compositionActive: boolean;
  candidates: CandidateEntry[];
  highlightedIndex: number;
  revision: number;
  hasMore: boolean;
  nativeCount: number;
  utilityText?: string;
};

export function highlightedOriginalIndex(view: CandidateViewSnapshot): number {
  return view.candidates[view.highlightedIndex]?.originalIndex ?? -1;
}

const EMPTY_SNAPSHOT: CandidateViewSnapshot = {
  compositionActive: false,
  candidates: [],
  highlightedIndex: 0,
  hasMore: false,
  nativeCount: 0,
  revision: 0
};

function sameDisplayedCandidates(left: readonly CandidateEntry[], right: readonly CandidateEntry[]): boolean {
  return left.length === right.length && left.every((entry, index) =>
    entry.originalIndex === right[index]?.originalIndex &&
    entry.continuationAfter === right[index]?.continuationAfter &&
    entry.candidate.text === right[index]?.candidate.text
  );
}

/** One atomic projection for the header and composition-dependent keys. */
export class CandidateViewStore {
  private current: CandidateViewSnapshot = EMPTY_SNAPSHOT;
  private readonly listeners = new Set<(snapshot: CandidateViewSnapshot) => void>();
  private disposed = false;
  private nativeAnchor: CandidateEntry[] = [];
  private inputKey = "";
  private nativeHasMore = false;
  private dismissedIdleSuggestions = false;

  getSnapshot(): CandidateViewSnapshot {
    return this.current;
  }

  get idleSuggestionsDismissed(): boolean { return this.dismissedIdleSuggestions; }

  dismissIdleSuggestions(revision: number): boolean {
    const view = this.current;
    if (this.disposed || revision !== view.revision || view.compositionActive || !view.candidates.length) return false;
    this.dismissedIdleSuggestions = true;
    return this.publish([], 0, false);
  }

  publish(candidates: CandidateEntry[], highlightedIndex: number,
    compositionActive = candidates.length > 0, freshCommit = false, inputKey = "", hasMore = false, utilityText?: string): boolean {
    if (this.disposed) return false;
    if (compositionActive || freshCommit) this.dismissedIdleSuggestions = false;
    else if (this.dismissedIdleSuggestions) {
      candidates = [];
      highlightedIndex = 0;
      hasMore = false;
    }
    const previous = this.current;
    const sameCandidates = sameDisplayedCandidates(this.nativeAnchor, candidates);
    const index = Math.max(0, highlightedIndex);
    // Nothing the bar displays changed: keep the snapshot and revision so
    // subscribers do not repaint and in-flight taps stay valid.
    // The same predicted words after a different commit are a new menu:
    // an older queued close/tap must not act on this later commit.
    if (!(freshCommit && !compositionActive && candidates.length > 0) &&
        sameCandidates && inputKey === this.inputKey && hasMore === this.nativeHasMore && index === previous.highlightedIndex &&
        compositionActive === previous.compositionActive && utilityText === previous.utilityText) return false;
    this.nativeAnchor = sameCandidates ? this.nativeAnchor : candidates;
    this.inputKey = inputKey;
    this.nativeHasMore = hasMore;
    const snapshot = {
      compositionActive, hasMore, nativeCount: this.nativeAnchor.length,
      ...(utilityText ? { utilityText } : {}),
      candidates: this.nativeAnchor,
      highlightedIndex: index,
      revision: previous.revision + 1
    };
    this.current = snapshot;
    for (const listener of this.listeners) listener(snapshot);
    return true;
  }

  appendPage(revision: number, count: number, batch: { items: CandidateEntry[]; hasMore: boolean }): boolean {
    const old = this.current;
    if (this.disposed || count <= 0 || !old.hasMore || old.revision !== revision ||
        old.candidates.length !== count) return false;
    const nextIndex = old.candidates[count - 1].originalIndex + 1;
    const valid = batch.items.length > 0 && batch.items.every((item,i) => item.originalIndex === nextIndex + i);
    this.current = { ...old, candidates: valid ? old.candidates.concat(batch.items) : old.candidates,
      hasMore: valid && batch.hasMore };
    for (const listener of this.listeners) listener(this.current);
    return true;
  }

  extendUtilityPage(revision: number, count: number, items: CandidateEntry[], hasMore: boolean): boolean {
    const old = this.current;
    if (this.disposed || !old.utilityText || !old.hasMore || old.revision !== revision ||
        count !== old.candidates.length) return false;
    // Native result filtering can create gaps in absolute indices. Verify
    // the entire previously shown prefix and ordered original identities;
    // do not renumber them or change the active gesture's revision.
    const valid = items.length > count &&
      sameDisplayedCandidates(old.candidates, items.slice(0, count)) &&
      items.every((item, index) => index === 0 || item.originalIndex > items[index - 1].originalIndex);
    this.current = { ...old, candidates: valid ? items : old.candidates,
      hasMore: valid && hasMore };
    for (const listener of this.listeners) listener(this.current);
    return valid;
  }

  subscribe(listener: (snapshot: CandidateViewSnapshot) => void): () => void {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
    this.current = EMPTY_SNAPSHOT;
    this.nativeAnchor = [];
    this.inputKey = "";
  }
}
