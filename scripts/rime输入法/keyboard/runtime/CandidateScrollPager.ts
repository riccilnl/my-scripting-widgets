// Only a real pan, not view construction, a tap, or a programmatic highlight,
// can request more. Page callbacks carry both the input generation and count.
type List = { revision: number; count: number; hasMore: boolean; request: () => void };

export function createCandidateScrollPager() {
  let gesture = -1, lastRevision = -1, lastCount = -1;
  let lastContent = -1, contentSize = 0;
  let measuredRevision = -1, measuredCount = -1, near = false;
  function check(list: List) {
    if (gesture !== list.revision || !list.hasMore || list.count <= 0 ||
        measuredRevision !== list.revision || measuredCount !== list.count || !near ||
        (lastRevision === list.revision && (lastCount === list.count ||
          (contentSize > 0 && contentSize <= lastContent)))) return;
    lastRevision = list.revision;
    lastCount = list.count;
    lastContent = contentSize;
    list.request();
  }
  return {
    phase(list: List, phase: string) {
      if (phase === "interacting") { gesture = list.revision; check(list); }
      else if (phase !== "decelerating") gesture = -1;
    },
    visibleTail(list: List, visible: boolean) {
      // Older hosts lack scroll geometry. Lazy appearance can occur early:
      // it only arms a pan; it must never fetch just because a key was typed.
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
