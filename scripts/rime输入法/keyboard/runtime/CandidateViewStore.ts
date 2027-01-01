import type { CandidateEntry } from "../../core/rime/CandidateView";

export type CandidateViewSnapshot = {
  compositionActive: boolean;
  candidates: CandidateEntry[];
  highlightedIndex: number;
  revision: number;
};

export function highlightedOriginalIndex(view: CandidateViewSnapshot): number {
  return view.candidates[view.highlightedIndex]?.originalIndex ?? -1;
}

const EMPTY_SNAPSHOT: CandidateViewSnapshot = {
  compositionActive: false,
  candidates: [],
  highlightedIndex: 0,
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

  getSnapshot(): CandidateViewSnapshot {
    return this.current;
  }

  publish(candidates: CandidateEntry[], highlightedIndex: number, compositionActive = candidates.length > 0): boolean {
    if (this.disposed) return false;
    const previous = this.current;
    const sameCandidates = sameDisplayedCandidates(previous.candidates, candidates);
    const index = Math.max(0, highlightedIndex);
    // Nothing the bar displays changed: keep the snapshot and revision so
    // subscribers do not repaint and in-flight taps stay valid.
    if (sameCandidates && index === previous.highlightedIndex &&
        compositionActive === previous.compositionActive) return false;
    const snapshot = {
      compositionActive,
      candidates: sameCandidates ? previous.candidates : candidates,
      highlightedIndex: index,
      revision: previous.revision + 1
    };
    this.current = snapshot;
    for (const listener of this.listeners) listener(snapshot);
    return true;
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
  }
}
