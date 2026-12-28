/** Transient Rime-owned pinyin projection. Never persists input. */
export type T9PinyinSnapshot = {
  options: string[];
  selected: string[];
  partial: string;
  compositionActive: boolean;
  canUndo: boolean;
  revision: number;
};

const EMPTY: T9PinyinSnapshot = {
  options: [], selected: [], partial: "", compositionActive: false, canUndo: false, revision: 0
};

function sameLabels(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((label, index) => label === right[index]);
}

export class T9PinyinViewStore {
  private current: T9PinyinSnapshot = EMPTY;
  private readonly listeners = new Set<(snapshot: T9PinyinSnapshot) => void>();
  private disposed = false;

  getSnapshot(): T9PinyinSnapshot {
    return this.current;
  }

  publish(snapshot: T9PinyinSnapshot): boolean {
    if (this.disposed) return false;
    const old = this.current;
    // No candidate selection is possible while both states are idle.
    if (!old.compositionActive && !snapshot.compositionActive &&
        old.options.length === 0 && snapshot.options.length === 0) return false;
    // Identical displayed state (including the candidate revision taps are
    // validated against) must not repaint the subscribed column.
    if (old.compositionActive === snapshot.compositionActive &&
        old.partial === snapshot.partial &&
        old.canUndo === snapshot.canUndo &&
        old.revision === snapshot.revision &&
        sameLabels(old.options, snapshot.options) &&
        sameLabels(old.selected, snapshot.selected)) return false;
    this.current = snapshot;
    for (const listener of this.listeners) listener(snapshot);
    return true;
  }

  subscribe(listener: (snapshot: T9PinyinSnapshot) => void): () => void {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.current = EMPTY;
  }
}
