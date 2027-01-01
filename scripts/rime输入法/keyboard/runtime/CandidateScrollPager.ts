// One bounded initial fill after typing pauses, then only a real pan loads more.
// Page callbacks carry both the input generation and count.
type List = { revision: number; count: number; hasMore: boolean; request: (size?: number) => void };

// Six native Wanxiang candidates are available immediately. One more native
// page makes roughly ten items available without expanding the per-key menu.
const INITIAL_TARGET = 10;
const INITIAL_MAX = 12;
const INITIAL_SETTLE_MS = 120;

export function createCandidateScrollPager() {
  let gesture = -1, lastRevision = -1, lastCount = -1;
  let lastContent = -1, contentSize = 0;
  let measuredRevision = -1, measuredCount = -1, near = false;
  function markRequest(list: List) {
    lastRevision = list.revision;
    lastCount = list.count;
    // Geometry from a different menu must not block later user pagination.
    lastContent = measuredRevision === list.revision && measuredCount === list.count ? contentSize : 0;
  }
  function check(list: List) {
    if (gesture !== list.revision || !list.hasMore || list.count <= 0 ||
        measuredRevision !== list.revision || measuredCount !== list.count || !near ||
        (lastRevision === list.revision && (lastCount === list.count ||
          (contentSize > 0 && contentSize <= lastContent)))) return;
    markRequest(list);
    list.request();
  }
  return {
    scheduleInitial(list: List) {
      if (!list.hasMore || list.count <= 0 || list.count >= INITIAL_TARGET ||
          lastRevision === list.revision) return;
      // Render the native first page now. Cancel this effect on every new
      // composition, panel close, or expansion; the caller also validates the
      // live revision and count before touching the engine.
      const timer = setTimeout(() => {
        if (gesture === list.revision || lastRevision === list.revision ||
            (measuredRevision === list.revision && measuredCount === list.count && !near)) return;
        markRequest(list);
        list.request(Math.min(list.count, INITIAL_MAX - list.count));
      }, INITIAL_SETTLE_MS);
      return () => clearTimeout(timer);
    },
    phase(list: List, phase: string) {
      if (phase === "interacting") { gesture = list.revision; check(list); }
      else if (phase !== "decelerating") gesture = -1;
    },
    visibleTail(list: List, visible: boolean) {
      // Older hosts lack scroll geometry. Lazy appearance can occur early:
      // retain it for the near-edge check; only a pan or the one-shot idle fill
      // can request another page.
      if (!visible && (measuredRevision !== list.revision || measuredCount !== list.count)) return;
      measuredRevision = list.revision; measuredCount = list.count;
      contentSize = 0; near = visible; check(list);
    },
    geometry(list: List, offset: number, viewport: number, content: number) {
      contentSize = content;
      measuredRevision = list.revision;
      measuredCount = list.count;
      near = viewport > 0 && content > 0 && offset >= 0 &&
        offset + viewport + Math.min(72, viewport / 5) >= content;
      check(list);
    }
  };
}
