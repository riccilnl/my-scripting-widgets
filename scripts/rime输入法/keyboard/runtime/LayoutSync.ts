import type { ChineseLayoutId } from "../../contracts/preferences";

export type LayoutSelection = {
  chineseLayout: ChineseLayoutId;
  preferredSchemaId: string;
  revision: number;
};

/** One per mounted keyboard. No periodic work or storage reads during a typing burst. */
export function createLayoutSync(
  initial: LayoutSelection,
  read: () => LayoutSelection | null,
  composing: () => boolean,
  apply: (next: LayoutSelection) => void,
  now: () => number = Date.now
) {
  let current = initial;
  let pending: LayoutSelection | null = null;
  let lastEvent = 0;

  function refresh() {
    const saved = read();
    // Keep the last observed choice if the shared read regresses during composition.
    const next = pending && (!saved || saved.revision < pending.revision) ? pending : saved;
    if (!next || next.revision < current.revision) return;
    if (next.chineseLayout === current.chineseLayout &&
        next.preferredSchemaId === current.preferredSchemaId) {
      current = next;
      pending = null;
      return;
    }
    if (composing()) {
      pending = next;
      return;
    }
    pending = null;
    current = next;
    apply(next);
  }

  return {
    appear() {
      lastEvent = now();
      refresh();
    },
    hostEvent() {
      const time = now();
      const gap = time - lastEvent;
      lastEvent = time;
      // Focus can change without a new view or a change in keyboardType.
      if (gap >= 800 || gap < 0) refresh();
    },
    // UIKit text/selection notifications caused by our own write are not
    // focus changes. Do not reread shared preferences inside a keypress.
    noteLocalEdit() { lastEvent = now(); },
    idle() {
      if (pending) refresh();
    }
  };
}
